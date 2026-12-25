// Spear demo: turns the web app's HTTP requests into calls on the in-page server (server.ts),
// and fakes the Spear extras (/api/*: soundboard, games, bots, GIFs) the same way.
/* eslint-disable no-restricted-syntax */
import { DemoServer, HttpError } from './server';
import { ME, SERVER, uid } from './seed';

type Json = Record<string, any>;
type Ctx = { method: string; url: URL; body: any; raw: BodyInit | null | undefined; contentType: string };
type Handler = (ctx: Ctx, m: string[]) => Json | Promise<Json> | Response;

export const DEVICE = 'DEMOBROWSER';

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

const d = decodeURIComponent;

/** The default push rules, enough for the notification settings page and unread badges. */
const pushRules = () => ({
  global: {
    override: [
      { rule_id: '.m.rule.master', default: true, enabled: false, conditions: [], actions: [] },
      { rule_id: '.m.rule.suppress_notices', default: true, enabled: true, conditions: [{ kind: 'event_match', key: 'content.msgtype', pattern: 'm.notice' }], actions: [] },
      { rule_id: '.m.rule.member_event', default: true, enabled: true, conditions: [{ kind: 'event_match', key: 'type', pattern: 'm.room.member' }], actions: [] },
      { rule_id: '.m.rule.is_user_mention', default: true, enabled: true, conditions: [{ kind: 'event_property_contains', key: 'content.m\\.mentions.user_ids', value: ME }], actions: ['notify', { set_tweak: 'sound', value: 'default' }, { set_tweak: 'highlight' }] },
      { rule_id: '.m.rule.reaction', default: true, enabled: true, conditions: [{ kind: 'event_match', key: 'type', pattern: 'm.reaction' }], actions: [] },
    ],
    content: [],
    room: [],
    sender: [],
    underride: [
      { rule_id: '.m.rule.room_one_to_one', default: true, enabled: true, conditions: [{ kind: 'room_member_count', is: '2' }, { kind: 'event_match', key: 'type', pattern: 'm.room.message' }], actions: ['notify', { set_tweak: 'sound', value: 'default' }] },
      { rule_id: '.m.rule.message', default: true, enabled: true, conditions: [{ kind: 'event_match', key: 'type', pattern: 'm.room.message' }], actions: ['notify'] },
      { rule_id: '.m.rule.encrypted', default: true, enabled: true, conditions: [{ kind: 'event_match', key: 'type', pattern: 'm.room.encrypted' }], actions: ['notify'] },
    ],
  },
});

// ---- Spear extras ----

const SOUNDS = [
  { id: 'airhorn', name: 'Air horn', emoji: '📯', file: 'alarm.wav' },
  { id: 'tada', name: 'Ta-da', emoji: '🎉', file: 'tada.wav' },
  { id: 'ding', name: 'Ding', emoji: '🔔', file: 'ding.wav' },
  { id: 'boop', name: 'Boop', emoji: '👉', file: 'boop.wav' },
];

type GameState = { status: string; message: string | null };
const GAMES = [
  {
    id: 'minecraft', name: 'Minecraft', description: 'Survival world, started last spring.', picture: 'game-minecraft.jpg',
    about: 'A sandbox game about placing blocks and going on adventures.', link: 'https://www.minecraft.net',
    developer: 'Mojang Studios', publisher: 'Mojang Studios', released: '2011', genres: ['Sandbox', 'Survival'], port: 25565,
  },
  {
    id: 'terraria', name: 'Terraria', description: 'Hardmode world, three bosses left.', picture: 'game-terraria.jpg',
    about: 'Dig, fight, explore and build in a 2D world.', link: 'https://terraria.org',
    developer: 'Re-Logic', publisher: 'Re-Logic', released: '2011', genres: ['Action', 'Adventure', 'Sandbox'], port: 7777,
  },
  {
    id: 'valheim', name: 'Valheim', description: 'Our Viking world. The swamp is still unfinished.', picture: 'game-valheim.jpg',
    about: 'A survival and exploration game set in a world inspired by Norse mythology.', link: 'https://www.valheimgame.com',
    developer: 'Iron Gate AB', publisher: 'Coffee Stain Publishing', released: '2021', genres: ['Survival', 'Open world'], port: 2456,
  },
];

export class DemoApi {
  games = new Map<string, GameState>(GAMES.map((g) => [g.id, { status: g.id === 'valheim' ? 'running' : 'stopped', message: null }]));

  sounds = SOUNDS.map((s, i) => ({ ...s, mime: 'audio/wav', size: 40_000, uploader: [uid('dave'), uid('carol'), uid('bob'), uid('erin')][i], created: Date.now() - (i + 1) * 86_400_000 }));

  uploadedSounds = new Map<string, Blob>();

  trackers: Json[] = [];

  constructor(private s: DemoServer, private mediaUrl: (file: string) => string, private say: (text: string) => void) {
    // The bot's own space keeps tracker rooms off the sidebar, like on a real server.
    const t0 = Date.now() - 3 * 86_400_000;
    const bot = uid('spearbot');
    this.botSpace = s.createRoom(bot, { name: 'Bots', topic: '', space: true, ts: t0, join: true });
    s.sendState(this.botSpace, bot, 'io.spear.bots_space', '', {}, t0 + 10);
    this.addTracker(ME, 'web', 'Concert tickets', 'private', { url: 'https://tickets.example.com/tour', keyword: 'on sale', when: 'appears' }, t0 + 100, [
      [t0 + 60_000, "👋 I'm watching https://tickets.example.com/tour and will post here when \"on sale\" shows up."],
      [Date.now() - 5 * 3_600_000, '🔔 "on sale" just showed up on https://tickets.example.com/tour'],
    ]);
    this.addTracker(uid('dave'), 'steam', "Dave's Steam", 'shared', { steam_id: '76561190000000000', persona: 'dave' }, t0 + 200, [
      [Date.now() - 26 * 3_600_000, '🎮 Dave started playing Terraria'],
      [Date.now() - 24 * 3_600_000, '⏹️ Dave stopped playing Terraria (2 h 5 min)'],
      [Date.now() - 2 * 3_600_000, '🎮 Dave started playing Valheim'],
    ]);
  }

  botSpace: string;

  private addTracker(owner: string, kind: string, name: string, visibility: string, config: Json, ts: number, posts: [number, string][]) {
    const bot = uid('spearbot');
    const room = this.s.createRoom(bot, { name, topic: 'A bot posts here when something changes', ts, join: true, members: owner === ME ? [] : [owner] });
    this.s.sendState(room, bot, 'io.spear.tracker', '', { kind }, ts + 10);
    this.s.addChild(this.botSpace, room, ts + 20);
    let last = '';
    posts.forEach(([at, body]) => {
      last = this.s.sendMessage(room, bot, { msgtype: 'm.notice', body }, at);
    });
    if (last) this.s.setReceipt(room, ME, last, Date.now() - 60_000);
    const t = { id: `t${this.trackers.length + 1}`, kind, owner, name, visibility, room_id: room, paused: false, created: ts, config };
    this.trackers.push(t);
    return t;
  }

  gameList() {
    return GAMES.map((g) => {
      const st = this.games.get(g.id) as GameState;
      return {
        id: g.id, name: g.name, description: g.description, status: st.status,
        join: `${SERVER}:${g.port}`,
        copy: [{ label: 'Address', value: `${SERVER}:${g.port}` }, ...(g.id === 'valheim' ? [{ label: 'Password', value: 'swamp-season' }] : [])],
        message: st.message, picture: this.mediaUrl(g.picture), about: g.about, link: g.link,
        developer: g.developer, publisher: g.publisher, released: g.released, genres: g.genres,
      };
    });
  }

  gameAction(id: string, action: string) {
    const st = this.games.get(id);
    const game = GAMES.find((g) => g.id === id);
    if (!st || !game) throw new HttpError(404, 'M_NOT_FOUND', 'No such game');
    if (action === 'start') {
      st.status = 'starting';
      st.message = 'Starting the server (in the demo this takes a few seconds)';
      setTimeout(() => {
        st.status = 'running';
        st.message = null;
        this.s.sendMessage(this.s.rooms.games, uid('spearbot'), { msgtype: 'm.notice', body: `🟢 ${game.name} server is online. Join: ${SERVER}:${game.port}` });
      }, 4000);
    } else {
      st.status = 'stopping';
      setTimeout(() => {
        st.status = 'stopped';
        st.message = null;
        this.s.sendMessage(this.s.rooms.games, uid('spearbot'), { msgtype: 'm.notice', body: `⚪ ${game.name} server stopped.` });
      }, 2500);
    }
    return { ok: true };
  }

  bots() {
    return {
      ready: true,
      bot_user: uid('spearbot'),
      catalog: [
        { kind: 'steam', name: 'Steam', description: 'Posts when someone starts or stops a Steam game, and a Join link when they open a lobby (in games that use Steam lobbies).', available: true },
        { kind: 'web', name: 'Web page watcher', description: 'Checks a web page every 15 minutes and posts when a word or phrase shows up or goes away, like "in stock" or "sold out".', available: true },
        { kind: 'changes', name: 'Page changes', description: 'Checks a web page (or one part of it) and posts what changed: new lines, removed lines, a price that moved.', available: true },
      ],
      mine: this.trackers.filter((t) => t.owner === ME),
      shared: this.trackers.filter((t) => t.owner !== ME),
      max_per_user: 5,
    };
  }

  async handle(ctx: Ctx): Promise<Response> {
    const p = ctx.url.pathname.replace(/^.*?\/api\//, '/');
    const { method } = ctx;
    if (p === '/sounds' && method === 'GET') {
      return json(200, { sounds: this.sounds.map(({ file, ...rest }) => rest), me: ME, admin: false, max_bytes: 1_048_576 });
    }
    if (p === '/sounds' && method === 'POST') {
      const id = `s${Date.now().toString(36)}`;
      const name = ctx.url.searchParams.get('name') ?? 'New sound';
      const emoji = ctx.url.searchParams.get('emoji') ?? '🔊';
      const blob = ctx.raw instanceof Blob ? ctx.raw : new Blob([ctx.raw as BlobPart]);
      this.uploadedSounds.set(id, blob);
      const sound = { id, name, emoji, mime: blob.type || 'audio/mpeg', size: blob.size, uploader: ME, created: Date.now(), file: '' };
      this.sounds.push(sound);
      const { file, ...rest } = sound;
      return json(200, rest);
    }
    let m = p.match(/^\/sounds\/([^/]+)$/);
    if (m) {
      const id = d(m[1]);
      if (method === 'DELETE') {
        this.sounds = this.sounds.filter((s) => s.id !== id);
        return json(200, { ok: true });
      }
      const up = this.uploadedSounds.get(id);
      if (up) return new Response(up, { headers: { 'Content-Type': up.type } });
      const s = this.sounds.find((x) => x.id === id);
      if (!s) return json(404, { error: 'No such sound' });
      return window.fetch(this.mediaUrl(s.file));
    }
    if (p === '/games' && method === 'GET') return json(200, this.gameList());
    m = p.match(/^\/games\/([^/]+)\/(start|stop)$/);
    if (m) return json(200, this.gameAction(m[1], m[2]));
    if (p === '/games/requests') {
      this.say('Thanks! In a real server, the admins would see your request.');
      return json(200, { ok: true });
    }
    if (p.startsWith('/gifs/search')) {
      // No GIF service in the demo: the demo's own GIFs (demo/make-gifs.py). Empty search = all of them.
      const GIFS: [string, string][] = [
        ['gg', 'gg good game win'], ['lol', 'lol funny laugh haha'], ['hype', 'hype party celebrate yay'],
        ['nice', 'nice good great cool'], ['brb', 'brb wait loading back'], ['omg', 'omg wow what shock'],
      ];
      const q = (ctx.url.searchParams.get('q') ?? '').trim().toLowerCase();
      const results = GIFS.filter(([, words]) => !q || q.split(/\s+/).some((w) => words.includes(w))).map(([id]) => {
        const r = { url: this.mediaUrl(`gif-${id}.gif`), width: 320, height: 200, size: 50_000, mime: 'image/gif' };
        return { id, title: id.toUpperCase(), preview: r, full: r };
      });
      return json(200, { results, has_next: false, page: 1 });
    }
    if (p.startsWith('/links/check')) return json(200, { listed: false });
    if (p === '/bots' && method === 'GET') return json(200, this.bots());
    if (p === '/bots/trackers' && method === 'POST') {
      const req = ctx.body ?? {};
      const room = this.s.createRoom(uid('spearbot'), { name: req.name || 'Tracker', topic: 'A bot posts here when something changes', ts: Date.now(), join: true });
      this.s.sendState(room, uid('spearbot'), 'io.spear.tracker', '', { kind: req.kind });
      this.s.addChild(this.botSpace, room);
      const t = { id: `t${Date.now().toString(36)}`, kind: req.kind, owner: ME, name: req.name, visibility: req.visibility ?? 'private', room_id: room, paused: false, created: Date.now(), config: req.config ?? {} };
      this.trackers.push(t);
      setTimeout(() => this.s.sendMessage(room, uid('spearbot'), { msgtype: 'm.notice', body: `👋 I'm watching this now. In the demo nothing real is checked, but on a real server I'd post here when ${req.kind === 'steam' ? 'your friend starts a game' : 'the page changes'}.` }), 1500);
      return json(200, t);
    }
    m = p.match(/^\/bots\/trackers\/([^/]+)(\/join)?$/);
    if (m) {
      const t = this.trackers.find((x) => x.id === d(m![1]));
      if (!t) return json(404, { error: 'No such tracker' });
      if (m[2]) return json(200, { room_id: this.s.join(t.room_id) });
      if (method === 'DELETE') {
        this.trackers = this.trackers.filter((x) => x !== t);
        this.s.leave(t.room_id);
        return json(200, { ok: true });
      }
      Object.assign(t, ctx.body ?? {});
      return json(200, t);
    }
    if (p === '/watch/bot') return json(200, { user_id: uid('spearbot') });
    if (p === '/watch/uploads') return json(200, { ok: true });
    if (p === '/health') return json(200, { ok: true });
    return json(404, { error: 'Not in the demo' });
  }
}

// ---- Matrix client-server API ----

export function matrixRoutes(s: DemoServer, uploads: Map<string, Blob>, mediaUrl: (mxc: string) => string): [string, RegExp, Handler][] {
  const R = (method: string, path: string, h: Handler): [string, RegExp, Handler] => [
    method,
    new RegExp(`^/_matrix/(?:client|media)/(?:v1|v3|r0|unstable(?:/[^/]+)?)${path}$`),
    h,
  ];
  const memberEvents = (roomId: string) => [...s.room(roomId).state.values()].filter((e) => e.type === 'm.room.member');
  return [
    R('POST', '/login', () => ({ user_id: ME, access_token: 'demo', device_id: DEVICE, home_server: SERVER })),
    R('GET', '/login', () => ({ flows: [{ type: 'm.login.password' }] })),
    R('POST', '/logout(?:/all)?', () => ({})),
    R('GET', '/account/whoami', () => ({ user_id: ME, device_id: DEVICE })),
    R('GET', '/capabilities', () => ({
      capabilities: {
        'm.change_password': { enabled: false },
        'm.room_versions': { default: '10', available: { 10: 'stable', 11: 'stable' } },
        'm.set_displayname': { enabled: true },
        'm.set_avatar_url': { enabled: true },
        'm.3pid_changes': { enabled: false },
      },
    })),
    R('POST', '/user/[^/]+/filter', () => ({ filter_id: '1' })),
    R('GET', '/user/[^/]+/filter/[^/]+', () => ({})),
    R('GET', '/pushrules/?', () => pushRules()),
    R('GET', '/pushrules/global/?', () => pushRules().global),
    R('PUT', '/pushrules/.*', () => ({})),
    R('DELETE', '/pushrules/.*', () => ({})),
    R('GET', '/sync', ({ url }) => {
      let limit = 30;
      try {
        const f = JSON.parse(url.searchParams.get('filter') ?? '{}');
        limit = f?.room?.timeline?.limit ?? limit;
      } catch {
        // a filter id, not JSON
      }
      return s.sync(url.searchParams.get('since'), Number(url.searchParams.get('timeout') ?? 0), limit);
    }),
    R('GET', '/user/([^/]+)/account_data/([^/]+)', (_c, m) => {
      const c = s.globalAccount.get(d(m[2]));
      if (!c) throw new HttpError(404, 'M_NOT_FOUND', 'Account data not found');
      return c;
    }),
    R('PUT', '/user/([^/]+)/account_data/([^/]+)', ({ body }, m) => {
      s.setAccountData(d(m[2]), body ?? {});
      return {};
    }),
    R('GET', '/user/([^/]+)/rooms/([^/]+)/account_data/([^/]+)', (_c, m) => {
      const c = s.room(d(m[2])).accountData.get(d(m[3]));
      if (!c) throw new HttpError(404, 'M_NOT_FOUND', 'Account data not found');
      return c;
    }),
    R('PUT', '/user/([^/]+)/rooms/([^/]+)/account_data/([^/]+)', ({ body }, m) => {
      s.setAccountData(d(m[3]), body ?? {}, d(m[2]));
      return {};
    }),
    R('PUT', '/user/([^/]+)/rooms/([^/]+)/tags/([^/]+)', ({ body }, m) => {
      const room = d(m[2]);
      const tags = { ...(s.room(room).accountData.get('m.tag')?.tags ?? {}), [d(m[3])]: body ?? {} };
      s.setAccountData('m.tag', { tags }, room);
      return {};
    }),
    R('DELETE', '/user/([^/]+)/rooms/([^/]+)/tags/([^/]+)', (_c, m) => {
      const room = d(m[2]);
      const tags = { ...(s.room(room).accountData.get('m.tag')?.tags ?? {}) };
      delete tags[d(m[3])];
      s.setAccountData('m.tag', { tags }, room);
      return {};
    }),
    R('GET', '/user/([^/]+)/rooms/([^/]+)/tags', (_c, m) => ({ tags: s.room(d(m[2])).accountData.get('m.tag')?.tags ?? {} })),
    R('GET', '/profile/([^/]+)', (_c, m) => s.profile(d(m[1]))),
    R('GET', '/profile/([^/]+)/(displayname|avatar_url)', (_c, m) => {
      const p = s.profile(d(m[1]));
      return { [m[2]]: p[m[2]] };
    }),
    R('GET', '/profile/([^/]+)/([^/]+)', () => {
      throw new HttpError(404, 'M_NOT_FOUND', 'Profile field not found');
    }),
    R('PUT', '/profile/([^/]+)/(displayname|avatar_url)', ({ body }, m) => {
      s.setProfile(d(m[1]), m[2] as any, body?.[m[2]] ?? '');
      return {};
    }),
    R('PUT', '/profile/([^/]+)/([^/]+)', () => ({})),
    R('GET', '/voip/turnServer', () => ({ uris: [], ttl: 86400 })),
    R('POST', '/keys/upload', () => ({ one_time_key_counts: { signed_curve25519: 50 } })),
    R('POST', '/keys/query', ({ body }) => {
      const device_keys: Json = {};
      Object.keys(body?.device_keys ?? {}).forEach((u) => {
        device_keys[u] = {};
      });
      return { device_keys, failures: {}, master_keys: {}, self_signing_keys: {}, user_signing_keys: {} };
    }),
    R('POST', '/keys/claim', () => ({ one_time_keys: {}, failures: {} })),
    R('GET', '/keys/changes', () => ({ changed: [], left: [] })),
    R('POST', '/keys/device_signing/upload', () => ({})),
    R('POST', '/keys/signatures/upload', () => ({ failures: {} })),
    R('GET', '/room_keys/version', () => {
      throw new HttpError(404, 'M_NOT_FOUND', 'No current backup version');
    }),
    R('PUT', '/sendToDevice/[^/]+/[^/]+', () => ({})),
    R('GET', '/devices', () => ({ devices: [{ device_id: DEVICE, display_name: 'Spear demo (this browser)', last_seen_ts: Date.now(), last_seen_ip: '' }] })),
    R('GET', '/devices/([^/]+)', (_c, m) => ({ device_id: d(m[1]), display_name: 'Spear demo (this browser)', last_seen_ts: Date.now() })),
    R('PUT', '/devices/([^/]+)', () => ({})),
    R('GET', '/presence/([^/]+)/status', () => ({ presence: 'online', currently_active: true })),
    R('PUT', '/presence/([^/]+)/status', () => ({})),
    R('GET', '/thirdparty/protocols', () => ({})),
    R('GET', '/config', () => ({ 'm.upload.size': 50 * 1024 * 1024 })),
    R('GET', '/media/config', () => ({ 'm.upload.size': 50 * 1024 * 1024 })),
    R('GET', '/preview_url', () => ({})),
    R('GET', '/media/preview_url', () => ({})),
    R('POST', '/upload', ({ raw, url, contentType }) => {
      const id = `upload-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
      const blob = raw instanceof Blob ? raw : new Blob([raw as BlobPart], { type: contentType });
      uploads.set(id, blob);
      url.searchParams.get('filename');
      return { content_uri: `mxc://${SERVER}/${id}` };
    }),
    R('GET', '/(?:media/)?(?:download|thumbnail)/([^/]+)/([^/]+)(?:/.*)?', (_c, m) => {
      const up = uploads.get(d(m[2]));
      if (up) return new Response(up, { headers: { 'Content-Type': up.type || 'application/octet-stream' } });
      return window.fetch(mediaUrl(`mxc://${d(m[1])}/${d(m[2])}`));
    }),
    R('GET', '/joined_rooms', () => ({ joined_rooms: s.joinedRooms().map((r) => r.id) })),
    R('GET', '/rooms/([^/]+)/messages', ({ url }, m) =>
      s.messages(d(m[1]), url.searchParams.get('from'), url.searchParams.get('dir') ?? 'b', Number(url.searchParams.get('limit') ?? 20))),
    R('GET', '/rooms/([^/]+)/members', ({ url }, m) => {
      const want = url.searchParams.get('membership');
      return { chunk: memberEvents(d(m[1])).filter((e) => !want || e.content.membership === want) };
    }),
    R('GET', '/rooms/([^/]+)/joined_members', (_c, m) => {
      const joined: Json = {};
      memberEvents(d(m[1])).filter((e) => e.content.membership === 'join').forEach((e) => {
        joined[e.state_key as string] = { display_name: e.content.displayname, avatar_url: e.content.avatar_url };
      });
      return { joined };
    }),
    R('GET', '/rooms/([^/]+)/state', (_c, m) => [...s.room(d(m[1])).state.values()] as any),
    R('GET', '/rooms/([^/]+)/state/([^/]+)(?:/(.*))?', (_c, m) => {
      const ev = s.room(d(m[1])).state.get(`${d(m[2])}\u0000${d(m[3] ?? '')}`);
      if (!ev) throw new HttpError(404, 'M_NOT_FOUND', 'Event not found');
      return ev.content;
    }),
    R('PUT', '/rooms/([^/]+)/state/([^/]+)(?:/(.*))?', ({ body }, m) => {
      const eventId = s.sendState(d(m[1]), ME, d(m[2]), d(m[3] ?? ''), body ?? {});
      if (d(m[2]) === 'org.matrix.msc3401.call.member') s.onUserCall?.(s.room(d(m[1])).id, !!body?.application);
      return { event_id: eventId };
    }),
    R('PUT', '/rooms/([^/]+)/send/([^/]+)/([^/]+)', ({ body }, m) => {
      const key = `${m[1]}/${m[3]}`;
      const known = s.txns.get(key);
      if (known) return { event_id: known };
      const room = d(m[1]);
      const eventId = s.sendEvent(room, ME, d(m[2]), body ?? {});
      s.txns.set(key, eventId);
      if (d(m[2]) === 'm.room.message') {
        const r = s.room(room);
        s.setReceipt(room, ME, eventId);
        s.onUserMessage?.(room, r.timeline[r.timeline.length - 1].ev);
      }
      return { event_id: eventId };
    }),
    R('PUT', '/rooms/([^/]+)/redact/([^/]+)(?:/([^/]+))?', ({ body }, m) => ({
      event_id: s.sendEvent(d(m[1]), ME, 'm.room.redaction', { ...(body ?? {}), redacts: d(m[2]) }),
    })),
    R('GET', '/rooms/([^/]+)/event/([^/]+)', (_c, m) => s.findEvent(d(m[1]), d(m[2])).ev),
    R('GET', '/rooms/([^/]+)/context/([^/]+)', ({ url }, m) => s.context(d(m[1]), d(m[2]), Number(url.searchParams.get('limit') ?? 10))),
    R('GET', '/rooms/([^/]+)/relations/([^/]+)(?:/([^/]+))?(?:/([^/]+))?', (_c, m) =>
      s.relations(d(m[1]), d(m[2]), m[3] && d(m[3]), m[4] && d(m[4]))),
    R('GET', '/rooms/([^/]+)/threads', () => ({ chunk: [] })),
    R('GET', '/rooms/([^/]+)/hierarchy', (_c, m) => s.hierarchy(d(m[1]))),
    R('GET', '/rooms/([^/]+)/summary', (_c, m) => s.publicChunk(s.room(d(m[1])))),
    R('GET', '/im.nheko.summary/summary/([^/]+)', (_c, m) => s.publicChunk(s.room(d(m[1])))),
    R('GET', '/im.nheko.summary/rooms/([^/]+)/summary', (_c, m) => s.publicChunk(s.room(d(m[1])))),
    R('POST', '/rooms/([^/]+)/receipt/([^/]+)/([^/]+)', (_c, m) => {
      s.setReceipt(d(m[1]), ME, d(m[3]));
      return {};
    }),
    R('POST', '/rooms/([^/]+)/read_markers', ({ body }, m) => {
      const ev = body?.['m.read'] ?? body?.['m.fully_read'];
      if (ev) s.setReceipt(d(m[1]), ME, ev);
      if (body?.['m.fully_read']) s.setAccountData('m.fully_read', { event_id: body['m.fully_read'] }, d(m[1]));
      return {};
    }),
    R('PUT', '/rooms/([^/]+)/typing/([^/]+)', () => ({})),
    R('POST', '/(?:rooms/([^/]+)/join|join/([^/]+))', (_c, m) => ({ room_id: s.join(d(m[1] ?? m[2])) })),
    R('POST', '/rooms/([^/]+)/leave', (_c, m) => {
      s.leave(d(m[1]));
      return {};
    }),
    R('POST', '/rooms/([^/]+)/forget', () => ({})),
    R('POST', '/rooms/([^/]+)/invite', ({ body }, m) => {
      const room = d(m[1]);
      const user = body?.user_id;
      if (user && s.users.has(user)) {
        s.setMember(room, user, 'invite', Date.now());
        // Friends accept quickly in the demo.
        setTimeout(() => s.setMember(room, user, 'join'), 2500);
      }
      return {};
    }),
    R('POST', '/rooms/([^/]+)/(kick|ban)', ({ body }, m) => {
      if (body?.user_id) s.setMember(d(m[1]), body.user_id, m[2] === 'ban' ? 'ban' : 'leave', Date.now(), { reason: body.reason });
      return {};
    }),
    R('POST', '/rooms/([^/]+)/unban', ({ body }, m) => {
      if (body?.user_id) s.setMember(d(m[1]), body.user_id, 'leave');
      return {};
    }),
    R('POST', '/createRoom', ({ body }) => {
      const b = body ?? {};
      const initial: Json[] = b.initial_state ?? [];
      const encrypted = initial.some((e) => e.type === 'm.room.encryption');
      const invite: string[] = (b.invite ?? []).filter((u: string) => s.users.has(u));
      const roomType = b.creation_content?.type;
      const id = s.createRoom(ME, {
        name: b.name ?? '',
        topic: b.topic ?? '',
        ts: Date.now(),
        space: roomType === 'm.space',
        call: roomType === 'org.matrix.msc3417.call',
        public: b.visibility === 'public' || b.preset === 'public_chat',
        encrypted,
        direct: b.is_direct ? invite[0] : undefined,
      });
      initial
        .filter((e) => e.type !== 'm.room.encryption')
        .forEach((e) => s.sendState(id, ME, e.type, e.state_key ?? '', e.content ?? {}));
      invite.filter((u) => !b.is_direct || u !== invite[0]).forEach((u) => s.setMember(id, u, 'invite'));
      if (b.is_direct && invite[0]) setTimeout(() => s.setMember(id, invite[0], 'join'), 1500);
      return { room_id: id };
    }),
    R('GET', '/publicRooms', ({ url }) => s.publicRooms(url.searchParams.get('filter') ?? '')),
    R('POST', '/publicRooms', ({ body }) => s.publicRooms(body?.filter?.generic_search_term)),
    R('GET', '/directory/room/([^/]+)', (_c, m) => {
      const id = s.aliases.get(d(m[1]));
      if (!id) throw new HttpError(404, 'M_NOT_FOUND', 'Room alias not found');
      return { room_id: id, servers: [SERVER] };
    }),
    R('GET', '/directory/list/room/([^/]+)', (_c, m) => ({ visibility: s.room(d(m[1])).publicDir ? 'public' : 'private' })),
    R('PUT', '/directory/list/room/([^/]+)', ({ body }, m) => {
      s.room(d(m[1])).publicDir = body?.visibility === 'public';
      return {};
    }),
    R('PUT', '/directory/room/([^/]+)', ({ body }, m) => {
      s.aliases.set(d(m[1]), body?.room_id);
      return {};
    }),
    R('GET', '/rooms/([^/]+)/aliases', (_c, m) => ({ aliases: [...s.aliases].filter(([, v]) => v === s.room(d(m[1])).id).map(([k]) => k) })),
    R('POST', '/user_directory/search', ({ body }) => s.userSearch(body?.search_term ?? '')),
    R('POST', '/search', ({ body }) => s.search(body?.search_categories?.room_events?.search_term ?? '')),
    R('GET', '/notifications', () => ({ notifications: [] })),
    R('GET', '/pushers', () => ({ pushers: [] })),
    R('POST', '/pushers/set', () => ({})),
    R('GET', '/account/3pid', () => ({ threepids: [] })),
    R('GET', '/user/([^/]+)/openid/request_token', () => ({ access_token: 'demo', token_type: 'Bearer', matrix_server_name: SERVER, expires_in: 3600 })),
    R('POST', '/user/([^/]+)/openid/request_token', () => ({ access_token: 'demo', token_type: 'Bearer', matrix_server_name: SERVER, expires_in: 3600 })),
    R('GET', '/org.matrix.msc3575/sync', () => {
      throw new HttpError(404, 'M_UNRECOGNIZED', 'Not supported');
    }),
  ];
}

export const VERSIONS = {
  versions: ['r0.6.1', 'v1.1', 'v1.2', 'v1.3', 'v1.4', 'v1.5', 'v1.6', 'v1.7', 'v1.8', 'v1.9', 'v1.10', 'v1.11', 'v1.12'],
  unstable_features: { 'org.matrix.msc3916.stable': true, 'org.matrix.msc3827.stable': true, 'org.matrix.e2e_cross_signing': true },
};

export { json };
