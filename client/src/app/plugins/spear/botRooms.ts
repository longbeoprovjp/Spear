// Spear: which rooms belong to the Bots page. spear-api marks each tracker room with
// TRACKER_STATE and the Bots space with BOTS_SPACE_STATE (api/src/bots.rs). The sidebar leaves
// the Bots space out, and the Bots button shows the tracker rooms' unread count instead.
import { MatrixClient } from 'matrix-js-sdk';

export const TRACKER_STATE = 'io.spear.tracker';
export const BOTS_SPACE_STATE = 'io.spear.bots_space';

const hasState = (mx: MatrixClient, roomId: string, type: string): boolean =>
  !!mx.getRoom(roomId)?.currentState.getStateEvents(type, '');

export const isBotsSpace = (mx: MatrixClient, roomId: string): boolean =>
  hasState(mx, roomId, BOTS_SPACE_STATE);

export const isTrackerRoom = (mx: MatrixClient, roomId: string): boolean =>
  hasState(mx, roomId, TRACKER_STATE);
