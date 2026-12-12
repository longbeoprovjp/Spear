/*
Spear: screen share quality, picked by the sharer.

Upstream Element Call shares at 1080p30, 5 Mbps, VP8, and VP8 can't use NVIDIA's NVENC hardware
encoder. Spear shares H.264 at a preset the sharer picks next to the Share screen button in the
web app (Cinny's SpearScreenShareQuality.tsx writes the choice to localStorage; same site, so we
read it here each time sharing starts). "best" is what we measured on our own hardware: 1440p120
at 35 Mbps. Lower presets cost less upload: the call server sends one copy per viewer.

SPDX-License-Identifier: AGPL-3.0-only
*/

import {
  type ScreenShareCaptureOptions,
  type TrackPublishOptions,
  VideoPreset,
} from "livekit-client";

/** Must match the ids in Cinny's SpearScreenShareQuality.tsx. */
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
