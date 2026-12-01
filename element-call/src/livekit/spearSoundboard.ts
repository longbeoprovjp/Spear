/*
Spear: soundboard. The host client (our Cinny fork) sends `io.spear.play_sound` with a
short audio clip; we play it into the call as one extra audio track (source "Unknown",
which MatrixAudioRenderer already plays for everyone). It's published like any other
track, so LiveKit's end-to-end encryption covers it, and the microphone is never touched.

SPDX-License-Identifier: AGPL-3.0-only
*/

import { type IWidgetApiRequest } from "matrix-widget-api";
import {
  type LocalTrackPublication,
  type Room as LivekitRoom,
  Track,
} from "livekit-client";
import { logger } from "matrix-js-sdk/lib/logger";

import { widget } from "../widget";

export const SPEAR_PLAY_SOUND_ACTION = "io.spear.play_sound";
export const SPEAR_STOP_SOUNDS_ACTION = "io.spear.stop_sounds";

const MAX_BYTES = 5 * 1024 * 1024;
const MAX_SECONDS = 120;
const MAX_CONCURRENT = 3;
/** Clips are mixed at this level so they don't drown out voices. */
const SEND_GAIN = 0.7;
/** How loud the sender hears their own clip locally. */
const LOCAL_GAIN = 0.5;

interface PlaySoundData {
  /** Base64-encoded audio file (ogg, mp3, wav, webm, m4a). */
  audio: string;
  name?: string;
}

let room: LivekitRoom | undefined;
let ctx: AudioContext | undefined;
let mixBus: GainNode | undefined;
let publication: LocalTrackPublication | undefined;
let publishing: Promise<void> | undefined;
let playing = 0;
/** Clips playing right now, so "Stop sounds" can cut them off. */
const active = new Set<AudioBufferSourceNode>();

/** Stops every clip this person started; they stop for everyone in the call. */
function stopAll(): number {
  const n = active.size;
  for (const source of [...active]) {
    try {
      source.stop();
    } catch {
      // already ended
    }
  }
  return n;
}

/** Rejects with `message` if `p` hasn't settled after `ms`, so the host always gets an answer. */
function within<T>(p: Promise<T>, ms: number, message: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(message)), ms);
    p.then(
      (v) => {
        clearTimeout(timer);
        resolve(v);
      },
      (e) => {
        clearTimeout(timer);
        reject(e);
      }
    );
  });
}

// Browsers keep an AudioContext "suspended" until the user interacts with *this* frame, and the
// soundboard button is in the host page, outside the call iframe, so resume() could wait forever.
// Resume on any interaction inside the call, and create the context early so it can be resumed.
function unlockAudio(): void {
  if (ctx && ctx.state === "suspended") ctx.resume().catch(() => undefined);
}
for (const type of ["pointerdown", "keydown", "touchstart"]) {
  window.addEventListener(type, unlockAudio, { capture: true, passive: true });
}

/** Called by Publisher when a call connects/disconnects. */
export function attachSoundboardRoom(lkRoom: LivekitRoom): void {
  room = lkRoom;
  listenForSounds();
}

// Listen for the host's requests (the action is whitelisted in widget.ts). This must not run
// when the module loads: `widget` is only set up later by initializeWidget(), and with
// `widget?.` the listener was silently never added, so every request timed out on the host.
// By the time a call connects (attachSoundboardRoom), the widget exists.
let listening = false;
function listenForSounds(): void {
  if (listening || !widget) return;
  listening = true;
  const w = widget;
  w.lazyActions.on(
    SPEAR_STOP_SOUNDS_ACTION,
    (ev: CustomEvent<IWidgetApiRequest>) => {
      w.api.transport.reply(ev.detail, { stopped: stopAll() });
    }
  );
  w.lazyActions.on(
    SPEAR_PLAY_SOUND_ACTION,
    (ev: CustomEvent<IWidgetApiRequest>) => {
      const request = ev.detail;
      play(request.data as unknown as PlaySoundData)
        .then(() => w.api.transport.reply(request, {}))
        .catch((e: Error) => {
          logger.warn("Soundboard: could not play", e);
          w.api.transport.reply(request, { error: { message: e.message } });
        });
    }
  );
}

export function detachSoundboardRoom(lkRoom: LivekitRoom): void {
  if (room !== lkRoom) return;
  const pub = publication;
  publication = undefined;
  publishing = undefined;
  room = undefined;
  if (pub?.track) {
    lkRoom.localParticipant.unpublishTrack(pub.track).catch(() => undefined);
  }
  ctx?.close().catch(() => undefined);
  ctx = undefined;
  mixBus = undefined;
  playing = 0;
}

async function ensurePublished(lkRoom: LivekitRoom): Promise<AudioContext> {
  if (!ctx || ctx.state === "closed") {
    ctx = new AudioContext();
    mixBus = ctx.createGain();
    mixBus.gain.value = SEND_GAIN;
    publication = undefined;
    publishing = undefined;
  }
  if (ctx.state === "suspended") {
    await within(
      ctx.resume(),
      1500,
      "The browser is holding back sound in the call. Click once anywhere in the call view, then try again."
    );
  }
  if (!publishing) {
    const dest = ctx.createMediaStreamDestination();
    mixBus!.connect(dest);
    const [mediaTrack] = dest.stream.getAudioTracks();
    publishing = lkRoom.localParticipant
      .publishTrack(mediaTrack, {
        name: "soundboard",
        source: Track.Source.Unknown,
        // Clips are music/effects, not speech: keep every frame and full quality.
        dtx: false,
        red: false,
      })
      .then((pub) => {
        publication = pub;
      });
  }
  try {
    await within(
      publishing!,
      5000,
      "Couldn't start the soundboard audio in the call (publishing timed out)."
    );
  } catch (e) {
    publishing = undefined; // try again next time instead of reusing a stuck or failed attempt
    throw e;
  }
  return ctx;
}

function decodeBase64(b64: string): ArrayBuffer {
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return bytes.buffer;
}

async function play(data: PlaySoundData): Promise<void> {
  const lkRoom = room;
  if (!lkRoom) throw new Error("Not in a call");
  if (
    typeof data.audio !== "string" ||
    data.audio.length > (MAX_BYTES * 4) / 3 + 4
  ) {
    throw new Error("Sound is too large");
  }
  if (playing >= MAX_CONCURRENT) throw new Error("Too many sounds at once");

  const audioCtx = await ensurePublished(lkRoom);
  const buffer = await within(
    audioCtx.decodeAudioData(decodeBase64(data.audio)),
    3000,
    "Couldn't read this sound file (decoding timed out)."
  );
  if (buffer.duration > MAX_SECONDS + 0.5)
    throw new Error("Sound is longer than 2 minutes");

  const source = audioCtx.createBufferSource();
  source.buffer = buffer;
  source.connect(mixBus!);
  const local = audioCtx.createGain();
  local.gain.value = LOCAL_GAIN;
  source.connect(local).connect(audioCtx.destination);

  playing++;
  active.add(source);
  source.onended = (): void => {
    active.delete(source);
    playing = Math.max(0, playing - 1);
    source.disconnect();
    local.disconnect();
  };
  source.start();
}
