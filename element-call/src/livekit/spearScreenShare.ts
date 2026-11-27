/*
Spear: high-quality screen share settings.

Upstream Element Call shares at 1080p30, 5 Mbps, VP8, and VP8 can't use NVIDIA's NVENC
hardware encoder. These settings match the Spear stream test page (web/index.html), which
we measured on our own hardware: 1440p120 H.264 at 35 Mbps, plus 1080p60 and 720p30
simulcast layers so phones and weaker PCs can still watch.

SPDX-License-Identifier: AGPL-3.0-only
*/

import {
  type ScreenShareCaptureOptions,
  type TrackPublishOptions,
  VideoPreset,
} from "livekit-client";

const WIDTH = 2560;
const HEIGHT = 1440;
const FPS = 120;
const MAX_BITRATE = 35_000_000;

/** What we ask the browser to capture. Browsers may deliver less (often capped at 60fps). */
export const spearScreenShareCapture: Partial<ScreenShareCaptureOptions> = {
  resolution: { width: WIDTH, height: HEIGHT, frameRate: FPS },
  // Games and video: keep motion smooth rather than keeping text razor sharp.
  contentHint: "motion",
};

/** How we encode and send it. */
export const spearScreenSharePublish: TrackPublishOptions = {
  // H.264 is the codec the RTX 3090's NVENC (and most GPUs) can encode in hardware.
  videoCodec: "h264",
  backupCodec: false,
  simulcast: true,
  degradationPreference: "maintain-framerate",
  screenShareEncoding: {
    maxBitrate: MAX_BITRATE,
    maxFramerate: FPS,
    priority: "high",
  },
  // Lower layers LiveKit can switch weaker viewers to (low to high).
  screenShareSimulcastLayers: [
    new VideoPreset(1280, 720, 4_000_000, 30),
    new VideoPreset(1920, 1080, 12_000_000, 60),
  ],
};
