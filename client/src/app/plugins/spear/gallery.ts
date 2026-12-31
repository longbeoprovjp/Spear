import { ObjectReader } from 'neurone/lib/utils';
import type { ClientContext } from '../../../client/context';
import { TimelineEvent as MatrixEvent, messages } from './matrix';
import { MsgType, IImageContent } from '../../../types/matrix/common';
import { mxcToHttp } from '../../../client/mxcToHttp';
// Spear: Gallery. Messages are end-to-end encrypted, so the server can't index media; this reads
// each channel's history in the browser (newest first, a page at a time), decrypts it, and keeps
// the pictures, GIFs, videos and web links.
import { find as findLinks } from 'linkifyjs';
import { EncryptedAttachmentInfo } from 'browser-encrypt-attachment';
import { decryptFile, downloadEncryptedMedia, downloadMedia } from '../../utils/matrix';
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
  const eventId = ev.event_id;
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
      sender: ev.sender ?? '',
      ts: ev.origin_server_ts,
      kind: 'link' as const,
      name: href,
      url: href,
    }));
}

function toItems(roomId: string, ev: MatrixEvent): GalleryItem[] {
  if (ev.type !== 'm.room.message' || ObjectReader.object(ev.unsigned, 'redacted_because')) return [];
  const c = ev.content as Omit<IImageContent, 'msgtype'> & {msgtype:string; body?:string};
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
  const c = ev.content as Omit<IImageContent, 'msgtype'> & {msgtype:string; body?:string};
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

  const eventId = ev.event_id;
  if (!eventId) return undefined;
  return {
    key: `${roomId}|${eventId}`,
    roomId,
    eventId,
    sender: ev.sender ?? '',
    ts: ev.origin_server_ts,
    kind,
    name: typeof c.body === 'string' ? c.body : 'media',
    full: { mxc, mimetype, enc },
    thumb,
    width: typeof info.w === 'number' ? info.w : undefined,
    height: typeof info.h === 'number' ? info.h : undefined,
  };
}

export type MediaPage = {
  items: GalleryItem[];
  /** Token for the next older page (undefined = reached the start). */
  next?: string;
  /** Every event in the page, newest first, also those without media. */
  eventIds: string[];
  /** Messages that were deleted by events in this page. */
  redacted: string[];
};

export type FetchPage = (roomId: string, from: string | undefined) => Promise<MediaPage>;

/** What the Gallery has loaded. Kept for the session, so coming back to the page is instant. */
export type GalleryState = {
  /** Newest first. Always replaced, never changed in place. */
  items: GalleryItem[];
  /** Per channel: the token for its next older page (null = start reached) and its newest event. */
  rooms: Map<string, { next: string | null; newest?: string }>;
  /** The first load is done: from now on only look for news. */
  loaded: boolean;
  /** Loading jobs run one after the other, also when you leave the page and come back. */
  work: Promise<unknown>;
  /** Object URLs of downloaded files, least recently used first. bytes is 0 while loading. */
  urls: Map<string, { url: Promise<string>; bytes: number }>;
};

export function newGalleryState(): GalleryState {
  return {
    items: [],
    rooms: new Map(),
    loaded: false,
    work: Promise.resolve(),
    urls: new Map(),
  };
}

const revoke = (url: Promise<string>) => {
  url.then((u) => URL.revokeObjectURL(u)).catch(() => undefined);
};

let remembered: { mx: ClientContext; state: GalleryState } | undefined;

/** The Gallery of this account. Another account starts empty and the old files are freed. */
export function galleryState(mx: ClientContext): GalleryState {
  if (remembered?.mx === mx) return remembered.state;
  remembered?.state.urls.forEach((entry) => revoke(entry.url));
  const state = newGalleryState();
  remembered = { mx, state };
  return state;
}

/** One page of a channel's history, older than `from` (undefined = start at the newest). */
export async function fetchMediaPage(
  mx: ClientContext,
  roomId: string,
  from: string | undefined
): Promise<MediaPage> {
  const res = await messages(mx, roomId, PAGE_EVENTS, from);
  const events = res.chunk;
  const items = events.flatMap((ev: MatrixEvent) => toItems(roomId, ev));
  const eventIds = events.flatMap((ev: MatrixEvent) => (ev.event_id ? [ev.event_id] : []));
  const redacted = events.flatMap((ev: MatrixEvent) => {
    if (ev.type !== 'm.room.redaction') return [];
    const id = ObjectReader.string(ev, 'redacts') ?? ObjectReader.string(ev.content, 'redacts');
    return id ? [id] : [];
  });
  const next = res.chunk.length > 0 && res.end && res.end !== from ? res.end : undefined;
  return { items, next, eventIds, redacted };
}

// Watch Together's files. The Gallery has its own cache (loadGalleryUrl), so closing the Gallery
// can't take away a video that is being watched.
const urlCache = new Map<string, Promise<string>>();

async function downloadMediaBlob(
  mx: ClientContext,
  src: MediaSource,
  useAuthentication: boolean
): Promise<Blob> {
  const httpUrl = mxcToHttp(mx.session.baseUrl, src.mxc, useAuthentication).url();
  if (!httpUrl) throw new Error('Invalid media URL');
  return src.enc
    ? downloadEncryptedMedia(httpUrl, (buf) => decryptFile(buf, src.mimetype, src.enc!))
    : downloadMedia(httpUrl);
}

export function loadMediaUrl(
  mx: ClientContext,
  src: MediaSource,
  useAuthentication: boolean
): Promise<string> {
  const cached = urlCache.get(src.mxc);
  if (cached) return cached;
  const p = downloadMediaBlob(mx, src, useAuthentication).then((blob) => URL.createObjectURL(blob));
  urlCache.set(src.mxc, p);
  p.catch(() => urlCache.delete(src.mxc));
  return p;
}

/** Like loadMediaUrl, for the Gallery: trimGalleryUrls frees these when the page closes. */
export function loadGalleryUrl(
  mx: ClientContext,
  src: MediaSource,
  useAuthentication: boolean
): Promise<string> {
  const state = galleryState(mx);
  const cached = state.urls.get(src.mxc);
  if (cached) {
    state.urls.delete(src.mxc);
    state.urls.set(src.mxc, cached);
    return cached.url;
  }

  const entry: { url: Promise<string>; bytes: number } = {
    url: Promise.resolve(''),
    bytes: 0,
  };
  entry.url = downloadMediaBlob(mx, src, useAuthentication)
    .then((blob) => {
      entry.bytes = blob.size;
      return URL.createObjectURL(blob);
    })
    .catch((error) => {
      state.urls.delete(src.mxc);
      throw error;
    });
  state.urls.set(src.mxc, entry);
  return entry.url;
}

/** Loads a channel's next older page. Returns how many items it had. */
export async function loadOlderPage(
  state: GalleryState,
  roomId: string,
  fetchPage: FetchPage
): Promise<number> {
  const room = state.rooms.get(roomId);
  if (room?.next === null) return 0;
  const page = await fetchPage(roomId, room?.next);
  const redacted = new Set(page.redacted);
  const items = state.items.filter((item) => !redacted.has(item.eventId));
  const seen = new Set(items.map((item) => item.key));
  const added = page.items.filter((item) => !redacted.has(item.eventId) && !seen.has(item.key));
  state.rooms.set(roomId, {
    next: page.next ?? null,
    newest: room ? room.newest : page.eventIds[0],
  });
  state.items = [...items, ...added].sort((a, b) => b.ts - a.ts);
  return page.items.length;
}

/** Pages read to find the newest event we know. Beyond that the channel starts over. */
const MAX_REFRESH_PAGES = 3;

/**
 * Looks for news in a channel that was loaded before. The pages it reads replace what we had for
 * those messages, so deleted pictures go and pictures that couldn't be decrypted earlier appear.
 */
export async function refreshRoom(
  state: GalleryState,
  roomId: string,
  fetchPage: FetchPage
): Promise<void> {
  const room = state.rooms.get(roomId);
  if (!room?.newest) {
    state.rooms.delete(roomId);
    await loadOlderPage(state, roomId, fetchPage);
    return;
  }

  const pages: MediaPage[] = [];
  let from: string | undefined;
  let found = false;
  for (let i = 0; i < MAX_REFRESH_PAGES; i += 1) {
    // eslint-disable-next-line no-await-in-loop
    const page = await fetchPage(roomId, from);
    pages.push(page);
    if (page.eventIds.includes(room.newest)) {
      found = true;
      break;
    }
    if (!page.next) break;
    from = page.next;
  }

  const eventIds = new Set(pages.flatMap((page) => page.eventIds));
  const redacted = new Set(pages.flatMap((page) => page.redacted));
  const pageItems = pages.flatMap((page) => page.items).filter((item) => !redacted.has(item.eventId));
  // Not found: too much happened to know what's in between. Keep only what was just read, and
  // "Load older" continues from there without a hole.
  const replacedIds = found
    ? new Set([...eventIds, ...redacted])
    : new Set(state.items.filter((item) => item.roomId === roomId).map((item) => item.eventId));
  const items = state.items.filter(
    (item) => item.roomId !== roomId || !replacedIds.has(item.eventId)
  );
  const seen = new Set(items.map((item) => item.key));
  const added = pageItems.filter((item) => !seen.has(item.key));
  state.rooms.set(roomId, {
    next: found ? room.next : pages[pages.length - 1].next ?? null,
    newest: pages[0].eventIds[0] ?? room.newest,
  });
  state.items = [...items, ...added].sort((a, b) => b.ts - a.ts);
}

/** Frees the least recently used files until the rest fits. Only when no picture is on screen. */
export function trimGalleryUrls(state: GalleryState, maxBytes = 64 * 1024 * 1024): void {
  let total = 0;
  state.urls.forEach((entry) => {
    total += entry.bytes;
  });
  state.urls.forEach((entry, mxc) => {
    if (total <= maxBytes || entry.bytes === 0) return;
    state.urls.delete(mxc);
    total -= entry.bytes;
    revoke(entry.url);
  });
}
