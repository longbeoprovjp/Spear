import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { createServer } from 'vite';

const vite = await createServer({
  configFile: false,
  server: { middlewareMode: true, hmr: false, watch: null },
  optimizeDeps: { noDiscovery: true },
});
after(() => vite.close());

const { playSoundInCall, stopSoundsInCall } = await vite.ssrLoadModule(
  '/src/app/plugins/spear/api.ts'
);
const mx = { session: { accessToken: 'token' } };
const makeCall = () => {
  const actions = [];
  return {
    actions,
    callEmbed: {
      call: {
        transport: {
          send: async (action, payload) => {
            actions.push({ action, payload });
          },
        },
      },
    },
  };
};
const waitForFetch = () => {
  let release;
  globalThis.fetch = () => new Promise((resolve) => {
    release = () => resolve({
      ok: true,
      arrayBuffer: async () => new Uint8Array([1, 2, 3]).buffer,
    });
  });
  return { release: () => release() };
};

test('Stop drops a sound that is still downloading', async () => {
  const pending = waitForFetch();
  const { actions, callEmbed } = makeCall();
  const playing = playSoundInCall(mx, callEmbed, { id: 'sound-stop-download', name: 'Sound' });
  await Promise.resolve();
  await stopSoundsInCall(callEmbed);
  pending.release();
  await playing;
  assert.deepEqual(actions.map(({ action }) => action), ['io.spear.stop_sounds']);
});

test('a sound started after Stop is played', async () => {
  const pending = waitForFetch();
  const { actions, callEmbed } = makeCall();
  await stopSoundsInCall(callEmbed);
  const playing = playSoundInCall(mx, callEmbed, { id: 'sound-after-stop', name: 'Sound' });
  await Promise.resolve();
  pending.release();
  await playing;
  assert.deepEqual(actions.map(({ action }) => action), [
    'io.spear.stop_sounds',
    'io.spear.play_sound',
  ]);
});

test('Stop in one call does not cancel another call download', async () => {
  const pending = waitForFetch();
  const first = makeCall();
  const second = makeCall();
  const playing = playSoundInCall(mx, second.callEmbed, { id: 'sound-other-call', name: 'Sound' });
  await Promise.resolve();
  await stopSoundsInCall(first.callEmbed);
  pending.release();
  await playing;
  assert.deepEqual(first.actions.map(({ action }) => action), ['io.spear.stop_sounds']);
  assert.deepEqual(second.actions.map(({ action }) => action), ['io.spear.play_sound']);
});
