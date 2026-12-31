// SPDX-License-Identifier: AGPL-3.0-only
import { configureSpear } from "../../sdk/src/media-backend/livekit/spear";
import { attachNoiseFilter, detachNoiseFilter } from "./spearNoiseFilter";
import { spearScreenShareCapture, spearScreenSharePublish } from "./spearScreenShare";
import { attachSoundboardRoom, detachSoundboardRoom } from "./spearSoundboard";
import { attachStreamWatcher, detachStreamWatcher } from "./spearStreamStats";
import { onlyWatchedStreams } from "./spearWatchStreams";

export function configureSpearCall(): void {
  configureSpear({
    watchRoom: /[?&#]spearWatch=true(?:[&#]|$)/.test(
      window.location.search + window.location.hash,
    ),
    capture: spearScreenShareCapture,
    publish: spearScreenSharePublish,
    newRoom: onlyWatchedStreams,
    attach(room) {
      attachSoundboardRoom(room);
      attachStreamWatcher(room);
      attachNoiseFilter(room);
      return () => {
        detachSoundboardRoom(room);
        detachStreamWatcher(room);
        detachNoiseFilter(room);
      };
    },
  });
}
