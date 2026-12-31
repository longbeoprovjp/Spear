// Spear: which rooms belong to the Bots page. spear-api marks each tracker room with
// TRACKER_STATE and the Bots space with BOTS_SPACE_STATE (api/src/bots.rs). The sidebar leaves
// the Bots space out, and the Bots button shows the tracker rooms' unread count instead.
import type { ClientContext as MatrixClient } from '../../../client/context';

export const TRACKER_STATE = 'io.spear.tracker';
export const BOTS_SPACE_STATE = 'io.spear.bots_space';

const hasState = (mx: MatrixClient, roomId: string, type: string): boolean =>
  (type === BOTS_SPACE_STATE ? mx.state.join.botsSpace : mx.state.join.tracker).read.some((item) => item.roomId === roomId);

export const isBotsSpace = (mx: MatrixClient, roomId: string): boolean =>
  hasState(mx, roomId, BOTS_SPACE_STATE);

export const isTrackerRoom = (mx: MatrixClient, roomId: string): boolean =>
  hasState(mx, roomId, TRACKER_STATE);
