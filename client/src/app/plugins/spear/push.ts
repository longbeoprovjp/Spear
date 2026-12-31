import { request } from './matrix';
// Spear: Web Push, so phones and browsers get notified while Spear is closed. The browser
// subscribes with our server's public key (/spear-push.json), and a Matrix "http" pusher tells
// continuwuity to send notifications to our Sygnal push gateway, which forwards them through the
// browser's push service (Apple, Google, Mozilla, Microsoft). The service worker (src/sw.ts) shows
// them. Push payloads are encrypted for the browser, so push services can't read them.
import type { ClientContext as MatrixClient } from '../../../client/context';

type PushConfig = { public_key: string; app_id: string; gateway: string };

export const pushSupported = (): boolean =>
  'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;

/** iPhone/iPad only allow push for the home-screen app, not Safari tabs. */
export const needsHomeScreen = (): boolean => {
  const ios = /iPhone|iPad|iPod/.test(navigator.userAgent);
  const standalone =
    window.matchMedia?.('(display-mode: standalone)').matches ||
    (navigator as unknown as { standalone?: boolean }).standalone === true;
  return ios && !standalone;
};

async function config(): Promise<PushConfig | undefined> {
  const res = await fetch('/spear-push.json', { cache: 'no-store' }).catch(() => undefined);
  if (!res?.ok) return undefined;
  const c = (await res.json()) as PushConfig;
  return c.public_key ? c : undefined;
}

const b64url = (buf: ArrayBuffer | null): string =>
  buf ? btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '') : '';

const keyBytes = (b64: string): Uint8Array<ArrayBuffer> => {
  const s = atob(b64.replace(/-/g, '+').replace(/_/g, '/').padEnd(Math.ceil(b64.length / 4) * 4, '='));
  return Uint8Array.from(s, (c) => c.charCodeAt(0));
};

async function subscription(): Promise<PushSubscription | null> {
  const reg = await navigator.serviceWorker.ready;
  return reg.pushManager.getSubscription();
}

/** Is push on for this device (subscribed here and registered with our server)? */
export async function pushEnabled(mx: MatrixClient): Promise<boolean> {
  if (!pushSupported()) return false;
  const sub = await subscription();
  if (!sub) return false;
  const cfg = await config();
  if (!cfg) return false;
  const pushkey = b64url(sub.getKey('p256dh'));
  const { pushers } = await request<{pushers: { pushkey: string; app_id: string }[]}>(mx, 'GET', '/pushers');
  return (pushers ?? []).some((p: { pushkey: string; app_id: string }) => p.pushkey === pushkey && p.app_id === cfg.app_id);
}

export async function isPushAvailable(): Promise<boolean> {
  return pushSupported() && !!(await config());
}

export async function enablePush(mx: MatrixClient): Promise<void> {
  if (!pushSupported()) throw new Error("This browser doesn't support push notifications.");
  if (needsHomeScreen()) {
    throw new Error('On iPhone, add Spear to your Home Screen (Share → Add to Home Screen) and turn this on from there.');
  }
  const cfg = await config();
  if (!cfg) throw new Error("Push notifications aren't set up on this server yet.");
  const permission = await Notification.requestPermission();
  if (permission !== 'granted') {
    throw new Error('Notifications are blocked for Spear. Allow them in your browser or phone settings, then try again.');
  }
  const reg = await navigator.serviceWorker.ready;
  let sub = await reg.pushManager.getSubscription();
  // A subscription made with a different server key can't be reused.
  const want = b64url(keyBytes(cfg.public_key).buffer as ArrayBuffer);
  if (sub && b64url(sub.options.applicationServerKey) !== want) {
    await sub.unsubscribe();
    sub = null;
  }
  sub =
    sub ??
    (await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: keyBytes(cfg.public_key) }));
  const json = sub.toJSON();
  await request(mx, 'POST', '/pushers/set', {
    kind: 'http',
    app_id: cfg.app_id,
    pushkey: b64url(sub.getKey('p256dh')),
    app_display_name: 'Spear',
    device_display_name: deviceName(),
    lang: navigator.language || 'en',
    // Several accounts in one browser share a subscription; don't remove each other's pushers.
    append: true,
    data: {
      url: cfg.gateway,
      endpoint: json.endpoint,
      auth: json.keys?.auth,
      // Skip "unread count changed" pushes: browsers would show a generic notice for them.
      events_only: true,
    },
  } as never);
}

export async function disablePush(mx: MatrixClient): Promise<void> {
  const sub = pushSupported() ? await subscription() : null;
  if (sub) {
    const cfg = await config();
    if (!cfg) throw new Error("Couldn't load the push settings. Try again in a moment.");
    const pushkey = b64url(sub.getKey('p256dh'));
    await request(mx, 'POST', '/pushers/set', { pushkey, app_id: cfg.app_id, kind: null } as never);
    // We can only see this account's pushers. Another account may still need the subscription.
  }
}

function deviceName(): string {
  const ua = navigator.userAgent;
  if (/iPhone/.test(ua)) return 'iPhone';
  if (/iPad/.test(ua)) return 'iPad';
  if (/Android/.test(ua)) return 'Android';
  if (/Windows/.test(ua)) return 'Windows';
  if (/Mac/.test(ua)) return 'Mac';
  if (/Linux/.test(ua)) return 'Linux';
  return 'Browser';
}
