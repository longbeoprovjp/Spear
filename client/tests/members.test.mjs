// Tests that sendEvent shares the room key with members that were not loaded yet.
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
const { sendEvent } = await load('plugins/spear/matrix');
const session = {
  userId: '@local:example.invalid',
  deviceId: 'test',
  baseUrl: 'https://example.invalid',
};
const value = (read) => ({ read });

test('the first message to a room also reaches members that were not loaded yet', async (t) => {
  let shared;
  const members = [];
  const ct = {
    session,
    getTxnId: () => 'transaction',
    encryptedRooms: value(new Set(['room'])),
    roomToHistoryVisibility: value(new Map()),
    pendingMemberRooms: value(['room']),
    storage: {
      joinRoomMember: {
        read: { queryIndex: async () => [...members] },
        write: { putMultiple: (items) => members.push(...items) },
      },
      sessionValue: { write: { put: async () => {} } },
    },
    state: { join: { encryption: value([]) } },
    requestAuthJSON: async () =>
      Response.json({
        chunk: [
          {
            type: 'm.room.member',
            state_key: '@friend:example.invalid',
            sender: '@friend:example.invalid',
            event_id: '$1',
            origin_server_ts: 1,
            content: { membership: 'join' },
          },
        ],
      }),
    machine: {
      userTracker: { track: async () => {} },
      outgoingRequests: { processAll: async () => {}, claimKeys: async () => {} },
      roomKeys: {
        shareRoomKey: async (room, users) => {
          shared = users;
        },
      },
      roomEncryption: {
        getSettings: async () => undefined,
        encryptMessageEvent: async () => JSON.stringify({ ciphertext: 'opaque' }),
      },
    },
  };
  t.mock.method(globalThis, 'fetch', async () => Response.json({ event_id: 'sent' }));
  await sendEvent(ct, 'room', 'm.room.message', { body: 'hi' });
  assert.deepEqual(shared, ['@friend:example.invalid']);
});
