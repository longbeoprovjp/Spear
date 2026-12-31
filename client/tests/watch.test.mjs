// Tests watch state selection and quick local updates.
import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { createServer } from 'vite';

const vite = await createServer({
  configFile: false,
  server: { middlewareMode: true, hmr: false, watch: null },
  optimizeDeps: { noDiscovery: true },
  ssr: { noExternal: ['neurone'] },
});
after(() => vite.close());

const load = (path) => vite.ssrLoadModule('/src/app/' + path + '.ts');
const { MAX_QUEUE, WATCH_EVENT, addItem, expectedPosition, nextWatchState, noteServerTime, parseState, parseWatchUrl, serverNow, watchEventContent, wins } = await load('plugins/spear/watch');
const item = { id: 'item', kind: 'youtube', title: 'Item', by: '@local:example.invalid', url: 'video' };
const state = (seq, ts, extra = {}) => ({
  v: 1,
  seq,
  item: null,
  playing: false,
  position: 0,
  queue: [],
  by: '@local:example.invalid',
  ts,
  ...extra,
});

test('two quick clicks both count', () => {
  const first = nextWatchState(state(0, 10), { queue: [item] }, '@local:example.invalid', 10);
  const localFirst = { ...first, ts: 10 };
  const second = nextWatchState(localFirst, { playing: true }, '@local:example.invalid', 20);
  assert.equal(second.seq, first.seq + 1);
  assert.deepEqual(second.queue, [item]);
  assert.equal(second.playing, true);
});

test('same sequence real event replaces local copy', () => {
  const real = state(4, 100, { eventId: '$real' });
  const local = state(4, 1);
  assert.equal(wins(real, local), true);
  assert.equal(wins(local, real), false);
});

test('older real event does not replace newer local copy', () => {
  assert.equal(wins(state(4, 100, { eventId: '$real' }), state(5, 1)), false);
});

test('same sequence real events use timestamp then event id', () => {
  const later = state(4, 200, { eventId: '$later' });
  const earlier = state(4, 100, { eventId: '$earlier' });
  const firstId = state(4, 100, { eventId: '$a' });
  const secondId = state(4, 100, { eventId: '$b' });
  assert.equal(wins(earlier, later), true);
  assert.equal(wins(later, earlier), false);
  assert.equal(wins(firstId, secondId), true);
  assert.equal(wins(secondId, firstId), false);
});

test('watch event stores whole seconds and milliseconds', () => {
  const content = watchEventContent(state(1, 10, { position: 12.345 }));
  assert.equal(content.position, 12);
  assert.equal(content.positionMs, 12345);
});

test('parseState reads precise and legacy positions', () => {
  const content = watchEventContent(state(1, 10, { position: 12.345 }));
  const precise = parseState({ type: WATCH_EVENT, unsigned: {}, content, origin_server_ts: 10, event_id: '$precise' });
  const legacy = parseState({ type: WATCH_EVENT, unsigned: {}, content: { ...content, position: 7, positionMs: undefined }, origin_server_ts: 10, event_id: '$legacy' });
  assert.equal(precise.position, 12.345);
  assert.equal(legacy.position, 7);
});

// The learned server time is shared by the whole module, so these run last and in this order.
test('without an event age this PC\'s clock is used', () => {
  noteServerTime(1_000_000, undefined, 100);
  assert.ok(Math.abs(serverNow() - Date.now()) < 1000);
});

test('playback follows the server\'s time, whatever this PC\'s clock says', (t) => {
  noteServerTime(1_000_000, 500, 100);
  const playing = state(1, 1_000_000, { playing: true, position: 10 });
  for (const wrong of [-30_000, 30_000]) {
    t.mock.method(Date, 'now', () => 1_000_500 + wrong);
    assert.equal(serverNow(100), 1_000_500);
    assert.equal(expectedPosition(playing, serverNow(1100)), 11.5);
    t.mock.restoreAll();
  }
});

test('a replayed event or a missing age does not move the server\'s time', () => {
  noteServerTime(1_000_000, 500, 30_100);
  noteServerTime(1_000_000, undefined, 100);
  assert.equal(serverNow(100), 1_000_500);
});

test('parseState learns the server\'s time from the event', () => {
  const content = watchEventContent(state(1, 10));
  const ts = 9_000_000_000_000;
  parseState({ type: WATCH_EVENT, unsigned: { age: 250 }, content, origin_server_ts: ts, event_id: '$aged' });
  assert.ok(Math.abs(serverNow() - (ts + 250)) < 1000);
});

test('reads the start time of a YouTube link', () => {
  const start = (query) => parseWatchUrl(`https://youtu.be/dQw4w9WgXcQ${query}`, '@local:example.invalid').start;
  assert.equal(start('?t=90'), 90);
  assert.equal(start('?t=90s'), 90);
  assert.equal(start('?t=90.5'), 90);
  assert.equal(start('?t=1m30s'), 90);
  assert.equal(start('?t=1h2m3s'), 3723);
  assert.equal(start('?start=45'), 45);
  assert.equal(start('?t=2h'), 7200);
  for (const query of ['', '?t=', '?t=soon', '?t=-5']) assert.equal(start(query), undefined);
});

test('adds an item to the queue, or plays it when nothing is on', () => {
  const other = (id) => ({ ...item, id });
  const queue = Array.from({ length: MAX_QUEUE }, (_, i) => other(`q${i}`));
  const next = { ...other('next'), start: 30 };
  assert.deepEqual(addItem(undefined, next), { item: next, queue: [], position: 30, playing: true });
  assert.deepEqual(addItem(state(1, 0, { item, queue: queue.slice(0, 2) }), next), { queue: [...queue.slice(0, 2), next] });
  assert.equal(addItem(state(1, 0, { item, queue: queue.slice(1) }), next).queue.length, MAX_QUEUE);
  assert.equal(addItem(state(1, 0, { item, queue }), next), undefined);
  assert.deepEqual(addItem(state(1, 0, { item, queue: [next, queue[0]] }), next, true).queue, [queue[0]]);
  assert.equal(addItem(state(1, 0, { item, queue }), next, true).queue.length, MAX_QUEUE);
});
