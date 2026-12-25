// Spear demo: runs before the app. Signs the visitor in as a guest on the in-page demo server, and
// routes every request the app makes to it: nothing is sent anywhere, and a reload starts over.
import { MatrixClient } from 'matrix-js-sdk';
import { DemoServer, HttpError, MEvent } from './server';
import { DemoApi, DEVICE, VERSIONS, json, matrixRoutes } from './routes';
import { ME, SERVER, seed, uid } from './seed';
import { startReplies } from './replies';

export const DEMO_BASE = `https://${SERVER}`;
const MEDIA_BASE = `${import.meta.env.BASE_URL}demo-media/`;

const server = new DemoServer();
seed(server);
const uploads = new Map<string, Blob>();
const blobUrls = new Map<string, string>();

/** Where an mxc:// picture really lives: a file next to the app, or something the visitor uploaded. */
function mediaUrl(mxc: string): string {
  const id = mxc.slice(mxc.lastIndexOf('/') + 1);
  const up = uploads.get(id);
  if (up) {
    let u = blobUrls.get(id);
    if (!u) {
      u = URL.createObjectURL(up);
      blobUrls.set(id, u);
    }
    return u;
  }
  return MEDIA_BASE + id;
}

// ---- toast for things the demo can't do ----
let toastEl: HTMLDivElement | undefined;
let toastTimer: number | undefined;
export function say(text: string) {
  if (!toastEl) {
    toastEl = document.createElement('div');
    toastEl.className = 'spear-demo-toast';
    toastEl.setAttribute('role', 'status');
    document.body.appendChild(toastEl);
  }
  toastEl.textContent = text;
  toastEl.classList.add('show');
  window.clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => toastEl?.classList.remove('show'), 4000);
}

const api = new DemoApi(server, (file) => MEDIA_BASE + file, say);
const routes = matrixRoutes(server, uploads, mediaUrl);
const realFetch = window.fetch.bind(window);

async function readBody(init: RequestInit | undefined, req: Request | undefined) {
  const raw = init?.body ?? (req && req.method !== 'GET' && req.method !== 'HEAD' ? await req.clone().blob() : undefined);
  const headers = new Headers(init?.headers ?? req?.headers);
  const contentType = headers.get('Content-Type') ?? '';
  let body: any;
  if (typeof raw === 'string') {
    try {
      body = JSON.parse(raw);
    } catch {
      body = raw;
    }
  } else if (raw instanceof Blob && contentType.includes('json')) {
    try {
      body = JSON.parse(await raw.text());
    } catch {
      body = undefined;
    }
  }
  return { raw, body, contentType };
}

async function handleMatrix(method: string, url: URL, init?: RequestInit, req?: Request): Promise<Response> {
  const path = url.pathname;
  if (path === '/.well-known/matrix/client') {
    return json(200, {
      'm.homeserver': { base_url: DEMO_BASE },
      'org.matrix.msc4143.rtc_foci': [{ type: 'livekit', livekit_service_url: `${DEMO_BASE}/livekit/jwt` }],
    });
  }
  if (path === '/_matrix/client/versions') return json(200, VERSIONS);
  const { raw, body, contentType } = await readBody(init, req);
  for (const [m, re, h] of routes) {
    if (m !== method) continue;
    const match = path.match(re);
    if (!match) continue;
    try {
      const out = await h({ method, url, body, raw, contentType }, match);
      return out instanceof Response ? out : json(200, out);
    } catch (e) {
      if (e instanceof HttpError) return json(e.status, { errcode: e.errcode, error: e.message });
      // eslint-disable-next-line no-console
      console.error('[spear demo]', method, path, e);
      return json(500, { errcode: 'M_UNKNOWN', error: String(e) });
    }
  }
  // eslint-disable-next-line no-console
  console.warn('[spear demo] not handled:', method, path);
  return json(404, { errcode: 'M_UNRECOGNIZED', error: 'Not part of the demo' });
}

window.fetch = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
  const req = input instanceof Request ? input : undefined;
  const url = new URL(req ? req.url : String(input), window.location.href);
  const method = (init?.method ?? req?.method ?? 'GET').toUpperCase();
  if (url.origin === DEMO_BASE) return handleMatrix(method, url, init, req);
  // Web Push isn't offered in the demo.
  if (url.origin === window.location.origin && url.pathname === '/spear-push.json') return json(404, {});
  if (url.origin === window.location.origin && url.pathname.startsWith('/api/')) {
    const { raw, body, contentType } = await readBody(init, req);
    return api.handle({ method, url, body, raw, contentType });
  }
  return realFetch(input, init);
};

// The SDK uploads with XMLHttpRequest (for the progress bar) and builds media links itself:
// keep both inside the demo.
const proto = MatrixClient.prototype as any;
proto.uploadContent = async function uploadContent(file: Blob) {
  const id = `upload-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
  uploads.set(id, file);
  return { content_uri: `mxc://${SERVER}/${id}` };
};
proto.mxcUrlToHttp = function mxcUrlToHttp(mxc: string) {
  if (typeof mxc !== 'string' || !mxc.startsWith('mxc://')) return null;
  return mediaUrl(mxc);
};

// Signed in from the start, with a fresh session each visit.
localStorage.setItem('cinny_access_token', 'demo');
localStorage.setItem('cinny_device_id', DEVICE);
localStorage.setItem('cinny_user_id', ME);
localStorage.setItem('cinny_hs_base_url', DEMO_BASE);

// Dark like the screenshots, unless the visitor picked a theme in this browser before.
if (localStorage.getItem('settings') === null) {
  localStorage.setItem('settings', JSON.stringify({ useSystemTheme: false, themeId: 'dark-theme' }));
}

// Start in the busiest room, not an empty Home page.
if (!window.location.hash || window.location.hash === '#/' || window.location.hash === '#') {
  window.history.replaceState(null, '', `${window.location.pathname}#/${encodeURIComponent(`#weekend-crew:${SERVER}`)}/${encodeURIComponent(`#general:${SERVER}`)}/`);
}

startReplies(server, say);

// ---- the demo bar ----
function addBar() {
  const bar = document.createElement('div');
  bar.className = 'spear-demo-bar';
  bar.innerHTML = `<span><b>Spear demo</b><span class="long">: made-up friends, and nothing you do leaves this browser. Reload to start over.</span></span>
    <a href="../" target="_top">About Spear</a>
    <a href="https://github.com/longbeoprovjp/Spear" target="_blank" rel="noopener">Host your own</a>
    <button type="button" aria-label="Hide this bar">✕</button>`;
  bar.querySelector('button')?.addEventListener('click', () => {
    bar.remove();
    document.documentElement.classList.remove('spear-demo');
  });
  document.documentElement.classList.add('spear-demo');
  document.body.appendChild(bar);
  const style = document.createElement('style');
  style.textContent = `
    html.spear-demo #root { position: fixed; top: 34px; left: 0; right: 0; bottom: 0; height: auto; }
    .spear-demo-bar { position: fixed; left: 0; right: 0; top: 0; height: 34px; z-index: 9999;
      display: flex; gap: 16px; align-items: center; justify-content: center; padding: 0 44px 0 12px;
      background: #2b2847; color: #ececef; font: 13px/1.2 Inter, system-ui, sans-serif; border-bottom: 1px solid #3d3966; }
    .spear-demo-bar span { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .spear-demo-bar a { color: #cfc9ff; white-space: nowrap; }
    .spear-demo-bar button { position: absolute; right: 8px; background: none; border: 0; color: #b9b5d6; cursor: pointer; font-size: 14px; padding: 4px 8px; }
    @media (max-width: 700px) { .spear-demo-bar span .long { display: none; } .spear-demo-bar a:first-of-type { display: none; } }
    .spear-demo-toast { position: fixed; left: 50%; top: 46px; transform: translateX(-50%); z-index: 10000;
      background: #2a2a30; color: #ececef; border: 1px solid #3a3a42; padding: 10px 16px; border-radius: 10px;
      font: 14px/1.4 Inter, system-ui, sans-serif; opacity: 0; transition: opacity .2s; pointer-events: none; max-width: 90vw;
      box-shadow: 0 8px 30px rgba(0,0,0,.4); }
    .spear-demo-toast.show { opacity: 1; }`;
  document.head.appendChild(style);
}
if (document.body) addBar();
else window.addEventListener('DOMContentLoaded', addBar);

export { server, uid };
export type { MEvent };
