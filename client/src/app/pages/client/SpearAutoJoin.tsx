// Spear: Discord-style channels. Public means "everyone is in it": this joins every public room
// on our server, and every public or space-members room inside the spaces you're in, so new
// channels show up in the sidebar without invites. Rooms you leave (or get kicked from) are
// remembered per account and never re-joined.
import { useCallback, useEffect, useRef } from 'react';
import { ClientEvent, MatrixEvent, Room, RoomEvent, RoomStateEvent, SyncState } from 'matrix-js-sdk';
import { useMatrixClient } from '../../hooks/useMatrixClient';
import { removeServerAddedFlag } from '../../plugins/spear/profile';

const RESCAN_MS = 2 * 60 * 1000;
const AUTO_JOIN_RULES = new Set(['public', 'restricted']);

const leftKey = (userId: string) => `spear.autojoin.left.${userId}`;

const readLeft = (userId: string): Set<string> => {
  try {
    return new Set(JSON.parse(localStorage.getItem(leftKey(userId)) ?? '[]'));
  } catch {
    return new Set();
  }
};

const rememberLeft = (userId: string, roomId: string) => {
  try {
    const left = readLeft(userId);
    left.add(roomId);
    localStorage.setItem(leftKey(userId), JSON.stringify([...left]));
  } catch {
    // Storage unavailable: worst case a left room is re-joined on the next scan.
  }
};

export function SpearAutoJoin() {
  const mx = useMatrixClient();
  const running = useRef(false);

  const scan = useCallback(async () => {
    const userId = mx.getUserId();
    if (!userId || running.current || !mx.isInitialSyncComplete()) return;
    running.current = true;
    try {
      const left = readLeft(userId);
      const candidates = new Map<string, string | undefined>(); // roomId -> join rule

      // 1. Public rooms and spaces in our server's directory (the fork publishes Public rooms).
      try {
        const dir = await mx.publicRooms({ limit: 500 });
        dir.chunk.forEach((r) => candidates.set(r.room_id, r.join_rule ?? 'public'));
      } catch {
        // Directory unavailable: fall through to the space hierarchy.
      }

      // 2. Channels inside every space we've joined (Public or "Space members").
      const spaces = mx
        .getRooms()
        .filter((r) => r.isSpaceRoom() && r.getMyMembership() === 'join');
      await Promise.all(
        spaces.map(async (space) => {
          try {
            const { rooms } = await mx.getRoomHierarchy(space.roomId, 500, 1);
            rooms.forEach((r) => {
              if (r.room_id !== space.roomId) candidates.set(r.room_id, r.join_rule);
            });
          } catch {
            // Ignore one broken space.
          }
        })
      );

      // eslint-disable-next-line no-restricted-syntax
      for (const [roomId, joinRule] of candidates) {
        const membership = mx.getRoom(roomId)?.getMyMembership();
        const skip =
          !AUTO_JOIN_RULES.has(joinRule ?? '') ||
          left.has(roomId) ||
          membership === 'join' ||
          membership === 'leave' ||
          membership === 'ban';
        if (!skip) {
          try {
            // eslint-disable-next-line no-await-in-loop
            await mx.joinRoom(roomId);
          } catch {
            // Not allowed (e.g. not in the parent space yet): try again on the next scan.
          }
        }
      }
    } finally {
      running.current = false;
    }
  }, [mx]);

  useEffect(() => {
    const userId = mx.getUserId();

    const onSync = (state: SyncState) => {
      if (state === SyncState.Prepared) {
        scan();
        // Spear: strip the flag the server used to append to new accounts' names (once).
        removeServerAddedFlag(mx);
      }
    };
    // A new channel was added to a space, or a room changed its join rule.
    const onState = (event: MatrixEvent) => {
      const type = event.getType();
      if (type === 'm.space.child' || type === 'm.room.join_rules') scan();
    };
    // Remember rooms we left, so we don't pull the user back in. Joining a space triggers a
    // rescan so its channels appear right away.
    const onMembership = (room: Room, membership: string, prevMembership?: string) => {
      if (!userId) return;
      if (membership === 'leave' && prevMembership === 'join') rememberLeft(userId, room.roomId);
      if (membership === 'join' && room.isSpaceRoom()) scan();
    };

    mx.on(ClientEvent.Sync, onSync);
    mx.on(RoomStateEvent.Events, onState);
    mx.on(RoomEvent.MyMembership, onMembership);
    scan();
    const timer = window.setInterval(scan, RESCAN_MS);
    return () => {
      mx.removeListener(ClientEvent.Sync, onSync);
      mx.removeListener(RoomStateEvent.Events, onState);
      mx.removeListener(RoomEvent.MyMembership, onMembership);
      window.clearInterval(timer);
    };
  }, [mx, scan]);

  return null;
}
