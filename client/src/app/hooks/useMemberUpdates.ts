// Spear: re-render when a room member's own state changes (new avatar or display name).
// Components that read a member's avatar straight from room state (e.g. the profile card) kept
// showing the old picture until something else made them re-render.
import { useEffect, useState } from 'react';
import { MatrixEvent, Room, RoomMember, RoomState, RoomStateEvent } from 'matrix-js-sdk';
import { useMatrixClient } from './useMatrixClient';

/** Returns a counter that goes up each time `userId`'s member event in `room` changes. */
export const useMemberUpdates = (room: Room, userId: string): number => {
  const mx = useMatrixClient();
  const [version, setVersion] = useState(0);

  useEffect(() => {
    const onMembers = (_event: MatrixEvent, state: RoomState, member: RoomMember) => {
      if (state.roomId === room.roomId && member.userId === userId) setVersion((v) => v + 1);
    };
    mx.on(RoomStateEvent.Members, onMembers);
    return () => {
      mx.removeListener(RoomStateEvent.Members, onMembers);
    };
  }, [mx, room, userId]);

  return version;
};
