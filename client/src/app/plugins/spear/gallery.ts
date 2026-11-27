// Spear: Gallery. Messages are end-to-end encrypted, so the server can't index media; this reads
// each channel's history in the browser (newest first, a page at a time), decrypts it, and keeps
// the pictures, GIFs, videos and web links.
import { Direction, MatrixClient, MatrixEvent, MsgType } from 'matrix-js-sdk';
import { find as findLinks } from 'linkifyjs';
import { EncryptedAttachmentInfo } from 'browser-encrypt-attachment';
import { decryptFile, downloadEncryptedMedia, downloadMedia, mxcUrlToHttp } from '../../utils/matrix';
import { FALLBACK_MIMETYPE } from '../../utils/mimeTypes';
import { IEncryptedFile } from '../../../types/matrix/common';

export type MediaKind = 'image' | 'gif' | 'video' | 'link';

export type MediaSource = {
  mxc: string;
  mimetype: string;
  enc?: EncryptedAttachmentInfo;
};

export type GalleryItem = {
  key: string; // room id + event id (+ link number)
  roomId: string;
  eventId: string;
  sender: string;
  ts: number;
  kind: MediaKind;
  name: string;
  /** Media items: the file. Link items have `url` instead. */
  full?: MediaSource;
  url?: string;
  thumb?: MediaSource;
  width?: number;
  height?: number;
};

/** Events fetched per channel per "load" round. */
export const PAGE_EVENTS = 150;

const TEXT_TYPES: string[] = [MsgType.Text, MsgType.Notice, MsgType.Emote];

/** Web links in a text message (one item per distinct link). */
function toLinkItems(roomId: string, ev: MatrixEvent, body: string): GalleryItem[] {
  const eventId = ev.getId();
  if (!eventId) return [];
  const seen = new Set<string>();
  return findLinks(body, 'url')
    .map((l) => l.href)
    .filter((href) => {
      let u: URL;
      try {
        u = new URL(href);
      } catch {
        return false;
      }
      if (!/^https?:$/.test(u.protocol) || u.hostname === 'matrix.to' || seen.has(href)) return false;
      seen.add(href);
      return true;
    })
    .map((href, i) => ({
      key: `${roomId}|${eventId}|${i}`,
      roomId,
      eventId,
      sender: ev.getSender() ?? '',
      ts: ev.getTs(),
      kind: 'link' as const,
      name: href,
      url: href,
    }));
}

function toItems(roomId: string, ev: MatrixEvent): GalleryItem[] {
  if (ev.getType() !== 'm.room.message' || ev.isRedacted() || ev.isDecryptionFailure()) return [];
  const c = ev.getContent();
  if (c['m.relates_to']?.rel_type === 'm.replace') return []; // edits repeat the original
  if (TEXT_TYPES.includes(c.msgtype) && typeof c.body === 'string') {
    // Replies quote the earlier message after "> "; only look at the new text.
    const own = c.body
      .split('\n')
      .filter((line: string) => !line.startsWith('> '))
      .join('\n');
    return toLinkItems(roomId, ev, own);
  }
  const media = toMediaItem(roomId, ev);
  return media ? [media] : [];
}

function toMediaItem(roomId: string, ev: MatrixEvent): GalleryItem | undefined {
  const c = ev.getContent();
  if (c.msgtype !== MsgType.Image && c.msgtype !== MsgType.Video) return undefined;

  const info = c.info ?? {};
  const enc: IEncryptedFile | undefined = c.file;
  const mxc: unknown = enc?.url ?? c.url;
  if (typeof mxc !== 'string') return undefined;
  const mimetype: string =
    typeof info.mimetype === 'string'
      ? info.mimetype
      : c.msgtype === MsgType.Video
        ? 'video/mp4'
        : FALLBACK_MIMETYPE;

  let kind: MediaKind = 'image';
  if (c.msgtype === MsgType.Video) kind = 'video';
  else if (mimetype === 'image/gif') kind = 'gif';

  const thumbMxc: unknown = info.thumbnail_file?.url ?? info.thumbnail_url;
  const thumb =
    typeof thumbMxc === 'string' && typeof info.thumbnail_info?.mimetype === 'string'
      ? { mxc: thumbMxc, mimetype: info.thumbnail_info.mimetype, enc: info.thumbnail_file }
      : undefined;

  const eventId = ev.getId();
  if (!eventId) return undefined;
  return {
    key: `${roomId}|${eventId}`,
    roomId,
    eventId,
    sender: ev.getSender() ?? '',
    ts: ev.getTs(),
    kind,
    name: typeof c.body === 'string' ? c.body : 'media',
    full: { mxc, mimetype, enc },
    thumb,
    width: typeof info.w === 'number' ? info.w : undefined,
    height: typeof info.h === 'number' ? info.h : undefined,
  };
}

/**
 * One page of a channel's history, older than `from` (undefined = start at the newest).
 * Returns the media found and the token for the next older page (undefined = reached the start).
 */
export async function fetchMediaPage(
  mx: MatrixClient,
  roomId: string,
  from: string | undefined
): Promise<{ items: GalleryItem[]; next?: string }> {
  const res = await mx.createMessagesRequest(roomId, from ?? null, PAGE_EVENTS, Direction.Backward);
  const mapper = mx.getEventMapper();
  const events: MatrixEvent[] = res.chunk.map((raw: Parameters<typeof mapper>[0]) => mapper(raw));
  await Promise.all(events.map((ev: MatrixEvent) => mx.decryptEventIfNeeded(ev).catch(() => undefined)));
  const items = events.flatMap((ev: MatrixEvent) => toItems(roomId, ev));
  const next = res.chunk.length > 0 && res.end && res.end !== from ? res.end : undefined;
  return { items, next };
}

// Decrypted files are cached as object URLs while the Gallery is open, so filtering and
// reopening the viewer don't download them again. clearMediaCache() frees them.
const urlCache = new Map<string, Promise<string>>();

export function loadMediaUrl(
  mx: MatrixClient,
  src: MediaSource,
  useAuthentication: boolean
): Promise<string> {
  const cached = urlCache.get(src.mxc);
  if (cached) return cached;
  const p = (async () => {
    const httpUrl = mxcUrlToHttp(mx, src.mxc, useAuthentication);
    if (!httpUrl) throw new Error('Invalid media URL');
    const blob = src.enc
      ? await downloadEncryptedMedia(httpUrl, (buf) => decryptFile(buf, src.mimetype, src.enc!))
      : await downloadMedia(httpUrl);
    return URL.createObjectURL(blob);
  })();
  urlCache.set(src.mxc, p);
  p.catch(() => urlCache.delete(src.mxc));
  return p;
}

export function clearMediaCache() {
  urlCache.forEach((p) => p.then((u) => URL.revokeObjectURL(u)).catch(() => undefined));
  urlCache.clear();
}
