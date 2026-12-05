// Spear: the server's "general" chat, the one room everyone starts in. Nobody is joined to other
// rooms automatically any more: people find public rooms in Explore Community (View, then Join).
// New accounts join #general:<server> through the chat server's auto-join list (SPEAR_AUTO_JOIN,
// default ["#general:<server>"] in server/docker-compose.yml).
//
// When an admin (a member of #admins) opens the app and #general doesn't exist yet, this gives
// that address to an existing public room named "general", or creates one: so on a new server
// the host sees the Admin room and a general chat, and every new member lands in it.
// The same goes for #games, where the server bot posts when a game server comes online or goes
// offline (SPEAR_GAMES_ROOM in spear-api). Only the host is in it at first; others find it in
// Explore. It isn't encrypted (the bot doesn't do encryption) and can be previewed before joining.
// It also renames the chat server's "<domain> Admin Room" to "Admin room". Home lists general first.
import { useEffect, useRef } from 'react';
import { ClientEvent, EventType, MatrixClient, Preset, SyncState, Visibility } from 'matrix-js-sdk';
import { useMatrixClient } from '../../hooks/useMatrixClient';
import { findAdminRoom } from '../../plugins/spear/invites';
import { removeServerAddedFlag } from '../../plugins/spear/profile';

export const generalAlias = (domain: string) => `#general:${domain}`;
export const gamesAlias = (domain: string) => `#games:${domain}`;

/**
 * Makes sure `alias` points at a room: gives it to an existing public room with that name, or
 * creates one (public and listed in Explore; history readable before joining when not encrypted).
 * Returns false when it couldn't (no permission, server refused).
 */
async function ensureRoom(
  mx: MatrixClient,
  alias: string,
  room: { name: string; topic: string; encrypted: boolean }
): Promise<boolean> {
  try {
    await mx.getRoomIdForAlias(alias);
    return true; // already there
  } catch {
    // not there yet
  }
  try {
    const dir = await mx.publicRooms({ limit: 500 });
    const existing = dir.chunk.find(
      (r) => r.name?.trim().toLowerCase() === room.name && r.room_type !== 'm.space'
    );
    if (existing) {
      await mx.createAlias(alias, existing.room_id);
      await mx.sendStateEvent(existing.room_id, EventType.RoomCanonicalAlias, { alias }, '');
      return true;
    }
    await mx.createRoom({
      name: room.name,
      topic: room.topic,
      preset: Preset.PublicChat,
      visibility: Visibility.Public,
      room_alias_name: alias.slice(1).split(':')[0],
      initial_state: room.encrypted
        ? [{ type: 'm.room.encryption', state_key: '', content: { algorithm: 'm.megolm.v1.aes-sha2' } }]
        : [{ type: 'm.room.history_visibility', state_key: '', content: { history_visibility: 'world_readable' } }],
    });
    return true;
  } catch {
    return false;
  }
}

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

      const general = await ensureRoom(mx, generalAlias(domain), {
        name: 'general',
        topic: 'Everyone on the server starts here.',
        encrypted: true,
      });
      const games = await ensureRoom(mx, gamesAlias(domain), {
        name: 'games',
        topic: 'Game servers coming online and going offline. Start them from the Games page.',
        encrypted: false,
      });
      // No permission or the server refused: try again next time the app opens.
      if (!general || !games) done.current = false;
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
