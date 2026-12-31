// Tests that sessionToOpen selects an account only on a fresh start.
import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { createServer } from 'vite';

const vite = await createServer({
  configFile: false,
  server: { middlewareMode: true, hmr: false, watch: null },
  optimizeDeps: { noDiscovery: true },
});
after(() => vite.close());

const { sessionToOpen } = await vite.ssrLoadModule('/src/app/plugins/spear/startSession.ts');

const session1 = { userId: '@alice:example.org' };
const session2 = { userId: '@bob:example.org' };

test('opens the last account when there are two sessions', () => {
  assert.equal(sessionToOpen([session1, session2], session2.userId, 'default'), session2);
});

test('opens the only session without a last account', () => {
  assert.equal(sessionToOpen([session1], undefined, 'default'), session1);
});

test('opens the only session when the last account is unknown', () => {
  assert.equal(sessionToOpen([session1], '@unknown:example.org', 'default'), session1);
});

test('returns undefined for two sessions without a last account', () => {
  assert.equal(sessionToOpen([session1, session2], undefined, 'default'), undefined);
});

test('returns undefined for two sessions with an unknown last account', () => {
  assert.equal(sessionToOpen([session1, session2], '@unknown:example.org', 'default'), undefined);
});

test('returns undefined when there are no sessions', () => {
  assert.equal(sessionToOpen([], undefined, 'default'), undefined);
});

test('returns undefined for another location key even with a known last account', () => {
  assert.equal(sessionToOpen([session1, session2], session2.userId, 'k3x9ab'), undefined);
});
