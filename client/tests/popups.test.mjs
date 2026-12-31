// Tests that buildPopup handles silent messages and creates message previews.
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

const { buildPopup } = await vite.ssrLoadModule('/src/app/pages/client/SpearPopups.tsx');
const session = { baseUrl: 'https://example.invalid' };
const makeEvent = (type = 'm.room.message', content = { msgtype: 'm.text', body: 'Hello there' }) => ({
  type,
  sender: '@friend:example.invalid',
  event_id: '$1',
  content,
});
const makeContext = (event) => ({
  decryption: { tryDecryptEvent: async () => event },
  storage: {
    joinRoomMember: {
      read: { get: async () => ({ event: { content: { displayname: 'Friend' } } }) },
    },
  },
  roomToName: { read: new Map([['room', 'Our chat']]) },
  session,
});

test('builds a message popup', async () => {
  const popup = await buildPopup(makeContext(makeEvent()), 'room', makeEvent(), true, false);
  assert.deepEqual(
    {
      senderName: popup?.senderName,
      title: popup?.title,
      text: popup?.text,
      id: popup?.id,
    },
    {
      senderName: 'Friend',
      title: 'Our chat',
      text: 'Hello there',
      id: 'room|$1',
    }
  );
});

test('skips a silent message', async () => {
  const event = makeEvent('m.room.message', {
    msgtype: 'm.text',
    body: 'Hello there',
    'io.spear.silent': true,
  });
  assert.equal(await buildPopup(makeContext(event), 'room', event, true, false), undefined);
});

test('shows a message when silent is false', async () => {
  const event = makeEvent('m.room.message', {
    msgtype: 'm.text',
    body: 'Hello there',
    'io.spear.silent': false,
  });
  assert.ok(await buildPopup(makeContext(event), 'room', event, true, false));
});

test('skips a silent message after decryption', async () => {
  const encrypted = makeEvent('m.room.encrypted', {});
  const decrypted = makeEvent('m.room.message', {
    msgtype: 'm.text',
    body: 'Hello there',
    'io.spear.silent': true,
  });
  assert.equal(await buildPopup(makeContext(decrypted), 'room', encrypted, true, false), undefined);
});
