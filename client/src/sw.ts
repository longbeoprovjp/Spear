/// <reference lib="WebWorker" />

export type {};
declare const self: ServiceWorkerGlobalScope;

type SessionInfo = {
  accessToken: string;
  baseUrl: string;
};

/**
 * Store session per client (tab)
 */
const sessions = new Map<string, SessionInfo>();

const clientToResolve = new Map<string, (value: SessionInfo | undefined) => void>();
const clientToSessionPromise = new Map<string, Promise<SessionInfo | undefined>>();

async function cleanupDeadClients() {
  const activeClients = await self.clients.matchAll();
  const activeIds = new Set(activeClients.map((c) => c.id));

  Array.from(sessions.keys()).forEach((id) => {
    if (!activeIds.has(id)) {
      sessions.delete(id);
      clientToResolve.delete(id);
      clientToSessionPromise.delete(id);
    }
  });
}

function setSession(clientId: string, accessToken: any, baseUrl: any) {
  if (typeof accessToken === 'string' && typeof baseUrl === 'string') {
    sessions.set(clientId, { accessToken, baseUrl });
  } else {
    // Logout or invalid session
    sessions.delete(clientId);
  }

  const resolveSession = clientToResolve.get(clientId);
  if (resolveSession) {
    resolveSession(sessions.get(clientId));
    clientToResolve.delete(clientId);
    clientToSessionPromise.delete(clientId);
  }
}

function requestSession(client: Client): Promise<SessionInfo | undefined> {
  const promise =
    clientToSessionPromise.get(client.id) ??
    new Promise((resolve) => {
      clientToResolve.set(client.id, resolve);
      client.postMessage({ type: 'requestSession' });
    });

  if (!clientToSessionPromise.has(client.id)) {
    clientToSessionPromise.set(client.id, promise);
  }

  return promise;
}

async function requestSessionWithTimeout(
  clientId: string,
  // Spear: 3 s was too short while the page is busy starting up (crypto init, first sync);
  // media then went out without the token and showed "Failed to load image".
  timeoutMs = 10000
): Promise<SessionInfo | undefined> {
  const client = await self.clients.get(clientId);
  if (!client) return undefined;

  const sessionPromise = requestSession(client);

  const timeout = new Promise<undefined>((resolve) => {
    setTimeout(() => resolve(undefined), timeoutMs);
  });

  return Promise.race([sessionPromise, timeout]);
}

self.addEventListener('install', () => {
  self.skipWaiting();
});

self.addEventListener('activate', (event: ExtendableEvent) => {
  event.waitUntil(
    (async () => {
      await self.clients.claim();
      await cleanupDeadClients();
    })()
  );
});

/**
 * Receive session updates from clients
 */
self.addEventListener('message', (event: ExtendableMessageEvent) => {
  const client = event.source as Client | null;
  if (!client) return;

  const { type, accessToken, baseUrl } = event.data || {};

  if (type === 'setSession') {
    setSession(client.id, accessToken, baseUrl);
    cleanupDeadClients();
  }
});

const MEDIA_PATHS = ['/_matrix/client/v1/media/download', '/_matrix/client/v1/media/thumbnail'];

function mediaPath(url: string): boolean {
  try {
    const { pathname } = new URL(url);
    return MEDIA_PATHS.some((p) => pathname.startsWith(p));
  } catch {
    return false;
  }
}

function validMediaRequest(url: string, baseUrl: string): boolean {
  return MEDIA_PATHS.some((p) => {
    const validUrl = new URL(p, baseUrl);
    return url.startsWith(validUrl.href);
  });
}

function fetchConfig(token: string): RequestInit {
  return {
    headers: {
      Authorization: `Bearer ${token}`,
    },
    cache: 'default',
  };
}

// Spear: animated avatars. continuwuity's thumbnails are always a still image, but they carry
// the original file's Content-Type. When that says image/gif, fetch the original instead so
// GIF avatars (user, room, space) animate. Originals over ANIMATED_MAX stay as the still.
const ANIMATED_MAX = 8 * 1024 * 1024;

async function fetchMedia(url: string, token: string): Promise<Response> {
  const res = await fetch(url, fetchConfig(token));
  const { pathname } = new URL(url);
  if (!res.ok || !pathname.includes('/media/thumbnail/')) return res;
  if (res.headers.get('Content-Type')?.split(';')[0].trim() !== 'image/gif') return res;

  try {
    const original = await fetch(
      new URL(pathname.replace('/media/thumbnail/', '/media/download/'), url).href,
      fetchConfig(token)
    );
    // Downloads come chunked (no Content-Length), so read up to the cap and give up past it.
    const reader = original.ok ? original.body?.getReader() : undefined;
    if (reader) {
      const chunks: Uint8Array[] = [];
      let total = 0;
      for (;;) {
        // eslint-disable-next-line no-await-in-loop
        const { done, value } = await reader.read();
        if (done) {
          return new Response(new Blob(chunks, { type: 'image/gif' }), {
            headers: { 'Content-Type': 'image/gif', 'Cache-Control': 'private, max-age=86400' },
          });
        }
        total += value.byteLength;
        if (total > ANIMATED_MAX) {
          reader.cancel();
          break;
        }
        chunks.push(value);
      }
    }
  } catch {
    // fall back to the still thumbnail
  }
  return res;
}

self.addEventListener('fetch', (event: FetchEvent) => {
  const { url, method } = event.request;

  if (method !== 'GET' || !mediaPath(url)) return;

  const { clientId } = event;
  if (!clientId) return;

  const session = sessions.get(clientId);
  if (session) {
    if (validMediaRequest(url, session.baseUrl)) {
      event.respondWith(fetchMedia(url, session.accessToken));
    }
    return;
  }

  event.respondWith(
    requestSessionWithTimeout(clientId).then((s) => {
      if (s && validMediaRequest(url, s.baseUrl)) {
        return fetchMedia(url, s.accessToken);
      }
      return fetch(event.request);
    })
  );
});

// Spear: Web Push (see src/app/plugins/spear/push.ts). Sygnal sends the notification fields as
// JSON; in encrypted rooms the message text isn't available, so we say who wrote where.
type PushData = {
  room_id?: string;
  room_name?: string;
  sender_display_name?: string;
  type?: string;
  membership?: string;
  content?: { msgtype?: string; body?: string; info?: { mimetype?: string } };
};

function describe(d: PushData): { title: string; body: string } {
  const who = d.sender_display_name || 'Someone';
  const where = d.room_name || who;
  const dm = !d.room_name || d.room_name === who;
  const c = d.content ?? {};
  let what = 'New message';
  if (d.type === 'm.room.member' && d.membership === 'invite') what = 'invited you';
  else if (d.type === 'm.room.message') {
    if (c.msgtype === 'm.image') what = c.info?.mimetype === 'image/gif' ? 'sent a GIF' : 'sent a picture';
    else if (c.msgtype === 'm.video') what = 'sent a video';
    else if (c.msgtype === 'm.file') what = 'sent a file';
    else if (c.msgtype === 'm.audio') what = 'sent a voice message';
    else if (typeof c.body === 'string') what = c.body;
  } else if (d.type === 'm.sticker') what = 'sent a sticker';
  return { title: where, body: dm ? what : `${who}: ${what}` };
}

self.addEventListener('push', (event: PushEvent) => {
  let data: PushData = {};
  try {
    data = (event.data?.json() as PushData) ?? {};
  } catch {
    // not JSON: show a generic notification
  }
  const { title, body } = describe(data);
  const tag = data.room_id ?? 'spear';
  event.waitUntil(
    (async () => {
      await self.registration.showNotification(title, {
        body,
        tag,
        icon: '/public/android/android-chrome-192x192.png',
        badge: '/public/android/android-chrome-96x96.png',
        data: { room_id: data.room_id },
      });
      // Someone is looking at Spear right now: the app shows its own popup, so clear this one.
      const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
      if (windows.some((w) => (w as WindowClient).focused && (w as WindowClient).visibilityState === 'visible')) {
        (await self.registration.getNotifications({ tag })).forEach((n) => n.close());
      }
    })()
  );
});

self.addEventListener('notificationclick', (event: NotificationEvent) => {
  event.notification.close();
  const roomId: string | undefined = event.notification.data?.room_id;
  event.waitUntil(
    (async () => {
      const windows = (await self.clients.matchAll({ type: 'window', includeUncontrolled: true })) as WindowClient[];
      const win = windows[0];
      if (win) {
        await win.focus();
        if (roomId) win.postMessage({ type: 'spear.openRoom', roomId });
        return;
      }
      await self.clients.openWindow(roomId ? `/?spear_room=${encodeURIComponent(roomId)}` : '/');
    })()
  );
});
