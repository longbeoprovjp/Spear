import { ClientContext as MatrixClient } from '../../../client/context';
import { request, MatrixError, putState, putAccountData, uploadContent } from './matrix';
import { getRoomPermissionsAPI } from '../../hooks/useRoomPermissions';
import { getPowerLevels } from '../../hooks/usePowerLevels';
// Spear: puts a picture made in Spear (features/room/MediaMaker.tsx) into an emoji or sticker pack.
import { AccountDataEvent } from '../../../types/matrix/accountData';
import { StateEvent } from '../../../types/matrix/room';
import { suffixRename } from '../../utils/common';
import { ImagePack, ImageUsage, PackContent, PackImage } from '../custom-emoji';

/** Where it can go: your own pack, or a pack of a room or space you may change. */
export type PackPlace = { id: string; label: string; roomId?: string; stateKey?: string };

/** The pack a room gets with its first picture made here. */
const NEW_PACK = 'spear';

export const packPlaces = (mx: MatrixClient, ids: string[]): PackPlace[] => {
  const mine: PackPlace = { id: 'me', label: 'Only me' };
  const userId = mx.session.userId;
  if (!userId) return [mine];
  const rooms = ids.map((roomId) => ({roomId, name: mx.roomToName.read.get(roomId) ?? roomId}));
  const shared = rooms
    .filter((room) =>
      getRoomPermissionsAPI(mx.roomToCreators.read.get(room.roomId),
        getPowerLevels(mx.state.join.spearPower.read.find((obj) => obj.roomId === room.roomId && obj.event.state_key === ''))).stateEvent(StateEvent.PoniesRoomEmotes as string, userId)
    )
    .flatMap((room): PackPlace[] => {
      const packs = mx.state.join.spearPacks.read.filter((obj) => obj.roomId === room.roomId)
        .map((obj) => ImagePack.fromStateEvent(room.roomId, obj.event)).filter((pack) => pack.address && !pack.deleted);
      // None yet: the first picture starts one.
      if (packs.length === 0) {
        return [
          {
            id: `${room.roomId}|${NEW_PACK}`,
            label: `Everyone in ${room.name}`,
            roomId: room.roomId,
            stateKey: NEW_PACK,
          },
        ];
      }
      return packs.map((pack) => ({
        id: `${room.roomId}|${pack.address?.stateKey}`,
        label: `Everyone in ${room.name}${
          pack.meta.name && pack.meta.name !== room.name ? ` (${pack.meta.name})` : ''
        }`,
        roomId: room.roomId,
        stateKey: pack.address?.stateKey,
      }));
    });
  // Two packs of a room can have the same name: one choice is enough, both would look the same.
  const seen = new Set<string>();
  const choices = shared.filter(({ roomId, label }) => {
    const key = JSON.stringify([roomId, label]);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  const byId = new Map(rooms.map((room) => [room.roomId, room]));
  const labels = new Map<string, number>();
  choices.forEach(({ label }) => labels.set(label, (labels.get(label) ?? 0) + 1));
  const distinct = choices.map((place) => {
    const room = place.roomId && byId.get(place.roomId);
    if (!room || labels.get(place.label) === 1) return place;
    const detail = mx.roomToAlias.read.get(room.roomId) || room.roomId;
    return { ...place, label: `${place.label} (${detail})` };
  });
  // Rooms without aliases can also have the same number of people.
  const used = new Set<string>();
  return [
    mine,
    ...distinct.map((place) => {
      if (used.has(place.label)) return { ...place, label: `${place.label} (${place.roomId})` };
      used.add(place.label);
      return place;
    }),
  ];
};

/** "My cat!" -> "My-cat": what can stand between two colons. */
export const toShortcode = (name: string): string =>
  name
    .trim()
    .replace(/\s+/g, '-')
    .replace(/[^\p{L}\p{N}_+.-]/gu, '')
    .slice(0, 40);

/**
 * The pack as the server has it. This browser's own copy can be a moment behind, and writing that
 * back would throw away an emoji that was just added. Any problem but "there is none yet" stops here.
 */
const readPack = async (mx: MatrixClient, place: PackPlace): Promise<PackContent> => {
  // Asked for directly: after the first sync the library's own functions answer from memory.
  const path = place.roomId
    ? `/rooms/${encodeURIComponent(place.roomId)}/state/${
        StateEvent.PoniesRoomEmotes
      }/${encodeURIComponent(place.stateKey ?? NEW_PACK)}`
    : `/user/${encodeURIComponent(mx.session.userId)}/account_data/${
        AccountDataEvent.PoniesUserEmotes
      }`;
  try {
    return await request<PackContent>(mx, 'GET', path);
  } catch (e) {
    if ((e as MatrixError).errcode === 'M_NOT_FOUND') return {};
    throw e;
  }
};

let pending = Promise.resolve();

/** Uploads the picture and adds it to the pack; gives the name it got (a taken name gets a number). */
export const addToPack = async (
  mx: MatrixClient,
  place: PackPlace,
  file: File,
  size: { width: number; height: number },
  name: string,
  usage: ImageUsage
): Promise<string> => {
  const result = pending.then(async () => {
    const { content_uri: url } = await uploadContent(mx, file, {
      name: file.name,
      type: file.type,
      includeFilename: false,
    });

    const room = place.roomId && mx.rooms.join.read.includes(place.roomId) ? {roomId:place.roomId, name:mx.roomToName.read.get(place.roomId)} : null;
    if (place.roomId && !room) throw new Error('That room is gone.');
    const image: PackImage = {
      url,
      usage: [usage],
      info: { w: size.width, h: size.height, mimetype: file.type, size: file.size },
    };

    // Another writer can replace the whole pack between our read and our write.
    /* eslint-disable no-await-in-loop */
    for (let attempt = 0; attempt < 3; attempt += 1) {
      if (attempt > 0) {
        await new Promise((resolve) => {
          setTimeout(resolve, 50 + Math.random() * 150);
        });
      }
      const content = await readPack(mx, place);
      const images = content.images ?? {};
      const shortcode = name in images ? suffixRename(name, (n) => n in images) : name;
      const next: PackContent = { ...content, images: { ...images, [shortcode]: image } };

      if (room) {
        await putState(mx,
          room.roomId,
          StateEvent.PoniesRoomEmotes as never,
          { ...next, pack: next.pack ?? { display_name: room.name } } as never,
          place.stateKey ?? NEW_PACK
        );
      } else {
        await putAccountData(mx, AccountDataEvent.PoniesUserEmotes as never, next as never);
      }
      const saved = await readPack(mx, place);
      if (saved.images?.[shortcode]?.url === url) return shortcode;
    }
    /* eslint-enable no-await-in-loop */
    throw new Error('The pack changed while saving. Try again in a moment.');
  });
  pending = result.then(
    () => undefined,
    () => undefined
  );
  return result;
};
