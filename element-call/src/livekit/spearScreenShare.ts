/*
Spear: screen share quality, picked by the sharer.

Upstream Element Call shares at 1080p30, 5 Mbps, VP8, and VP8 can't use NVIDIA's NVENC hardware
encoder. Spear shares H.264 at a preset the sharer picks next to the Share screen button in the
web app (Cinny's SpearScreenShare.tsx writes the choice to localStorage; same site, so we
read it here each time sharing starts). "best" is what we measured on our own hardware: 1440p120
at 35 Mbps. Lower presets cost less upload: the call server sends one copy per viewer.

SPDX-License-Identifier: AGPL-3.0-only
*/

import { logger } from "matrix-js-sdk/lib/logger";
import {
  type ScreenShareCaptureOptions,
  type TrackPublishOptions,
  VideoPreset,
} from "livekit-client";

/** Must match the ids in Cinny's SpearScreenShare.tsx. */
export const SCREEN_SHARE_QUALITY_KEY = "spear.screenShareQuality";

interface Preset {
  width: number;
  height: number;
  fps: number;
  maxBitrate: number;
  /** Lighter copies LiveKit can switch weak viewers to (low to high). */
  layers: VideoPreset[];
}

const LAYER_720P30 = new VideoPreset(1280, 720, 3_000_000, 30);
const LAYER_1080P60 = new VideoPreset(1920, 1080, 8_000_000, 60);

const PRESETS: Record<string, Preset> = {
  uhd: {
    width: 3840,
    height: 2160,
    fps: 60,
    maxBitrate: 40_000_000,
    layers: [LAYER_720P30, LAYER_1080P60],
  },
  best: {
    width: 2560,
    height: 1440,
    fps: 120,
    maxBitrate: 35_000_000,
    layers: [LAYER_720P30, LAYER_1080P60],
  },
  sharp: {
    width: 2560,
    height: 1440,
    fps: 60,
    maxBitrate: 16_000_000,
    layers: [LAYER_720P30, LAYER_1080P60],
  },
  smooth: {
    width: 1920,
    height: 1080,
    fps: 60,
    maxBitrate: 8_000_000,
    layers: [LAYER_720P30],
  },
  light: {
    width: 1280,
    height: 720,
    fps: 30,
    maxBitrate: 3_000_000,
    layers: [],
  },
};

function preset(): Preset {
  try {
    return (
      PRESETS[localStorage.getItem(SCREEN_SHARE_QUALITY_KEY) ?? ""] ??
      PRESETS.best
    );
  } catch {
    return PRESETS.best;
  }
}

/** The Linux desktop app's bridge (desktop/shell/src/web-preload.js), on Cinny's page around this one. */
interface ShareSound {
  start: () => Promise<boolean>;
  stop: () => Promise<void>;
}

function shareSound(): ShareSound | undefined {
  try {
    return (
      window.parent as unknown as { spearDesktop?: { shareSound?: ShareSound } }
    ).spearDesktop?.shareSound;
  } catch {
    return undefined; // another site's page around us
  }
}

/** The microphone the app makes (venmic's fixed name). */
const SOUND_DEVICE = "vencord-screen-share";

/** The share the sound belongs to: an older one that ends late must not cut off a newer one. */
let soundOwner: MediaStream | undefined;
// The desktop bridge has one shared link. A start can replace it before its
// promise resolves, so wait for pending starts before unlinking an old share.
let pendingStarts = 0;
let deferredStop: ShareSound | undefined;

function flushStop(): void {
  if (pendingStarts || !deferredStop) return;
  const sound = deferredStop;
  deferredStop = undefined;
  sound.stop().catch(() => {});
}

/**
 * Linux app: Chromium can't capture the computer's sound there, so the app offers it as a microphone.
 * Adds it to the share like the sound track other systems deliver, and lets go when the share ends.
 */
async function addComputerSound(
  stream: MediaStream,
  sound: ShareSound,
): Promise<void> {
  const [video] = stream.getVideoTracks();
  if (!video) return;
  pendingStarts++;
  try {
    if (!(await sound.start())) return;
    soundOwner = stream;
    deferredStop = undefined;
  } catch (e) {
    logger.warn("Sharing without sound:", e);
    return;
  } finally {
    pendingStarts--;
    flushStop();
  }
  let audio: MediaStreamTrack | undefined;
  let ended = false;
  const end = (): void => {
    if (ended) return;
    ended = true;
    window.removeEventListener("pagehide", end);
    audio?.stop();
    if (soundOwner !== stream) return;
    soundOwner = undefined;
    deferredStop = sound;
    flushStop();
  };
  const inactive = (): boolean =>
    ended || video.readyState === "ended" || soundOwner !== stream;
  // stop() doesn't fire "ended"; leaving the call removes this whole page.
  window.addEventListener("pagehide", end);
  video.addEventListener("ended", end);
  const stopVideo = video.stop.bind(video);
  video.stop = (): void => {
    stopVideo();
    end();
  };
  try {
    let id: string | undefined;
    for (let i = 0; i < 20 && !id; i++) {
      if (i > 0) await new Promise((resolve) => setTimeout(resolve, 100));
      if (inactive()) return end();
      id = (await navigator.mediaDevices.enumerateDevices()).find(
        (d) => d.kind === "audioinput" && d.label === SOUND_DEVICE,
      )?.deviceId;
    }
    if (inactive()) return end();
    if (!id) throw new Error("the computer's sound didn't show up");
    const mic = await navigator.mediaDevices.getUserMedia({
      audio: {
        deviceId: { exact: id },
        autoGainControl: false,
        echoCancellation: false,
        noiseSuppression: false,
        channelCount: 2,
        sampleRate: 48000,
      },
    });
    [audio] = mic.getAudioTracks();
    if (inactive()) {
      audio.stop();
      end();
      return;
    }
    stream.addTrack(audio);
  } catch (e) {
    logger.warn("Sharing without sound:", e);
    end();
  }
}

const devices = navigator.mediaDevices as MediaDevices | undefined;
if (devices?.getDisplayMedia && shareSound()) {
  const capture = devices.getDisplayMedia.bind(devices);
  devices.getDisplayMedia = async (options): Promise<MediaStream> => {
    const stream = await capture(options);
    const sound = shareSound();
    if (sound && options?.audio && stream.getAudioTracks().length === 0)
      await addComputerSound(stream, sound);
    return stream;
  };
}

/** What we ask the browser to capture. Browsers may deliver less (often capped at 60fps). */
export function spearScreenShareCapture(): Partial<ScreenShareCaptureOptions> {
  const p = preset();
  return {
    resolution: { width: p.width, height: p.height, frameRate: p.fps },
    // Games and video: keep motion smooth rather than keeping text razor sharp.
    contentHint: "motion",
  };
}

/** How we encode and send it. */
export function spearScreenSharePublish(): TrackPublishOptions {
  const p = preset();
  return {
    // H.264 is the codec the RTX 3090's NVENC (and most GPUs) can encode in hardware.
    videoCodec: "h264",
    backupCodec: false,
    simulcast: p.layers.length > 0,
    degradationPreference: "maintain-framerate",
    screenShareEncoding: {
      maxBitrate: p.maxBitrate,
      maxFramerate: p.fps,
      priority: "high",
    },
    screenShareSimulcastLayers: p.layers,
  };
}
