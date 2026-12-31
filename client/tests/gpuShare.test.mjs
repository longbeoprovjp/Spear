import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { createServer } from 'vite';

const vite = await createServer({
  configFile: false,
  server: { middlewareMode: true, hmr: false, watch: null },
  optimizeDeps: { noDiscovery: true },
});
after(() => vite.close());

const { toggleShare } = await vite.ssrLoadModule('/src/app/plugins/spear/gpuShare.ts');
const makeCall = () => {
  const call = { roomId: 'room', control: { toggleScreenshare() {} } };
  call.control.toggleScreenshare = () => call.toggles++;
  call.toggles = 0;
  return call;
};
const run = async ({ status = async () => ({ status: 'idle' }), screenshare = false, way, quality } = {}) => {
  const calls = { start: [], stop: 0 };
  globalThis.window = { spearDesktop: { gpuShare: {
    status,
    start: async (...args) => (calls.start.push(args), { status: 'live' }),
    stop: async () => (calls.stop++, { status: 'idle' }),
  } } };
  globalThis.localStorage = { getItem: (key) => key === 'spear.screenShareWay' ? way : quality };
  const call = makeCall();
  const result = await toggleShare(call, screenshare);
  return { calls, call, result };
};

test('uses browser sharing without the desktop app', async () => {
  globalThis.window = {};
  globalThis.localStorage = { getItem: () => null };
  const call = makeCall();
  assert.equal(await toggleShare(call, false), undefined);
  assert.equal(call.toggles, 1);
});

test('stops a live GPU share even when screensharing is true', async () => {
  const { calls, call } = await run({ status: async () => ({ status: 'live' }), screenshare: true });
  assert.equal(calls.stop, 1);
  assert.deepEqual(calls.start, []);
  assert.equal(call.toggles, 0);
});

test('starts GPU sharing with best quality when none is saved', async () => {
  const { calls } = await run({ way: 'gpu' });
  assert.deepEqual(calls.start, [['room', 'best']]);
});

test('uses browser sharing when an ordinary share is running', async () => {
  const { calls, call } = await run({ way: 'gpu', screenshare: true });
  assert.deepEqual(calls.start, []);
  assert.equal(call.toggles, 1);
});

test('uses browser sharing when no way is chosen', async () => {
  const { calls, call } = await run();
  assert.deepEqual(calls.start, []);
  assert.equal(call.toggles, 1);
});

test('starts GPU sharing when status rejects', async () => {
  const { calls } = await run({ status: async () => { throw new Error('unavailable'); }, way: 'gpu' });
  assert.deepEqual(calls.start, [['room', 'best']]);
});
