// Spear demo: a tiny Matrix homeserver that lives in the page. It answers the client-server API
// calls the web app makes, from memory: nothing leaves the browser, and a reload starts over.
// It covers what the app needs to look and feel real, not the whole spec.
/* eslint-disable no-restricted-syntax, no-continue, no-param-reassign */
import { ME, SERVER, PEOPLE, uid } from './seed';

type Json = Record<string, any>;

export type MEvent = {
  type: string;
  sender: string;
  content: Json;
  event_id: string;
  origin_server_ts: number;
  room_id: string;
  state_key?: string;
  unsigned?: Json;
  redacts?: string;
};

type Room = {
  id: string;
  state: Map<string, MEvent>;
  timeline: { pos: number; ev: MEvent }[];
  receipts: Map<string, { event: string; ts: number }>;
  typing: Set<string>;
  accountData: Map<string, Json>;
  publicDir: boolean;
};

/** One change, in order: the sync stream. */
type Item =
  | { pos: number; kind: 'event'; room: string; ev: MEvent }
  | { pos: number; kind: 'receipt' | 'typing'; room: string }
  | { pos: number; kind: 'account'; room?: string; type: string };

type CreateOpts = {
  name: string;
  topic: string;
  ts: number;
  members?: string[];
  space?: boolean;
  call?: boolean;
  alias?: string;
  public?: boolean;
  avatar?: string;
  direct?: string;
  join?: boolean;
  encrypted?: boolean;
};

export class HttpError extends Error {
  constructor(public status: number, public errcode: string, message: string) {
    super(message);
  }
}

const sk = (type: string, key: string) => `${type}\u0000${key}`;

export class DemoServer {
  users = new Map<string, { displayname: string; avatar_url?: string }>();

  roomMap = new Map<string, Room>();

  aliases = new Map<string, string>();

  /** Named rooms the seed and the auto-replies use. */
  rooms: Record<string, string> = {};

  globalAccount = new Map<string, Json>();

  stream: Item[] = [];

  pos = 1;

  private counter = 0;

  private waiters: (() => void)[] = [];

  txns = new Map<string, string>();

  /** Called after the visitor sends a message, so the demo can answer like a friend would. */
  onUserMessage?: (room: string, ev: MEvent) => void;

  /** Called after the visitor joins or leaves a call. */
  onUserCall?: (room: string, joined: boolean) => void;

  newId(prefix: string) {
    this.counter += 1;
    return `${prefix}demo${this.counter.toString(36)}${Math.random().toString(36).slice(2, 8)}`;
  }

  private push(item: Omit<Item, 'pos'>) {
    this.pos += 1;
    const full = { ...item, pos: this.pos } as Item;
    this.stream.push(full);
    const w = this.waiters;
    this.waiters = [];
    w.forEach((f) => f());
    return full;
  }

  addUser(id: string, displayname: string, avatar?: string) {
    this.users.set(id, { displayname, avatar_url: avatar });
  }

  room(id: string): Room {
    const r = this.roomMap.get(id) ?? this.roomMap.get(this.aliases.get(id) ?? '');
    if (!r) throw new HttpError(404, 'M_NOT_FOUND', 'Room not found');
    return r;
  }

  // ---- writing ----

  sendEvent(roomId: string, sender: string, type: string, content: Json, ts = Date.now(), stateKey?: string): string {
    const r = this.room(roomId);
    const ev: MEvent = { type, sender, content, event_id: this.newId('$'), origin_server_ts: ts, room_id: r.id };
    if (stateKey !== undefined) {
      ev.state_key = stateKey;
      const prev = r.state.get(sk(type, stateKey));
      if (prev) ev.unsigned = { prev_content: prev.content, replaces_state: prev.event_id, prev_sender: prev.sender };
      r.state.set(sk(type, stateKey), ev);
    }
    if (type === 'm.room.redaction') ev.redacts = content.redacts;
    const item = this.push({ kind: 'event', room: r.id, ev } as any);
    r.timeline.push({ pos: item.pos, ev });
    if (type === 'm.room.redaction') this.applyRedaction(r, content.redacts);
    return ev.event_id;
  }

  private applyRedaction(r: Room, target: string) {
    const hit = r.timeline.find((t) => t.ev.event_id === target);
    if (hit) {
      hit.ev.content = {};
      hit.ev.unsigned = { ...(hit.ev.unsigned ?? {}), redacted_because: { type: 'm.room.redaction' } };
    }
  }

  sendState(roomId: string, sender: string, type: string, key: string, content: Json, ts = Date.now()) {
    return this.sendEvent(roomId, sender, type, content, ts, key);
  }

  sendMessage(roomId: string, sender: string, content: Json, ts = Date.now()) {
    return this.sendEvent(roomId, sender, 'm.room.message', content, ts);
  }

  setMember(roomId: string, user: string, membership: string, ts = Date.now(), extra: Json = {}) {
    const u = this.users.get(user);
    return this.sendState(roomId, user, 'm.room.member', user, {
      membership,
      displayname: u?.displayname,
      avatar_url: u?.avatar_url,
      ...extra,
    }, ts);
  }

  createRoom(creator: string, o: CreateOpts): string {
    const id = `!${this.newId('')}:${SERVER}`;
    this.roomMap.set(id, {
      id,
      state: new Map(),
      timeline: [],
      receipts: new Map(),
      typing: new Set(),
      accountData: new Map(),
      publicDir: !!o.public,
    });
    let ts = o.ts;
    const tick = () => {
      ts += 1;
      return ts;
    };
    const create: Json = { room_version: '10', creator };
    if (o.space) create.type = 'm.space';
    if (o.call) create.type = 'org.matrix.msc3417.call';
    this.sendState(id, creator, 'm.room.create', '', create, tick());
    this.setMember(id, creator, 'join', tick());
    const users: Json = { [creator]: 100 };
    this.sendState(id, creator, 'm.room.power_levels', '', {
      users,
      users_default: 0,
      events: {
        'm.room.name': 50,
        'm.room.power_levels': 100,
        'm.room.history_visibility': 100,
        'm.room.canonical_alias': 50,
        'm.room.avatar': 50,
        'm.room.tombstone': 100,
        'm.room.server_acl': 100,
        'm.room.encryption': 100,
        'm.space.child': 50,
        'org.matrix.msc3401.call.member': 0,
        'org.matrix.msc3401.call': 0,
        'm.call.member': 0,
      },
      events_default: 0,
      state_default: 50,
      ban: 50,
      kick: 50,
      redact: 50,
      invite: 0,
      notifications: { room: 50 },
    }, tick());
    this.sendState(id, creator, 'm.room.join_rules', '', { join_rule: o.public || o.space || !o.direct ? 'public' : 'invite' }, tick());
    this.sendState(id, creator, 'm.room.history_visibility', '', { history_visibility: o.public ? 'world_readable' : 'shared' }, tick());
    this.sendState(id, creator, 'm.room.guest_access', '', { guest_access: 'can_join' }, tick());
    if (o.name) this.sendState(id, creator, 'm.room.name', '', { name: o.name }, tick());
    if (o.topic) this.sendState(id, creator, 'm.room.topic', '', { topic: o.topic }, tick());
    if (o.avatar) this.sendState(id, creator, 'm.room.avatar', '', { url: o.avatar }, tick());
    if (o.encrypted) this.sendState(id, creator, 'm.room.encryption', '', { algorithm: 'm.megolm.v1.aes-sha2' }, tick());
    if (o.alias) {
      const alias = `#${o.alias}:${SERVER}`;
      this.aliases.set(alias, id);
      this.sendState(id, creator, 'm.room.canonical_alias', '', { alias }, tick());
    }
    if (o.direct) {
      this.setMember(id, o.direct, 'invite', tick(), { is_direct: true });
      const direct = { ...(this.globalAccount.get('m.direct') ?? {}) };
      const other = creator === ME ? o.direct : creator;
      direct[other] = [...(direct[other] ?? []), id];
      this.setAccountData('m.direct', direct);
    }
    (o.members ?? []).forEach((m) => this.setMember(id, m, 'join', tick()));
    if (creator !== ME && o.join !== false) this.setMember(id, ME, 'join', tick());
    return id;
  }

  addChild(space: string, child: string, ts = Date.now()) {
    const by = this.room(space).state.get(sk('m.room.create', ''))?.sender ?? ME;
    this.sendState(space, by, 'm.space.child', child, { via: [SERVER], suggested: false }, ts);
    this.sendState(child, by, 'm.space.parent', space, { via: [SERVER], canonical: true }, ts);
  }

  addCallMember(roomId: string, user: string, ts: number) {
    const device = `${user.slice(1, user.indexOf(':')).toUpperCase()}PHONE`;
    this.sendState(roomId, user, 'org.matrix.msc3401.call.member', `_${user}_${device}`, {
      application: 'm.call',
      call_id: '',
      scope: 'm.room',
      device_id: device,
      expires: 1000 * 60 * 60 * 24 * 7,
      focus_active: { type: 'livekit', focus_selection: 'oldest_membership' },
      foci_preferred: [{ type: 'livekit', livekit_alias: roomId, livekit_service_url: `https://${SERVER}/livekit/jwt` }],
      'm.call.intent': 'video',
    }, ts);
  }

  setReceipt(roomId: string, user: string, event: string, ts = Date.now()) {
    const r = this.room(roomId);
    r.receipts.set(user, { event, ts });
    this.push({ kind: 'receipt', room: r.id } as any);
  }

  setTyping(roomId: string, user: string, typing: boolean) {
    const r = this.room(roomId);
    if (typing) r.typing.add(user);
    else r.typing.delete(user);
    this.push({ kind: 'typing', room: r.id } as any);
  }

  setAccountData(type: string, content: Json, roomId?: string) {
    if (roomId) this.room(roomId).accountData.set(type, content);
    else this.globalAccount.set(type, content);
    this.push({ kind: 'account', room: roomId, type } as any);
  }

  // ---- reading ----

  membership(r: Room, user: string): string | undefined {
    return r.state.get(sk('m.room.member', user))?.content.membership;
  }

  joinedRooms(user = ME): Room[] {
    return [...this.roomMap.values()].filter((r) => this.membership(r, user) === 'join');
  }

  members(r: Room, membership = 'join'): string[] {
    return [...r.state.values()]
      .filter((e) => e.type === 'm.room.member' && e.content.membership === membership)
      .map((e) => e.state_key as string);
  }

  private stateList(r: Room): MEvent[] {
    return [...r.state.values()];
  }

  private ephemeral(r: Room): Json[] {
    const receipts: Json = {};
    r.receipts.forEach((v, user) => {
      receipts[v.event] ??= { 'm.read': {} };
      receipts[v.event]['m.read'][user] = { ts: v.ts };
    });
    return [
      { type: 'm.receipt', content: receipts },
      { type: 'm.typing', content: { user_ids: [...r.typing] } },
    ];
  }

  private unread(r: Room): Json {
    const mine = r.receipts.get(ME);
    let idx = mine ? r.timeline.findIndex((t) => t.ev.event_id === mine.event) : -1;
    if (idx < 0 && mine) idx = r.timeline.length - 1;
    let count = 0;
    let highlight = 0;
    for (const t of r.timeline.slice(idx + 1)) {
      if (t.ev.sender === ME || t.ev.type !== 'm.room.message') continue;
      count += 1;
      if (String(t.ev.content.body ?? '').toLowerCase().includes('guest')) highlight += 1;
    }
    return { notification_count: count, highlight_count: highlight };
  }

  private summary(r: Room): Json {
    const joined = this.members(r);
    return {
      'm.joined_member_count': joined.length,
      'm.invited_member_count': this.members(r, 'invite').length,
      // Like a real server: only rooms without a name are described by who's in them.
      ...(r.state.get(sk('m.room.name', ''))?.content.name
        ? {}
        : { 'm.heroes': [...joined, ...this.members(r, 'invite')].filter((u) => u !== ME).slice(0, 5) }),
    };
  }

  private withAge(ev: MEvent): MEvent {
    return { ...ev, unsigned: { ...(ev.unsigned ?? {}), age: Math.max(0, Date.now() - ev.origin_server_ts) } };
  }

  /** The room as it looks to someone who just joined (or on the first sync). */
  private fullRoom(r: Room, limit: number): Json {
    const tl = r.timeline.slice(-limit);
    const inTl = new Set(tl.map((t) => t.ev.event_id));
    const firstPos = tl[0]?.pos ?? this.pos;
    // State as it was just before the timeline window starts.
    const before = new Map<string, MEvent>();
    for (const t of r.timeline) {
      if (t.pos >= firstPos) break;
      if (t.ev.state_key !== undefined) before.set(sk(t.ev.type, t.ev.state_key), t.ev);
    }
    const state = [...before.values()].filter((e) => !inTl.has(e.event_id));
    return {
      state: { events: state.map((e) => this.withAge(e)) },
      timeline: { events: tl.map((t) => this.withAge(t.ev)), limited: r.timeline.length > tl.length, prev_batch: `p${firstPos}` },
      ephemeral: { events: this.ephemeral(r) },
      account_data: { events: [...r.accountData].map(([type, content]) => ({ type, content })) },
      unread_notifications: this.unread(r),
      summary: this.summary(r),
    };
  }

  private waitForChange(since: number, timeout: number): Promise<void> {
    if (this.pos > since) return Promise.resolve();
    return new Promise((resolve) => {
      const timer = setTimeout(resolve, timeout);
      this.waiters.push(() => {
        clearTimeout(timer);
        // A short pause lets several changes made together land in one sync.
        setTimeout(resolve, 30);
      });
    });
  }

  async sync(sinceToken: string | null, timeout: number, limit = 30): Promise<Json> {
    const res: Json = {
      rooms: { join: {}, invite: {}, leave: {} },
      account_data: { events: [] },
      presence: { events: [] },
      to_device: { events: [] },
      device_lists: { changed: [], left: [] },
      device_one_time_keys_count: { signed_curve25519: 50 },
      'org.matrix.msc2732.device_unused_fallback_key_types': ['signed_curve25519'],
      device_unused_fallback_key_types: ['signed_curve25519'],
    };
    const since = sinceToken ? Number(sinceToken.replace(/^s/, '')) : 0;
    if (!since || Number.isNaN(since) || since > this.pos) {
      this.joinedRooms().forEach((r) => {
        res.rooms.join[r.id] = this.fullRoom(r, limit);
      });
      res.account_data.events = [...this.globalAccount].map(([type, content]) => ({ type, content }));
      res.presence.events = [...this.users.keys()]
        .filter((u) => u !== ME)
        .map((u) => ({ type: 'm.presence', sender: u, content: { presence: PRESENCE[u] ?? 'offline', currently_active: PRESENCE[u] === 'online', last_active_ago: 60_000 } }));
      res.next_batch = `s${this.pos}`;
      return res;
    }
    await this.waitForChange(since, Math.min(timeout, 30_000));
    const items = this.stream.filter((i) => i.pos > since);
    const touched = new Map<string, { events: MEvent[]; eph: boolean; account: boolean }>();
    for (const i of items) {
      if (i.kind === 'account' && !i.room) {
        res.account_data.events.push({ type: i.type, content: this.globalAccount.get(i.type) });
        continue;
      }
      const roomId = i.room as string;
      const t = touched.get(roomId) ?? { events: [], eph: false, account: false };
      if (i.kind === 'event') t.events.push(i.ev);
      else if (i.kind === 'account') t.account = true;
      else t.eph = true;
      touched.set(roomId, t);
    }
    touched.forEach((t, roomId) => {
      const r = this.room(roomId);
      const mine = this.membership(r, ME);
      const myChange = t.events.find((e) => e.type === 'm.room.member' && e.state_key === ME);
      if (mine === 'join' && myChange?.content.membership === 'join') {
        res.rooms.join[roomId] = this.fullRoom(r, limit);
        return;
      }
      if (mine === 'join') {
        res.rooms.join[roomId] = {
          state: { events: [] },
          timeline: { events: t.events.map((e) => this.withAge(e)), limited: false, prev_batch: `p${since + 1}` },
          ephemeral: { events: t.eph ? this.ephemeral(r) : [] },
          account_data: { events: t.account ? [...r.accountData].map(([type, content]) => ({ type, content })) : [] },
          unread_notifications: this.unread(r),
          summary: this.summary(r),
        };
      } else if (mine === 'invite') {
        res.rooms.invite[roomId] = { invite_state: { events: this.stateList(r).filter((e) => ['m.room.create', 'm.room.name', 'm.room.avatar', 'm.room.join_rules', 'm.room.member', 'm.room.topic'].includes(e.type)) } };
      } else if (myChange) {
        res.rooms.leave[roomId] = { state: { events: [] }, timeline: { events: t.events.map((e) => this.withAge(e)), limited: false } };
      }
    });
    res.next_batch = `s${this.pos}`;
    return res;
  }

  messages(roomId: string, from: string | null, dir: string, limit: number): Json {
    const r = this.room(roomId);
    let p = from ? Number(from.replace(/^[ps]/, '')) : this.pos + 1;
    if (Number.isNaN(p)) p = this.pos + 1;
    let chunk;
    if (dir === 'f') {
      chunk = r.timeline.filter((t) => t.pos >= p).slice(0, limit);
      const end = chunk.length ? chunk[chunk.length - 1].pos + 1 : p;
      return { chunk: chunk.map((t) => this.withAge(t.ev)), start: `p${p}`, end: chunk.length ? `p${end}` : undefined };
    }
    chunk = r.timeline.filter((t) => t.pos < p).slice(-limit).reverse();
    const last = chunk[chunk.length - 1];
    return {
      chunk: chunk.map((t) => this.withAge(t.ev)),
      start: `p${p}`,
      end: last && r.timeline[0].pos < last.pos ? `p${last.pos}` : undefined,
      state: [],
    };
  }

  findEvent(roomId: string, eventId: string): { pos: number; ev: MEvent } {
    const r = this.room(roomId);
    const hit = r.timeline.find((t) => t.ev.event_id === eventId);
    if (!hit) throw new HttpError(404, 'M_NOT_FOUND', 'Event not found');
    return hit;
  }

  context(roomId: string, eventId: string, limit: number): Json {
    const r = this.room(roomId);
    const idx = r.timeline.findIndex((t) => t.ev.event_id === eventId);
    if (idx < 0) throw new HttpError(404, 'M_NOT_FOUND', 'Event not found');
    const half = Math.max(1, Math.floor(limit / 2));
    const before = r.timeline.slice(Math.max(0, idx - half), idx).reverse();
    const after = r.timeline.slice(idx + 1, idx + 1 + half);
    const start = before.length ? before[before.length - 1].pos : r.timeline[idx].pos;
    const end = after.length ? after[after.length - 1].pos + 1 : r.timeline[idx].pos + 1;
    return {
      event: this.withAge(r.timeline[idx].ev),
      events_before: before.map((t) => this.withAge(t.ev)),
      events_after: after.map((t) => this.withAge(t.ev)),
      start: `p${start}`,
      end: `p${end}`,
      state: this.stateList(r).map((e) => this.withAge(e)),
    };
  }

  relations(roomId: string, eventId: string, relType?: string, eventType?: string): Json {
    const r = this.room(roomId);
    const chunk = r.timeline
      .filter((t) => {
        const rel = t.ev.content['m.relates_to'];
        if (!rel || rel.event_id !== eventId) return false;
        if (relType && rel.rel_type !== relType) return false;
        if (eventType && t.ev.type !== eventType) return false;
        return true;
      })
      .reverse()
      .map((t) => this.withAge(t.ev));
    return { chunk };
  }

  hierarchy(roomId: string): Json {
    const seen = new Set<string>();
    const rooms: Json[] = [];
    const visit = (id: string, depth: number) => {
      if (seen.has(id) || depth > 3) return;
      seen.add(id);
      const r = this.roomMap.get(id);
      if (!r) return;
      const children = [...r.state.values()].filter((e) => e.type === 'm.space.child' && e.content.via);
      rooms.push({
        ...this.publicChunk(r),
        children_state: children.map((e) => ({ type: e.type, state_key: e.state_key, content: e.content, sender: e.sender, origin_server_ts: e.origin_server_ts })),
      });
      children.forEach((c) => visit(c.state_key as string, depth + 1));
    };
    visit(this.room(roomId).id, 0);
    return { rooms };
  }

  publicChunk(r: Room): Json {
    const st = (type: string) => r.state.get(sk(type, ''))?.content;
    return {
      room_id: r.id,
      name: st('m.room.name')?.name,
      topic: st('m.room.topic')?.topic,
      canonical_alias: st('m.room.canonical_alias')?.alias,
      avatar_url: st('m.room.avatar')?.url,
      num_joined_members: this.members(r).length,
      world_readable: st('m.room.history_visibility')?.history_visibility === 'world_readable',
      guest_can_join: true,
      join_rule: st('m.room.join_rules')?.join_rule ?? 'public',
      room_type: st('m.room.create')?.type,
    };
  }

  publicRooms(filter?: string): Json {
    const term = (filter ?? '').toLowerCase();
    const chunk = [...this.roomMap.values()]
      .filter((r) => r.publicDir)
      .map((r) => this.publicChunk(r))
      .filter((c) => !term || `${c.name} ${c.topic} ${c.canonical_alias}`.toLowerCase().includes(term));
    return { chunk, total_room_count_estimate: chunk.length };
  }

  join(idOrAlias: string, user = ME): string {
    const r = this.room(idOrAlias);
    if (this.membership(r, user) !== 'join') this.setMember(r.id, user, 'join');
    return r.id;
  }

  leave(roomId: string, user = ME) {
    const r = this.room(roomId);
    this.setMember(r.id, user, 'leave');
  }

  search(term: string): Json {
    const t = term.toLowerCase();
    const results: Json[] = [];
    this.joinedRooms().forEach((r) => {
      r.timeline.forEach((x) => {
        if (x.ev.type === 'm.room.message' && String(x.ev.content.body ?? '').toLowerCase().includes(t)) {
          results.push({ rank: 1, result: this.withAge(x.ev), context: { events_before: [], events_after: [], profile_info: {} } });
        }
      });
    });
    results.sort((a, b) => b.result.origin_server_ts - a.result.origin_server_ts);
    return { search_categories: { room_events: { results, count: results.length, highlights: [term] } } };
  }

  userSearch(term: string): Json {
    const t = term.toLowerCase();
    const results = [...this.users]
      .filter(([id, u]) => id !== ME && `${id} ${u.displayname}`.toLowerCase().includes(t))
      .map(([id, u]) => ({ user_id: id, display_name: u.displayname, avatar_url: u.avatar_url }));
    return { results, limited: false };
  }

  profile(user: string): Json {
    const u = this.users.get(user);
    if (!u) throw new HttpError(404, 'M_NOT_FOUND', 'Profile not found');
    return { displayname: u.displayname, avatar_url: u.avatar_url };
  }

  setProfile(user: string, field: 'displayname' | 'avatar_url', value: string) {
    const u = this.users.get(user);
    if (!u) return;
    u[field] = value;
    this.joinedRooms(user).forEach((r) => {
      const cur = r.state.get(sk('m.room.member', user));
      this.sendState(r.id, user, 'm.room.member', user, { ...(cur?.content ?? {}), membership: 'join', [field]: value });
    });
  }
}

/** Who shows as online in the member lists. */
const PRESENCE: Record<string, string> = {
  [uid('bob')]: 'online',
  [uid('carol')]: 'online',
  [uid('dave')]: 'unavailable',
  [uid('erin')]: 'online',
  [uid('spearbot')]: 'online',
};

export const DISPLAY_NAMES = PEOPLE;
