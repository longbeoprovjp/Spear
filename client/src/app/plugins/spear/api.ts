// Spear: client for the Spear extras served by spear-api (/api/*): the soundboard and GIF
// search. Every call is authenticated with the user's Matrix access token.
import type { ClientContext } from '../../../client/context';
import { CallEmbed } from '../call';

export type Sound = {
  id: string;
  name: string;
  emoji: string;
  mime: string;
  size: number;
  uploader: string;
  created: number;
};

export type SoundList = {
  sounds: Sound[];
  me: string;
  admin: boolean;
  max_bytes: number;
};

export type GifRendition = {
  url: string;
  width: number;
  height: number;
  size: number;
  mime: string;
};

export type GifResult = {
  id: string;
  title: string;
  preview: GifRendition;
  full: GifRendition;
};

export type GifPage = {
  results: GifResult[];
  has_next: boolean;
  page: number;
};

export const MAX_SOUND_SECONDS = 120;
export const PLAY_SOUND_ACTION = 'io.spear.play_sound';
export const STOP_SOUNDS_ACTION = 'io.spear.stop_sounds';

export async function apiFetch(
  mx: ClientContext,
  path: string,
  init: RequestInit = {}
): Promise<Response> {
  const headers = new Headers(init.headers);
  headers.set('Authorization', `Bearer ${mx.session.accessToken}`);
  const res = await fetch(`/api${path}`, { ...init, headers });
  if (!res.ok) {
    const body = await res.json().catch(() => ({}));
    throw new Error(body.error ?? `HTTP ${res.status}`);
  }
  return res;
}

// The last list is kept for the session, so the Soundboard doesn't start empty on every visit.
let savedSoundList: { mx: ClientContext; list: SoundList } | undefined;
let listSoundsRequests = 0;

export function savedSounds(mx: ClientContext): SoundList | undefined {
  return savedSoundList?.mx === mx ? savedSoundList.list : undefined;
}

export async function listSounds(mx: ClientContext): Promise<SoundList> {
  listSoundsRequests += 1;
  const request = listSoundsRequests;
  const list: SoundList = await (await apiFetch(mx, '/sounds')).json();
  // An older, slower answer could bring back a sound that was just deleted.
  if (request === listSoundsRequests) savedSoundList = { mx, list };
  return list;
}

// Cache recently played clips without retaining the whole soundboard in RAM.
const SOUND_CACHE_BYTES = 16 * 1024 * 1024;
const soundCache = new Map<string, ArrayBuffer>();
let cachedSoundBytes = 0;

export async function getSoundBytes(mx: ClientContext, id: string): Promise<ArrayBuffer> {
  const cached = soundCache.get(id);
  if (cached) {
    soundCache.delete(id);
    soundCache.set(id, cached);
    return cached;
  }
  const buf = await (await apiFetch(mx, `/sounds/${encodeURIComponent(id)}`)).arrayBuffer();
  if (buf.byteLength > SOUND_CACHE_BYTES || soundCache.has(id)) return buf;
  for (const [oldId, oldClip] of soundCache) {
    if (cachedSoundBytes + buf.byteLength <= SOUND_CACHE_BYTES) break;
    soundCache.delete(oldId);
    cachedSoundBytes -= oldClip.byteLength;
  }
  soundCache.set(id, buf);
  cachedSoundBytes += buf.byteLength;
  return buf;
}

/** Decodes the file to check it's real audio and within the length limit. Returns seconds. */
export async function measureAudio(file: Blob): Promise<number> {
  const ctx = new AudioContext();
  try {
    const decoded = await ctx.decodeAudioData(await file.arrayBuffer());
    return decoded.duration;
  } finally {
    ctx.close();
  }
}

export async function uploadSound(
  mx: ClientContext,
  file: File,
  name: string,
  emoji: string
): Promise<Sound> {
  const res = await apiFetch(mx, '/sounds', {
    method: 'POST',
    headers: {
      'x-sound-name': encodeURIComponent(name),
      'x-sound-emoji': encodeURIComponent(emoji),
      'Content-Type': 'application/octet-stream',
    },
    body: file,
  });
  return res.json();
}

export async function deleteSound(mx: ClientContext, id: string): Promise<void> {
  await apiFetch(mx, `/sounds/${encodeURIComponent(id)}`, { method: 'DELETE' });
}

function toBase64(buf: ArrayBuffer): string {
  const bytes = new Uint8Array(buf);
  let bin = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    bin += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(bin);
}

// Counts Stop presses per call so a play still downloading can be dropped.
const stopCounts = new WeakMap<CallEmbed, number>();

/** Plays a sound into the current call (handled by our Element Call fork). */
export async function playSoundInCall(
  mx: ClientContext,
  callEmbed: CallEmbed,
  sound: Sound
): Promise<void> {
  const stops = stopCounts.get(callEmbed) ?? 0;
  const audio = toBase64(await getSoundBytes(mx, sound.id));
  if ((stopCounts.get(callEmbed) ?? 0) !== stops) return;
  const reply = (await callEmbed.call.transport.send(PLAY_SOUND_ACTION, {
    audio,
    name: sound.name,
  })) as { error?: { message?: string } } | undefined;
  if (reply?.error) throw new Error(reply.error.message ?? 'Could not play the sound');
}

/** Stops every soundboard clip you started in this call (for everyone). */
export async function stopSoundsInCall(callEmbed: CallEmbed): Promise<void> {
  stopCounts.set(callEmbed, (stopCounts.get(callEmbed) ?? 0) + 1);
  await callEmbed.call.transport.send(STOP_SOUNDS_ACTION, {});
}

// Spear: Security page (admins only; api/src/security.rs).
export type RelayReport = {
  generated: number;
  ssh: {
    /** The relay couldn't read its SSH log: the numbers below are incomplete. */
    error?: string;
    failed_24h: number;
    failed_last_hour: number;
    addresses: number;
    top_addresses: { ip: string; count: number; first: number; last: number }[];
    top_usernames: { username: string; count: number }[];
    accepted: { ts: number; user: string; ip: string; method: string }[];
  };
  wireguard: {
    up: boolean;
    error?: string;
    interface?: string;
    peers?: {
      endpoint: string | null;
      allowed_ips: string;
      latest_handshake: number | null;
      rx_bytes: number;
      tx_bytes: number;
    }[];
  };
};

export type SecurityKind =
  | 'login_failed'
  | 'login_blocked'
  | 'probe'
  | 'federation'
  | 'rate_limited';
export type SecurityReport = {
  hours: number;
  log_since: number | null;
  requests_logged: number;
  totals: Partial<Record<SecurityKind, number>>;
  distinct_ips: number;
  ips: {
    ip: string;
    total: number;
    kinds: Partial<Record<SecurityKind, number>>;
    first: number;
    last: number;
    user_agent: string;
    paths: string[];
  }[];
  paths: { path: string; count: number }[];
  days: { day: number; kinds: Partial<Record<SecurityKind, number>> }[];
  login: {
    locked: { username: string; misses: number; seconds_left: number }[];
    usernames_tried: { username: string; misses: number }[];
  };
  now: number;
  relay: {
    enabled: boolean;
    /** When the latest relay report arrived (null = none since spear-api started). */
    received?: number | null;
    report?: RelayReport;
  };
};

export async function getSecurityReport(mx: ClientContext, hours: number): Promise<SecurityReport> {
  return (await apiFetch(mx, `/security/report?hours=${hours}`)).json();
}

/** Whether you're an Spear admin (SPEAR_ADMINS), asked once per session. */
let adminCheck: Promise<boolean> | undefined;
export function isSpearAdmin(mx: ClientContext): Promise<boolean> {
  adminCheck ??= listSounds(mx)
    .then((l) => l.admin)
    .catch(() => {
      adminCheck = undefined;
      return false;
    });
  return adminCheck;
}

/** Empty query = trending. */
export async function searchGifs(mx: ClientContext, q: string, page = 1): Promise<GifPage> {
  const params = new URLSearchParams({ q, page: String(page) });
  return (await apiFetch(mx, `/gifs/search?${params}`)).json();
}

/** Downloads the chosen GIF through our server so it can be re-uploaded (and encrypted). */
export async function downloadGif(gif: GifResult): Promise<File> {
  const res = await fetch(gif.full.url);
  if (!res.ok) throw new Error('Could not download the GIF');
  const blob = await res.blob();
  const ext = gif.full.mime === 'image/webp' ? 'webp' : 'gif';
  const base =
    (gif.title || 'gif')
      .replace(/[^\w\- ]+/g, '')
      .trim()
      .slice(0, 40) || 'gif';
  return new File([blob], `${base}.${ext}`, { type: gif.full.mime });
}

// Spear: Bots page (trackers set up by each person; see api/src/bots.rs).
export type BotVisibility = 'private' | 'shared';
export type BotKind = {
  kind: string;
  name: string;
  description: string;
  available: boolean;
};
export type Tracker = {
  id: string;
  kind: string;
  owner: string;
  name: string;
  visibility: BotVisibility;
  room_id: string;
  paused: boolean;
  created: number;
  config: {
    steam_id?: string;
    persona?: string;
    url?: string;
    keyword?: string;
    when?: 'appears' | 'disappears';
    present?: boolean;
    selector?: string;
    every?: number;
  };
};
export type BotsOverview = {
  ready: boolean;
  bot_user?: string;
  space_id?: string;
  catalog: BotKind[];
  mine: Tracker[];
  shared: Tracker[];
  max_per_user: number;
};

const jsonInit = (method: string, body: unknown): RequestInit => ({
  method,
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify(body),
});

export async function getBots(mx: ClientContext): Promise<BotsOverview> {
  return (await apiFetch(mx, '/bots')).json();
}

export async function createTracker(
  mx: ClientContext,
  req: { kind: string; name: string; visibility: BotVisibility; config: Record<string, string> }
): Promise<Tracker> {
  return (await apiFetch(mx, '/bots/trackers', jsonInit('POST', req))).json();
}

export async function updateTracker(
  mx: ClientContext,
  id: string,
  change: { name?: string; visibility?: BotVisibility; paused?: boolean }
): Promise<Tracker> {
  return (
    await apiFetch(mx, `/bots/trackers/${encodeURIComponent(id)}`, jsonInit('PATCH', change))
  ).json();
}

export async function deleteTracker(mx: ClientContext, id: string): Promise<void> {
  await apiFetch(mx, `/bots/trackers/${encodeURIComponent(id)}`, { method: 'DELETE' });
}

/** Asks the bot to invite you (shared trackers, or your own after leaving). Returns the room id. */
export async function joinTracker(mx: ClientContext, id: string): Promise<string> {
  const res = await (
    await apiFetch(mx, `/bots/trackers/${encodeURIComponent(id)}/join`, { method: 'POST' })
  ).json();
  return res.room_id as string;
}
