import { ClientContext as MatrixClient } from '../../../client/context';
import { putState } from '../../plugins/spear/matrix';
// Spear: let members start and join calls in rooms made before Spear set this on room creation.
//
// Older rooms keep the call member event at moderator level: unset (state_default 50) in private
// rooms, or an explicit 50 that the chat server writes into public rooms by default. A member then
// saw a greyed-out Join. New rooms get 0 (createRoom in create-room/utils.ts). For older rooms,
// whoever may change a room's permissions sets it to 0 the next time they open Spear, once per
// room: a marker state event records that it was done, so a later "moderators only" stays.
import { useEffect, useRef } from 'react';
import { useClient } from '../../hooks/useClient';
import { StateEvent } from '../../../types/matrix/room';
import { getRoomPermissionsAPI } from '../../hooks/useRoomPermissions';
import { getPowerLevels, IPowerLevels } from '../../hooks/usePowerLevels';

const CALL_MEMBER = StateEvent.GroupCallMemberPrefix as string;
const DONE_MARKER = 'io.spear.calls_opened';

/** The room's power levels if its calls are still moderator-only by default and I may open them. */
const needsCallPermission = (mx: MatrixClient, room: string): IPowerLevels | undefined => {
  if (mx.spaceRooms.read.has(room)) return undefined;
  if (
    mx.state.join.callsOpened.read.some((obj) => obj.roomId === room && obj.event.state_key === '')
  )
    return undefined;
  const state = mx.state.join.spearPower.read.find(
    (obj) => obj.roomId === room && obj.event.state_key === ''
  );
  if (!state) return undefined;
  const content = state.event.content as IPowerLevels;
  const current = content.events?.[CALL_MEMBER];
  if (current !== undefined && current !== 50) return undefined; // someone chose this value
  const me = mx.session.userId;
  const can = getRoomPermissionsAPI(mx.roomToCreators.read.get(room), getPowerLevels(state));
  if (!can.stateEvent('m.room.power_levels', me) || !can.stateEvent(DONE_MARKER, me)) {
    return undefined;
  }
  return content;
};

export async function openCallsInOldRooms(mx: MatrixClient): Promise<number> {
  let changed = 0;
  // One room at a time: a server with many rooms shouldn't see a burst of requests.
  // eslint-disable-next-line no-restricted-syntax
  for (const room of mx.rooms.join.read) {
    const content = needsCallPermission(mx, room);
    if (content) {
      try {
        // eslint-disable-next-line no-await-in-loop
        await putState(
          mx,
          room,
          'm.room.power_levels',
          { ...content, events: { ...(content.events ?? {}), [CALL_MEMBER]: 0 } },
          ''
        );
        // eslint-disable-next-line no-await-in-loop
        await putState(mx, room, DONE_MARKER, { v: 1 }, '');
        changed += 1;
      } catch {
        // Refused (rights changed meanwhile): try again next time the app opens.
      }
    }
  }
  return changed;
}

export function SpearCallPermission() {
  const mx = useClient();
  const done = useRef(false);

  useEffect(() => {
    const run = () => {
      if (done.current || mx.sync.controller.initialSync.read) return;
      done.current = true;
      openCallsInOldRooms(mx);
    };
    run();
    return mx.sync.controller.initialSync.subscribe(run);
  }, [mx]);

  return null;
}
