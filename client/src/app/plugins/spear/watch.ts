// Spear: Watch Together rooms. A watch room is a voice room with an `io.spear.watch_room` state
// marker. Playback is shared through `io.spear.watch` timeline events, each carrying the whole
// state (current item, playing, position, queue), so whoever joins late only needs the latest one.
// In encrypted rooms these events are end-to-end encrypted like messages.
//
// Concurrency: every event has seq = previous seq + 1. Everyone keeps the highest seq; two events
// with the same seq (two people clicked at once) are settled by the earlier server timestamp, then
// the event id, so all clients pick the same winner.
import { useCallback, useEffect, useRef, useState } from 'react';
import { MatrixClient, MatrixEvent, Room, RoomEvent } from 'matrix-js-sdk';
import { IEncryptedFile } from '../../../types/matrix/common';

export const WATCH_EVENT = 'io.spear.watch';
export const WATCH_ROOM_STATE = 'io.spear.watch_room';
const MAX_QUEUE = 50;

export type WatchKind = 'youtube' | 'soundcloud' | 'file' | 'upload';

export type WatchItem = {
  id: string;
  kind: WatchKind;
  title: string;
  by: string;
  /** youtube: video id; soundcloud/file: the URL */
  url?: string;
  videoId?: string;
  start?: number;
  /** upload: the encrypted (or plain) file in this room */
  mxc?: string;
  enc?: IEncryptedFile;
  mimetype?: string;
};

export type WatchState = {
  v: 1;
  seq: number;
  item: WatchItem | null;
  playing: boolean;
  /** seconds into the item at `ts` */
  position: number;
  queue: WatchItem[];
  by: string;
};

export type SyncedWatchState = WatchState & { ts: number; eventId?: string };

export const isWatchRoom = (room: Room): boolean =>
  !!room.currentState.getStateEvents(WATCH_ROOM_STATE, '');

export const newItemId = () => Math.random().toString(36).slice(2, 10);

/** Where playback should be right now, given the shared state. */
export const expectedPosition = (s: SyncedWatchState, now = Date.now()): number =>
  s.playing ? s.position + Math.max(0, now - s.ts) / 1000 : s.position;

const VIDEO_FILE = /\.(mp4|m4v|webm|ogv|ogg|mov|mp3|m4a|aac|wav|flac|opus)(\?|#|$)/i;

/** Turns a pasted link into a playable item, or explains why it can't be played. */
export function parseWatchUrl(raw: string, by: string): WatchItem | string {
  let u: URL;
  try {
    u = new URL(raw.trim());
  } catch {
    return 'That is not a link. Paste a YouTube, SoundCloud or video file link.';
  }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') return 'Only web links can be played.';
  const host = u.hostname.replace(/^(www|m|music)\./, '');
  const id = newItemId();

  if (host === 'youtube.com' || host === 'youtube-nocookie.com' || host === 'youtu.be') {
    let videoId: string | null = null;
    if (host === 'youtu.be') videoId = u.pathname.slice(1).split('/')[0];
    else if (u.pathname === '/watch') videoId = u.searchParams.get('v');
    else {
      const m = u.pathname.match(/^\/(shorts|embed|live|v)\/([^/?#]+)/);
      if (m) videoId = m[2];
    }
    if (!videoId || !/^[A-Za-z0-9_-]{6,20}$/.test(videoId)) return "Couldn't find the video in that YouTube link.";
    const t = u.searchParams.get('t') ?? u.searchParams.get('start');
    const start = t ? parseInt(t, 10) : undefined;
    return { id, kind: 'youtube', videoId, url: u.href, title: 'YouTube video', by, start: Number.isFinite(start) ? start : undefined };
  }
  if (host === 'soundcloud.com') {
    if (u.pathname.split('/').filter(Boolean).length < 2) return 'Paste the link of a SoundCloud track or playlist.';
    return { id, kind: 'soundcloud', url: `https://soundcloud.com${u.pathname}`, title: decodeURIComponent(u.pathname.split('/').filter(Boolean).slice(-1)[0]).replace(/-/g, ' '), by };
  }
  if (host === 'on.soundcloud.com') return 'Short SoundCloud links can\'t be played; open it and copy the full soundcloud.com link.';
  if (VIDEO_FILE.test(u.pathname)) {
    return { id, kind: 'file', url: u.href, title: decodeURIComponent(u.pathname.split('/').pop() ?? 'video'), by };
  }
  return "That site can't be played here. Supported: YouTube, SoundCloud, and direct video or audio file links (.mp4, .webm, .mp3, …). For Netflix and similar, share your screen in the call instead.";
}

function parseState(ev: MatrixEvent): SyncedWatchState | undefined {
  if (ev.getType() !== WATCH_EVENT || ev.isRedacted()) return undefined;
  const c = ev.getContent() as Partial<WatchState>;
  if (c.v !== 1 || typeof c.seq !== 'number' || typeof c.position !== 'number' || !Array.isArray(c.queue)) return undefined;
  return {
    v: 1,
    seq: c.seq,
    item: c.item ?? null,
    playing: !!c.playing,
    position: Math.max(0, c.position),
    queue: c.queue.slice(0, MAX_QUEUE),
    by: typeof c.by === 'string' ? c.by : ev.getSender() ?? '',
    ts: ev.getTs(),
    eventId: ev.getId(),
  };
}

/** Same rule on every client, so everyone ends up on the same state. */
const wins = (a: SyncedWatchState, b: SyncedWatchState | undefined): boolean => {
  if (!b) return true;
  if (a.seq !== b.seq) return a.seq > b.seq;
  if (a.ts !== b.ts) return a.ts < b.ts;
  return (a.eventId ?? '') < (b.eventId ?? '');
};

const EMPTY = (by: string): SyncedWatchState => ({ v: 1, seq: 0, item: null, playing: false, position: 0, queue: [], by, ts: Date.now() });

/**
 * The room's shared playback state and a function to change it. `isWatcher` says who is in the
 * room's call right now: live changes from anyone else are ignored, so only watchers control
 * playback.
 */
export function useWatchSync(mx: MatrixClient, room: Room, isWatcher: (userId: string) => boolean) {
  const [state, setState] = useState<SyncedWatchState>();
  const current = useRef<SyncedWatchState>();
  const watcher = useRef(isWatcher);
  watcher.current = isWatcher;

  const consider = useCallback((s: SyncedWatchState | undefined) => {
    if (s && wins(s, current.current)) {
      current.current = s;
      setState(s);
    }
  }, []);

  // Initial state: the newest watch event in the loaded history, paging back a little if needed.
  useEffect(() => {
    let cancelled = false;
    current.current = undefined;
    setState(undefined);
    (async () => {
      const timeline = room.getLiveTimeline();
      for (let page = 0; page < 6 && !cancelled; page += 1) {
        const events = timeline.getEvents();
        // eslint-disable-next-line no-await-in-loop
        await Promise.all(events.map((e: MatrixEvent) => mx.decryptEventIfNeeded(e).catch(() => undefined)));
        events.forEach((e: MatrixEvent) => consider(parseState(e)));
        if (current.current) break;
        // eslint-disable-next-line no-await-in-loop
        const more = await mx.paginateEventTimeline(timeline, { backwards: true, limit: 100 }).catch(() => false);
        if (!more) break;
      }
      if (!cancelled && !current.current) {
        current.current = EMPTY(mx.getSafeUserId());
        setState(current.current);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [mx, room, consider]);

  // Live updates (including our own, as soon as they're sent).
  useEffect(() => {
    const onTimeline = (ev: MatrixEvent, r: Room | undefined, toStart?: boolean) => {
      if (r?.roomId !== room.roomId) return;
      // Older history (paged in at the start) is handled by the initial load above.
      if (!toStart && !watcher.current(ev.getSender() ?? '')) return;
      mx.decryptEventIfNeeded(ev)
        .catch(() => undefined)
        .then(() => consider(parseState(ev)));
    };
    mx.on(RoomEvent.Timeline, onTimeline);
    return () => {
      mx.removeListener(RoomEvent.Timeline, onTimeline);
    };
  }, [mx, room, consider]);

  const update = useCallback(
    async (change: Partial<Omit<WatchState, 'v' | 'seq' | 'by'>>) => {
      const base = current.current ?? EMPTY(mx.getSafeUserId());
      const next: WatchState = {
        v: 1,
        seq: base.seq + 1,
        item: base.item,
        playing: base.playing,
        position: base.position,
        queue: base.queue,
        ...change,
        by: mx.getSafeUserId(),
      };
      next.queue = next.queue.slice(0, MAX_QUEUE);
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      await mx.sendEvent(room.roomId, WATCH_EVENT as any, next as any);
    },
    [mx, room]
  );

  return { state, update, latest: current };
}
