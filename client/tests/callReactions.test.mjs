// Tests what a call sends in plain text and what stays encrypted.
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

const { CallWidgetDriver } = await vite.ssrLoadModule('/src/app/plugins/call/CallWidgetDriver.ts');
const value = (read) => ({ read });
const hand = { 'm.relates_to': { rel_type: 'm.annotation', event_id: '$member', key: '🖐️' } };
const emoji = {
  'm.relates_to': { rel_type: 'm.reference', event_id: '$member' },
  emoji: '🎉',
  name: 'party',
};

const setup = ({ encrypted = true, keysFail = false } = {}) => {
  const requests = [];
  const encryptedEvents = [];
  const ct = {
    session: { userId: '@local:example.invalid', deviceId: 'test' },
    getTxnId: () => 'transaction',
    encryptedRooms: value(new Set(encrypted ? ['room'] : [])),
    roomToHistoryVisibility: value(new Map()),
    pendingMemberRooms: value([]),
    storage: { joinRoomMember: { read: { queryIndex: async () => [] } } },
    state: { join: { encryption: value([]) } },
    requestAuthJSON: async (request) => {
      requests.push(request);
      return Response.json({ event_id: '$sent' });
    },
    machine: {
      userTracker: { track: async () => {} },
      outgoingRequests: { processAll: async () => {}, claimKeys: async () => {} },
      roomKeys: {
        shareRoomKey: async () => {
          if (keysFail) throw new Error('no keys');
        },
      },
      roomEncryption: {
        getSettings: async () => undefined,
        encryptMessageEvent: async (roomId, type, content) => {
          encryptedEvents.push([roomId, type, content]);
          return JSON.stringify({ ciphertext: 'opaque' });
        },
      },
    },
  };
  return { driver: new CallWidgetDriver(ct, 'room'), requests, encryptedEvents };
};

// The request as text, so the test doesn't depend on how the client builds it.
const sent = (request) => decodeURIComponent(JSON.stringify(request));

test('a raised hand goes out unencrypted in an encrypted room, like a reaction in the chat', async () => {
  const { driver, requests, encryptedEvents } = setup();
  assert.deepEqual(await driver.sendEvent('m.reaction', hand), {
    roomId: 'room',
    eventId: '$sent',
  });
  assert.equal(requests.length, 1);
  assert.match(sent(requests[0]), /m\.reaction/);
  assert.doesNotMatch(sent(requests[0]), /m\.room\.encrypted/);
  assert.deepEqual(encryptedEvents, []);
  const { body } = requests[0];
  assert.deepEqual(typeof body === 'string' ? JSON.parse(body) : body, hand);
});

test('an emoji reaction in a call stays encrypted', async () => {
  const { driver, requests, encryptedEvents } = setup();
  await driver.sendEvent('io.element.call.reaction', emoji);
  assert.equal(requests.length, 1);
  assert.match(sent(requests[0]), /m\.room\.encrypted/);
  assert.doesNotMatch(sent(requests[0]), /io\.element\.call\.reaction|🎉|party/);
  assert.deepEqual(encryptedEvents, [['room', 'io.element.call.reaction', emoji]]);
});

test('nothing is sent when the keys for an emoji reaction fail', async () => {
  const { driver, requests } = setup({ keysFail: true });
  await assert.rejects(driver.sendEvent('io.element.call.reaction', emoji), /no keys/);
  assert.deepEqual(requests, []);
});

test('an unencrypted room gets both reactions as they are', async () => {
  const { driver, requests, encryptedEvents } = setup({ encrypted: false });
  await driver.sendEvent('m.reaction', hand);
  await driver.sendEvent('io.element.call.reaction', emoji);
  assert.match(sent(requests[0]), /m\.reaction/);
  assert.match(sent(requests[1]), /io\.element\.call\.reaction/);
  assert.deepEqual(encryptedEvents, []);
});
