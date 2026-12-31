/*
Spear: the "Watch stream" and "Stop watching" buttons on other people's screen shares
(see livekit/spearWatchStreams.ts).

SPDX-License-Identifier: AGPL-3.0-only
*/

import { type FC } from "react";
import { Button } from "@vector-im/compound-web";
import {
  VisibilityOffIcon,
  VisibilityOnIcon,
} from "@vector-im/compound-design-tokens/assets/web/icons";

import { setWatching, useWatching } from "../livekit/spearWatchStreams";
import { type RemoteScreenShareViewModel } from "../state/media/RemoteScreenShareViewModel";
import { useBehavior } from "../useBehavior";
import styles from "./SpotlightTile.module.css";

interface Props {
  vm: RemoteScreenShareViewModel;
  focusable: boolean;
}

/** In the middle of the tile, while you are not watching. */
export const WatchStreamButton: FC<Props> = ({ vm, focusable }) => {
  const identity = useBehavior(vm.video$)?.participantIdentity;
  const watching = useWatching(identity);
  if (identity === undefined || watching) return null;
  return (
    <Button
      className={styles.watchStream}
      size="md"
      Icon={VisibilityOnIcon}
      onClick={() => setWatching(identity, true)}
      tabIndex={focusable ? undefined : -1}
    >
      Watch stream
    </Button>
  );
};

/** Among the small buttons at the bottom right, while you are watching. */
export const StopWatchingButton: FC<Props> = ({ vm, focusable }) => {
  const identity = useBehavior(vm.video$)?.participantIdentity;
  const watching = useWatching(identity);
  if (identity === undefined || !watching) return null;
  return (
    <button
      className={styles.expand}
      aria-label="Stop watching"
      title="Stop watching"
      onClick={() => setWatching(identity, false)}
      tabIndex={focusable ? undefined : -1}
    >
      <VisibilityOffIcon aria-hidden width={20} height={20} />
    </button>
  );
};
