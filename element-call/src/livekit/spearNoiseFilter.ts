/*
Spear: noise filter for your microphone, chosen in the call's Settings → Audio.
  - "browser": the browser's own noise suppression (upstream's behaviour, the default).
  - "strong": RNNoise, a small neural network that also removes keyboards, fans, dogs...
    It runs here, on your device, before the call's end-to-end encryption, so nobody else
    (the server included) hears anything they didn't before. The browser's own filter is
    turned off meanwhile so the voice isn't filtered twice.
  - "off": no filtering, e.g. for music. Echo cancellation stays on in every mode.
If RNNoise can't start (no AudioWorklet, or audio blocked until you click in the call), the
browser filter is used instead and we try again on your next click or key press.

SPDX-License-Identifier: AGPL-3.0-only
*/

import type { RnnoiseWorkletNode } from "@sapphi-red/web-noise-suppressor";
import {
  type AudioCaptureOptions,
  type AudioProcessorOptions,
  type LocalAudioTrack,
  type LocalTrackPublication,
  type Room as LivekitRoom,
  type TrackProcessor,
  ParticipantEvent,
  Track,
} from "livekit-client";
import { logger } from "matrix-js-sdk/lib/logger";
import { type Subscription } from "rxjs";

import { Setting, noiseSuppressionSetting } from "../settings/settings";
import { getUrlParams } from "../UrlParams";

export type NoiseFilterMode = "off" | "browser" | "strong";

export const noiseFilter = new Setting<NoiseFilterMode>(
  "spear-noise-filter",
  "browser",
);

/** RNNoise works on 48 kHz audio; our own context avoids resampling inside the worklet. */
const SAMPLE_RATE = 48000;
/** How long to wait for the audio context to start before falling back to the browser filter. */
const RESUME_TIMEOUT_MS = 1500;

export function strongFilterSupported(): boolean {
  return (
    typeof AudioWorkletNode !== "undefined" &&
    typeof WebAssembly !== "undefined"
  );
}

/**
 * Whether the browser's own noise suppression should be on when the mic is captured.
 * Read once when a call connects (CallViewModel); changes during a call go through apply().
 */
export function browserNoiseSuppression(): boolean {
  return urlAllowsNoiseSuppression() && noiseFilter.getValue() === "browser";
}

/** The call URL can turn noise suppression off (`noiseSuppression=false`); unset means on. */
function urlAllowsNoiseSuppression(): boolean {
  return getUrlParams().noiseSuppression !== false && noiseSuppressionSetting.getValue();
}

// The package subclasses AudioWorkletNode at module evaluation time. Load it
// and its assets only when a supported microphone actually needs Strong.
async function loadFilter() {
  const [lib, worklet, wasm, simd] = await Promise.all([
    import("@sapphi-red/web-noise-suppressor"),
    import("@sapphi-red/web-noise-suppressor/rnnoiseWorklet.js?url"),
    import("@sapphi-red/web-noise-suppressor/rnnoise.wasm?url"),
    import("@sapphi-red/web-noise-suppressor/rnnoise_simd.wasm?url"),
  ]);
  const wasmBinary = await lib.loadRnnoise({
    url: wasm.default,
    simdUrl: simd.default,
  });
  return { Node: lib.RnnoiseWorkletNode, workletUrl: worklet.default, wasmBinary };
}

let filter: ReturnType<typeof loadFilter> | undefined;

async function running(ctx: AudioContext): Promise<boolean> {
  if (ctx.state === "running") return true;
  await Promise.race([
    ctx.resume().catch(() => undefined),
    new Promise((r) => setTimeout(r, RESUME_TIMEOUT_MS)),
  ]);
  return (ctx.state as AudioContextState) === "running";
}

/**
 * mic → RNNoise → processedTrack, which LiveKit sends instead of the raw mic. The context,
 * the RNNoise node and the output track live as long as the processor; a new mic track
 * (device change, restart) only swaps the source feeding them.
 */
class RnnoiseProcessor implements TrackProcessor<
  Track.Kind.Audio,
  AudioProcessorOptions
> {
  public readonly name = "spear-rnnoise";
  public processedTrack?: MediaStreamTrack;

  public constructor(
    private readonly assets: Awaited<ReturnType<typeof loadFilter>>,
  ) {}

  private ctx?: AudioContext;
  private node?: RnnoiseWorkletNode;
  private source?: MediaStreamAudioSourceNode;

  public async init(opts: AudioProcessorOptions): Promise<void> {
    const ctx = new AudioContext({
      sampleRate: SAMPLE_RATE,
      latencyHint: "interactive",
    });
    this.ctx = ctx;
    try {
      if (!(await running(ctx))) throw new Error("audio is blocked");
      const { Node, workletUrl, wasmBinary } = this.assets;
      await ctx.audioWorklet.addModule(workletUrl);
      this.node = new Node(ctx, { wasmBinary, maxChannels: 1 });
      const out = ctx.createMediaStreamDestination();
      this.node.connect(out);
      this.processedTrack = out.stream.getAudioTracks()[0];
      this.connect(opts.track);
    } catch (e) {
      await this.destroy();
      throw e;
    }
  }

  // A new mic track only needs reconnecting; LiveKit's interface still wants a promise.
  // eslint-disable-next-line @typescript-eslint/require-await
  public async restart(opts: AudioProcessorOptions): Promise<void> {
    this.connect(opts.track);
  }

  public async destroy(): Promise<void> {
    this.source?.disconnect();
    this.node?.destroy();
    this.node?.disconnect();
    this.processedTrack?.stop();
    const ctx = this.ctx;
    this.ctx = this.node = this.source = this.processedTrack = undefined;
    await ctx?.close().catch(() => undefined);
  }

  private connect(track: MediaStreamTrack): void {
    if (!this.ctx || !this.node) return;
    this.source?.disconnect();
    this.source = this.ctx.createMediaStreamSource(new MediaStream([track]));
    this.source.connect(this.node);
  }
}

let room: LivekitRoom | undefined;
let settingSub: Subscription | undefined;
let chain: Promise<void> = Promise.resolve();
let retryArmed = false;

function micTrack(): LocalAudioTrack | undefined {
  const track = room?.localParticipant.getTrackPublication(
    Track.Source.Microphone,
  )?.track;
  return track?.kind === Track.Kind.Audio
    ? (track as LocalAudioTrack)
    : undefined;
}

/** Brings the mic track in line with the setting. Runs one at a time. */
function schedule(): void {
  const lkRoom = room;
  chain = chain.then(async () => apply(lkRoom)).catch((e) => {
    logger.warn("Noise filter: could not apply", e);
  });
}

async function apply(lkRoom: LivekitRoom | undefined): Promise<void> {
  if (!lkRoom || room !== lkRoom) return;
  const track = micTrack();
  if (!track) return; // no mic yet; LocalTrackPublished schedules us again
  const mode = noiseFilter.getValue();
  const ours = track.getProcessor() instanceof RnnoiseProcessor;

  let strong = mode === "strong" && strongFilterSupported();
  if (strong && !ours) {
    let processor: RnnoiseProcessor | undefined;
    try {
      filter ??= loadFilter().catch((error) => {
        filter = undefined;
        throw error;
      });
      const assets = await filter;
      // A different setting, room or mic may now be waiting in the queue.
      if (
        room !== lkRoom ||
        micTrack() !== track ||
        noiseFilter.getValue() !== mode
      ) return;
      processor = new RnnoiseProcessor(assets);
      await track.setProcessor(processor);
    } catch (e) {
      logger.warn("Noise filter: RNNoise unavailable, using the browser's", e);
      strong = false;
    }
    if (room !== lkRoom || micTrack() !== track) {
      // Take our processor off the old track to close its AudioContext.
      if (processor && (strong || track.getProcessor() === processor))
        await track.stopProcessor().catch(() => undefined);
      return;
    }
    if (noiseFilter.getValue() !== mode) return;
    if (!strong) retryOnInteraction();
  } else if (!strong && ours) {
    await track.stopProcessor();
    if (room !== lkRoom || micTrack() !== track) return;
  }

  // The browser's filter: on in "browser" mode, and as the fallback when RNNoise failed.
  const browser =
    urlAllowsNoiseSuppression() &&
    (mode === "browser" || (mode === "strong" && !strong));
  const constraints = track.constraints;
  if (constraints.noiseSuppression !== browser) {
    // Re-captures the mic (same device and other settings); an active processor follows it.
    await track.restartTrack({
      ...(constraints as AudioCaptureOptions),
      noiseSuppression: browser,
    });
    if (room !== lkRoom) track.stop();
  }
}

// Audio can stay blocked until the user interacts with the call's own frame.
function retryOnInteraction(): void {
  if (retryArmed) return;
  retryArmed = true;
  const retry = (): void => {
    retryArmed = false;
    for (const type of ["pointerdown", "keydown"]) {
      window.removeEventListener(type, retry, { capture: true });
    }
    if (room) schedule();
  };
  for (const type of ["pointerdown", "keydown"]) {
    window.addEventListener(type, retry, { capture: true, passive: true });
  }
}

function onLocalTrackPublished(pub: LocalTrackPublication): void {
  if (pub.source === Track.Source.Microphone) schedule();
}

/** Called by Publisher when a call connects. */
export function attachNoiseFilter(lkRoom: LivekitRoom): void {
  room = lkRoom;
  lkRoom.localParticipant.on(
    ParticipantEvent.LocalTrackPublished,
    onLocalTrackPublished,
  );
  settingSub?.unsubscribe();
  settingSub = noiseFilter.value$.subscribe(() => schedule());
}

export function detachNoiseFilter(lkRoom: LivekitRoom): void {
  if (room !== lkRoom) return;
  lkRoom.localParticipant.off(
    ParticipantEvent.LocalTrackPublished,
    onLocalTrackPublished,
  );
  settingSub?.unsubscribe();
  settingSub = undefined;
  room = undefined;
}
