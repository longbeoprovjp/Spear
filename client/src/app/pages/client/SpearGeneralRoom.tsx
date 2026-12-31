import { ClientContext as MatrixClient } from '../../../client/context';
import { request, enc, putState } from '../../plugins/spear/matrix';
import { getMxIdServer } from '../../utils/matrix';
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
import { useClient } from '../../hooks/useClient';
import { findAdminRoom } from '../../plugins/spear/invites';
import { removeServerAddedFlag } from '../../plugins/spear/profile';
import { createVoiceRoomPowerLevelsOverride } from '../../components/create-room';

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
    await request(mx, 'GET', '/directory/room/' + enc(alias));
    return true; // already there
  } catch {
    // not there yet
  }
  try {
    const dir = await request<{chunk: {room_id: string; name?: string; room_type?: string}[]}>(mx, 'GET', '/publicRooms?limit=500');
    const existing = dir.chunk.find(
      (r) => r.name?.trim().toLowerCase() === room.name && r.room_type !== 'm.space'
    );
    if (existing) {
      await request(mx, 'PUT', '/directory/room/' + enc(alias), { room_id: existing.room_id });
      await putState(mx, existing.room_id, 'm.room.canonical_alias', { alias }, '');
      return true;
    }
    await request(mx, 'POST', '/createRoom', {
      name: room.name,
      topic: room.topic,
      preset: 'public_chat',
      visibility: 'public',
      // Members may start or join calls here (see createRoom in create-room/utils.ts).
      power_level_content_override: createVoiceRoomPowerLevelsOverride(),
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
  const mx = useClient();
  const done = useRef(false);

  useEffect(() => {
    const ensure = async () => {
      if (done.current || !mx.sync.observable.read?.[1]) return;
      done.current = true;
      const domain = getMxIdServer(mx.session.userId);
      if (!domain) return;
      const adminRoom = await findAdminRoom(mx);
      if (!adminRoom) return; // only admins set things up

      // The chat server names its admin room "<domain> Admin Room"; keep the domain out of sight.
      if (adminRoom.name?.includes(domain)) {
        await putState(mx, adminRoom.roomId, 'm.room.name', {name:'Admin room'}).catch(() => undefined);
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
    removeServerAddedFlag(mx).catch(console.error);
    return mx.sync.observable.subscribe(() => { ensure(); });
  }, [mx]);

  return null;
}
