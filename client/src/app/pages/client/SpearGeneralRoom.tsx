// Spear: the server's "general" chat, the one room everyone starts in. Nobody is joined to other
// rooms automatically any more: people find public rooms in Explore Community (View, then Join).
// New accounts join #general:<server> through the chat server's auto-join list (SPEAR_AUTO_JOIN,
// default ["#general:<server>"] in server/docker-compose.yml).
//
// When an admin (a member of #admins) opens the app and #general doesn't exist yet, this gives
// that address to an existing public room named "general", or creates one: so on a new server
// the host sees the Admin room and a general chat, and every new member lands in it. It also
// renames the chat server's "<domain> Admin Room" to "Admin room". Home lists general first.
import { useEffect, useRef } from 'react';
import { ClientEvent, EventType, Preset, SyncState, Visibility } from 'matrix-js-sdk';
import { useMatrixClient } from '../../hooks/useMatrixClient';
import { findAdminRoom } from '../../plugins/spear/invites';
import { removeServerAddedFlag } from '../../plugins/spear/profile';

export const generalAlias = (domain: string) => `#general:${domain}`;

export function SpearGeneralRoom() {
  const mx = useMatrixClient();
  const done = useRef(false);

  useEffect(() => {
    const ensure = async () => {
      if (done.current || !mx.isInitialSyncComplete()) return;
      done.current = true;
      const domain = mx.getDomain();
      if (!domain) return;
      const adminRoom = await findAdminRoom(mx);
      if (!adminRoom) return; // only admins set things up

      // The chat server names its admin room "<domain> Admin Room"; keep the domain out of sight.
      if (adminRoom.name.includes(domain)) {
        await mx.setRoomName(adminRoom.roomId, 'Admin room').catch(() => undefined);
      }

      const alias = generalAlias(domain);
      try {
        await mx.getRoomIdForAlias(alias);
        return; // already there
      } catch {
        // not there yet
      }

      // An existing public room called "general" gets the address; otherwise make one.
      try {
        const dir = await mx.publicRooms({ limit: 500 });
        const existing = dir.chunk.find(
          (r) => r.name?.trim().toLowerCase() === 'general' && r.room_type !== 'm.space'
        );
        if (existing) {
          await mx.createAlias(alias, existing.room_id);
          await mx.sendStateEvent(existing.room_id, EventType.RoomCanonicalAlias, { alias }, '');
          return;
        }
        await mx.createRoom({
          name: 'general',
          topic: 'Everyone on the server starts here.',
          preset: Preset.PublicChat,
          visibility: Visibility.Public,
          room_alias_name: 'general',
          initial_state: [
            {
              type: 'm.room.encryption',
              state_key: '',
              content: { algorithm: 'm.megolm.v1.aes-sha2' },
            },
          ],
        });
      } catch {
        // No permission or the server refused: try again next time the app opens.
        done.current = false;
      }
    };

    ensure();
    const onSync = (state: SyncState) => {
      if (state === SyncState.Prepared || state === SyncState.Syncing) ensure();
      // Strip the flag the server used to append to new accounts' names (once per account).
      if (state === SyncState.Prepared) removeServerAddedFlag(mx);
    };
    mx.on(ClientEvent.Sync, onSync);
    return () => {
      mx.removeListener(ClientEvent.Sync, onSync);
    };
  }, [mx]);

  return null;
}
