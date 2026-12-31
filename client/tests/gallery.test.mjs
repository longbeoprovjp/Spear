// Tests for gallery pagination, refreshes, and URL cache trimming.
import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { createServer } from 'vite';
import { vanillaExtractPlugin } from '@vanilla-extract/vite-plugin';

const vite = await createServer({
  configFile: false,
  plugins: [vanillaExtractPlugin()],
  server: { middlewareMode: true, hmr: false, watch: null },
  optimizeDeps: { noDiscovery: true },
  ssr: { noExternal: ['neurone'] },
});
after(() => vite.close());

const gallery = await vite.ssrLoadModule('/src/app/plugins/spear/gallery.ts');
const { newGalleryState, loadOlderPage, refreshRoom, trimGalleryUrls } = gallery;

const event = (id, ts = 0, item = true, redacts) => ({
  eventId: id,
  item: item ? { key: id, roomId: 'room', eventId: id, sender: '@a', ts, kind: 'image', name: id } : undefined,
  redacts,
});
const pages = (events, size = 2) => {
  const result = [];
  for (let i = 0; i < events.length; i += size) result.push(events.slice(i, i + size));
  return result;
};
const fakeFetch = (byRoom, calls = []) => async (roomId, from) => {
  calls.push([roomId, from]);
  const list = byRoom[roomId] ?? [];
  const index = from === undefined ? 0 : Number(from);
  const batch = list[index] ?? [];
  return {
    items: batch.flatMap(e => e.item ? [{ ...e.item, roomId }] : []),
    eventIds: batch.map(e => e.eventId),
    redacted: batch.flatMap(e => e.redacts ? [e.redacts] : []),
    next: index + 1 < list.length ? String(index + 1) : undefined,
  };
};
const seedRoom = async (state, roomId, list, fetch = fakeFetch({ [roomId]: list })) => {
  await loadOlderPage(state, roomId, fetch);
};

test('two rooms merge newest first without duplicate keys', async () => {
  const state = newGalleryState();
  const fetch = fakeFetch({
    a: pages([event('a2', 20), event('a1', 10)]),
    b: pages([event('b3', 30), event('b2', 20)]),
  });
  await loadOlderPage(state, 'a', fetch);
  await loadOlderPage(state, 'b', fetch);
  await loadOlderPage(state, 'a', fetch);
  assert.deepEqual(state.items.map(x => x.key), ['b3', 'a2', 'b2', 'a1']);
});

test('loadOlderPage stops at the start without fetching', async () => {
  const state = newGalleryState();
  state.rooms.set('r', { next: null });
  let calls = 0;
  assert.equal(await loadOlderPage(state, 'r', async () => { calls++; }), 0);
  assert.equal(calls, 0);
});

test('refresh adds new items and preserves older pages and next', async () => {
  const state = newGalleryState();
  const original = pages([event('old', 1), event('older', 0)]);
  await seedRoom(state, 'r', original);
  state.rooms.set('r', { next: 'saved-next', newest: 'old' });
  await refreshRoom(state, 'r', fakeFetch({ r: pages([event('new', 3), event('old', 1)]) }));
  assert.deepEqual(state.items.map(x => x.key), ['new', 'old', 'older']);
  assert.equal(state.rooms.get('r').next, 'saved-next');
});

test('refresh with no new events makes one call and changes no items', async () => {
  const state = newGalleryState();
  await seedRoom(state, 'r', pages([event('new', 2), event('old', 1)]));
  state.rooms.set('r', { next: null, newest: 'new' });
  const before = state.items;
  const calls = [];
  await refreshRoom(state, 'r', fakeFetch({ r: pages([event('new', 2), event('old', 1)]) }, calls));
  assert.equal(calls.length, 1);
  assert.deepEqual(state.items, before);
});

test('redacted messages disappear on refresh, including older unread pages', async () => {
  const state = newGalleryState();
  const list = pages([event('top', 3), event('victim', 2), event('older', 1)]);
  await seedRoom(state, 'r', list);
  await seedRoom(state, 'r', list); // the second page
  state.rooms.set('r', { next: 'saved', newest: 'top' });
  await refreshRoom(state, 'r', fakeFetch({ r: pages([event('top', 3), event('redaction', 2, false, 'victim')]) }));
  assert.deepEqual(state.items.map(x => x.key), ['top', 'older']);
  assert.equal(state.rooms.get('r').next, 'saved');
});

test('refresh adds an item for an event that was previously undecryptable', async () => {
  const state = newGalleryState();
  await seedRoom(state, 'r', pages([event('top', 3, false), event('old', 2)]));
  state.rooms.set('r', { next: null, newest: 'top' });
  await refreshRoom(state, 'r', fakeFetch({ r: pages([event('top', 3), event('old', 2)]) }));
  assert.deepEqual(state.items.map(x => x.key), ['top', 'old']);
});

test('a gap longer than three pages drops only that room; older load can recover it', async () => {
  const state = newGalleryState();
  await seedRoom(state, 'r', pages([event('saved', 1)]));
  await seedRoom(state, 'other', pages([event('other', 5)]));
  state.rooms.set('r', { next: 'older', newest: 'saved' });
  const list = pages([event('n1', 9), event('n2', 8), event('n3', 7), event('n4', 6), event('n5', 5), event('n6', 4), event('saved', 1)]);
  await refreshRoom(state, 'r', fakeFetch({ r: list }));
  assert.deepEqual(state.items.map(x => x.key).sort(), ['n1', 'n2', 'n3', 'n4', 'n5', 'n6', 'other']);
  assert.equal(state.rooms.get('r').next, '3');
  await loadOlderPage(state, 'r', fakeFetch({ r: list }));
  assert.ok(state.items.some(x => x.key === 'saved'));
  assert.ok(state.items.some(x => x.key === 'other'));
});

test('a failed later refresh page leaves state untouched', async () => {
  const state = newGalleryState();
  await seedRoom(state, 'r', pages([event('old', 1)]));
  state.rooms.set('r', { next: 'saved', newest: 'old' });
  const items = state.items;
  const rooms = new Map(state.rooms);
  let calls = 0;
  await assert.rejects(refreshRoom(state, 'r', async () => {
    if (++calls === 1) return { items: [], eventIds: ['new'], next: 'p2', redacted: [] };
    throw new Error('failed');
  }));
  assert.equal(state.items, items);
  assert.deepEqual(state.rooms, rooms);
});

test('refresh loads a room not seen before', async () => {
  const state = newGalleryState();
  await refreshRoom(state, 'r', fakeFetch({ r: pages([event('first', 1)]) }));
  assert.deepEqual(state.items.map(x => x.key), ['first']);
});

test('trimGalleryUrls removes oldest map entries until under budget', async () => {
  const state = newGalleryState();
  const revoked = [];
  const original = URL.revokeObjectURL;
  URL.revokeObjectURL = url => revoked.push(url);
  try {
    state.urls.set('a', { url: Promise.resolve('a'), bytes: 4 });
    state.urls.set('b', { url: Promise.resolve('b'), bytes: 0 });
    state.urls.set('c', { url: Promise.resolve('c'), bytes: 5 });
    trimGalleryUrls(state, 5);
    await new Promise((r) => { setTimeout(r); }); // the URLs are promises
    assert.deepEqual([...state.urls.keys()], ['b', 'c']);
    assert.deepEqual(revoked, ['a']);
  } finally {
    URL.revokeObjectURL = original;
  }
});
