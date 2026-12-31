// SPDX-License-Identifier: AGPL-3.0-only
// The embedded app supplies these hooks before joining. The SDK itself
// must remain usable without the widget, its storage or browser globals.
import type { Room, ScreenShareCaptureOptions, TrackPublishOptions } from "livekit-client";

interface SpearHooks {
  watchRoom: boolean;
  capture: () => Partial<ScreenShareCaptureOptions>;
  publish: () => TrackPublishOptions;
  /** Our own room, while we can publish in it. */
  attach: (room: Room) => () => void;
  /** Every room we receive from, before it connects. */
  newRoom: (room: Room) => void;
}

export let spear: SpearHooks | undefined;

export function configureSpear(hooks: SpearHooks): void {
  spear = hooks;
}
