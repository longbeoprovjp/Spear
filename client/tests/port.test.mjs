import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { createServer } from 'vite';

// Load the same TypeScript modules as the client, without starting an HTTP listener.
const vite = await createServer({
  configFile: false,
  server: { middlewareMode: true, hmr: false, watch: null },
  optimizeDeps: { noDiscovery: true },
  ssr: { noExternal: ['neurone'] },
});
after(() => vite.close());

const load = (path) => vite.ssrLoadModule('/src/app/' + path + '.ts');
const { getUserDirectRooms } = await load('utils/matrix');
const { oneCallMemberPerPerson } = await load('hooks/useCall');
const { CallEmbed } = await load('plugins/call/CallEmbed');
const { sendEvent, onTimeline, messages } = await load('plugins/spear/matrix');
const { getComposerId } = await load('state/room/roomInputDrafts');
const { RoomType } = await vite.ssrLoadModule('/src/types/matrix/room.ts');
const session = {
  userId: '@local:example.invalid',
  deviceId: 'test',
  baseUrl: 'https://example.invalid',
};
const value = (read) => ({ read });

test('reuse only joined one-to-one direct chats for this person', () => {
  const ct = {
    roomToSummary: value(
      new Map([
        ['dm', { 'm.heroes': ['person'] }],
        ['group', { 'm.heroes': ['person', 'another'] }],
        ['public', { 'm.heroes': ['person'] }],
        ['other', { 'm.heroes': ['another'] }],
      ])
    ),
    directRooms: value(new Set(['dm', 'group', 'other'])),
  };
  assert.deepEqual(getUserDirectRooms(ct, 'person'), ['dm']);
  assert.deepEqual(getUserDirectRooms(ct, 'missing'), []);
});

test('GPU helper does not add a second participant card or volume slider', () => {
  const members = [
    { userId: 'a', deviceId: 'desktop' },
    { userId: 'b', deviceId: 'phone' },
    { userId: 'a', deviceId: 'helper' },
  ];
  assert.deepEqual(oneCallMemberPerPerson(members), members.slice(0, 2));
});

test('a GIF made in a thread targets a different composer from the main room', () => {
  assert.notEqual(getComposerId('room', 'thread'), getComposerId('room'));
  assert.notEqual(getComposerId('room', 'thread'), getComposerId('other', 'thread'));
});

function widgetParams(t, { dm = false, ongoing = false, watch = false, voice = false }) {
  const previous = globalThis.window;
  globalThis.window = { location: new URL(session.baseUrl) };
  t.after(() => {
    globalThis.window = previous;
  });
  const ct = {
    session,
    state: {
      join: {
        create: value([
          { roomId: 'room', event: { content: { type: voice ? RoomType.Call : undefined } } },
        ]),
        watchRoom: value([{ roomId: watch ? 'room' : 'other' }]),
      },
    },
  };
  const widget = CallEmbed.getWidget(ct, 'room', CallEmbed.getIntent(dm, ongoing, false), 'dark');
  return new URL(widget.getCompleteUrl({ currentUserId: session.userId })).searchParams;
}

test('a new direct call rings and skips the lobby', (t) => {
  const params = widgetParams(t, { dm: true });
  assert.equal(params.get('sendNotificationType'), 'ring');
  assert.equal(params.get('skipLobby'), 'true');
  assert.equal(params.has('spearWatch'), false);
});

test('joining a running call does not ring again', (t) => {
  assert.equal(widgetParams(t, { dm: true, ongoing: true }).has('sendNotificationType'), false);
});

test('watch rooms set the player flag without ringing the whole room', (t) => {
  const params = widgetParams(t, { watch: true, voice: true });
  assert.equal(params.get('spearWatch'), 'true');
  assert.equal(params.get('sendNotificationType'), 'none');
});

test('the encrypted send path never sends plaintext if key preparation fails', async (t) => {
  const fetch = t.mock.method(globalThis, 'fetch', async () => {
    throw new Error('unexpected request');
  });
  const ct = {
    encryptedRooms: value(new Set(['room'])),
    roomToHistoryVisibility: value(new Map()),
    pendingMemberRooms: value([]),
    storage: {
      joinRoomMember: {
        read: {
          queryIndex: async () => {
            throw new Error('member read failed');
          },
        },
      },
    },
  };
  await assert.rejects(sendEvent(ct, 'room', 'io.spear.watch', {}), /member read failed/);
  assert.equal(fetch.mock.callCount(), 0);
});

test('history is decrypted in page order and keeps its pagination token', async (t) => {
  t.mock.method(globalThis, 'fetch', async (url) => {
    assert.equal(url.searchParams.get('from'), 'opaque+token');
    assert.equal(url.searchParams.get('dir'), 'b');
    return Response.json({ chunk: [{ event_id: 'second' }, { event_id: 'first' }], end: 'next' });
  });
  const ct = {
    session,
    decryption: { tryDecryptEvent: async (room, event) => ({ ...event, room }) },
  };
  const page = await messages(ct, 'room', 2, 'opaque+token');
  assert.deepEqual(page.chunk, [
    { event_id: 'second', room: 'room' },
    { event_id: 'first', room: 'room' },
  ]);
  assert.equal(page.end, 'next');
});

test('a decrypted event has the age of the copy that just arrived', async (t) => {
  const kept = { event_id: 'event', content: { clear: true }, unsigned: { age: 72 } };
  t.mock.method(globalThis, 'fetch', async () =>
    Response.json({ chunk: [{ event_id: 'event', content: {}, unsigned: { age: 15_724 } }] })
  );
  const ct = { session, decryption: { tryDecryptEvent: async () => kept } };
  const page = await messages(ct, 'room', 1);
  assert.deepEqual(page.chunk, [{ event_id: 'event', content: { clear: true }, unsigned: { age: 15_724 } }]);
  assert.equal(kept.unsigned.age, 72);
});

test('leaving a room ignores decryptions still running for its old timeline', async () => {
  let update;
  let stopped = false;
  const pending = Promise.withResolvers();
  const ct = {
    sync: {
      observable: {
        subscribe: (fn) => {
          update = fn;
          return () => {
            stopped = true;
          };
        },
      },
    },
    decryption: { tryDecryptEvent: () => pending.promise },
  };
  const received = [];
  const unsubscribe = onTimeline(ct, 'room', (event) => received.push(event));
  update([undefined, { rooms: { join: { room: { timeline: { events: [{}] } } } } }]);
  unsubscribe();
  pending.resolve({});
  await pending.promise;
  assert.equal(stopped, true);
  assert.deepEqual(received, []);
});

test('encrypted watch updates are sent only as ciphertext after sharing keys', async (t) => {
  const steps = [];
  const ct = {
    session,
    getTxnId: () => 'transaction',
    encryptedRooms: value(new Set(['room'])),
    roomToHistoryVisibility: value(new Map()),
    pendingMemberRooms: value([]),
    storage: { joinRoomMember: { read: { queryIndex: async () => [] } } },
    state: { join: { encryption: value([]) } },
    machine: {
      userTracker: { track: async () => {} },
      outgoingRequests: { processAll: async () => {}, claimKeys: async () => {} },
      roomKeys: {
        shareRoomKey: async () => {
          steps.push('share');
        },
      },
      roomEncryption: {
        getSettings: async () => undefined,
        encryptMessageEvent: async (room, type, content) => {
          assert.deepEqual([room, type, content], ['room', 'io.spear.watch', { position: 123 }]);
          steps.push('encrypt');
          return JSON.stringify({ ciphertext: 'opaque' });
        },
      },
    },
  };
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    steps.push('send');
    assert.equal(url.pathname, '/_matrix/client/v3/rooms/room/send/m.room.encrypted/transaction');
    assert.deepEqual(JSON.parse(options.body), { ciphertext: 'opaque' });
    return Response.json({ event_id: 'event' });
  });
  await sendEvent(ct, 'room', 'io.spear.watch', { position: 123 });
  assert.deepEqual(steps, ['share', 'encrypt', 'send']);
});

test('gallery skips redactions and keeps decrypted images and videos', async (t) => {
  const { fetchMediaPage } = await load('plugins/spear/gallery');
  const chunk = [
    {
      event_id: 'video',
      type: 'm.room.message',
      content: { msgtype: 'm.video', url: 'mxc://example.invalid/a' },
    },
    { event_id: 'image', type: 'm.room.encrypted' },
    {
      event_id: 'gone',
      type: 'm.room.message',
      unsigned: { redacted_because: {} },
      content: { msgtype: 'm.image', url: 'mxc://example.invalid/b' },
    },
  ];
  t.mock.method(globalThis, 'fetch', async () => Response.json({ chunk, end: 'repeat' }));
  const ct = {
    session,
    decryption: {
      tryDecryptEvent: async (_, ev) =>
        ev.event_id === 'image'
          ? {
              ...ev,
              type: 'm.room.message',
              content: { msgtype: 'm.image', url: 'mxc://example.invalid/c' },
            }
          : ev,
    },
  };
  const result = await fetchMediaPage(ct, 'room', 'repeat');
  assert.deepEqual(
    result.items.map((item) => item.kind),
    ['video', 'image']
  );
  assert.equal(result.next, undefined);
});

test('call migration uses only canonical power levels and respects an existing marker', async (t) => {
  const { openCallsInOldRooms } = await vite.ssrLoadModule('/src/app/pages/client/SpearCallPermission.tsx');
  const state = (roomId, state_key, level) => ({
    roomId,
    event: { state_key, content: { users: { [session.userId]: level }, events: { custom: 77 } } },
  });
  const ct = {
    session,
    rooms: { join: value(['skip', 'already', 'update']) },
    roomToCreators: value(new Map()),
    spaceRooms: value(new Set()),
    state: {
      join: {
        callsOpened: value([state('already', '', 100)]),
        spearPower: value([
          state('skip', 'not-canonical', 100),
          state('skip', '', 0),
          state('already', '', 100),
          state('update', '', 100),
        ]),
      },
    },
  };
  const sent = [];
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    sent.push([url.pathname, JSON.parse(options.body)]);
    return Response.json({});
  });
  assert.equal(await openCallsInOldRooms(ct), 1);
  assert.equal(sent.length, 2);
  assert.equal(sent[0][0], '/_matrix/client/v3/rooms/update/state/m.room.power_levels/');
  assert.equal(sent[0][1].events.custom, 77);
  assert.equal(sent[0][1].events['org.matrix.msc3401.call.member'], 0);
  assert.equal(sent[1][0], '/_matrix/client/v3/rooms/update/state/io.spear.calls_opened/');
});
