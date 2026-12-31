// Tests that hidden call events don't become a room's latest event, which would mark it unread.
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

const { writeJoinRoomLatestEvent } = await vite.ssrLoadModule('/src/client/syncWriter/utils.ts');

const event = (id, relation, type = 'm.room.encrypted') => ({
  type,
  event_id: id,
  sender: '@friend:example.invalid',
  origin_server_ts: 1,
  content: relation ? { 'm.relates_to': { rel_type: relation, event_id: '$other' } } : {},
});

const latest = async (events, regular) => {
  const written = [];
  const ct = {
    storage: { joinRoomLatestEvent: { write: { putMultiple: async (l) => written.push(...l) } } },
  };
  await writeJoinRoomLatestEvent(ct, ['room'], { room: { timeline: { events } } }, regular);
  return written.map((item) => item.event.event_id);
};

for (const regular of [true, false]) {
  const kind = regular ? 'regular' : 'first';
  test(`${kind} sync: a call notification alone changes nothing`, async () => {
    assert.deepEqual(await latest([event('$call', 'm.reference')], regular), []);
  });
  test(`${kind} sync: the message before a call notification counts`, async () => {
    assert.deepEqual(await latest([event('$msg'), event('$call', 'm.reference')], regular), ['$msg']);
  });
  test(`${kind} sync: thread messages and unencrypted messages still count`, async () => {
    assert.deepEqual(await latest([event('$a'), event('$thread', 'm.thread')], regular), ['$thread']);
    assert.deepEqual(
      await latest([event('$plain', 'm.reference', 'm.room.message')], regular),
      ['$plain']
    );
  });
}
