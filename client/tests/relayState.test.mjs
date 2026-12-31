// Tests what the Security page says about the relay's tunnel.
import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { createServer } from 'vite';

const vite = await createServer({
  configFile: false,
  server: { middlewareMode: true, hmr: false, watch: null },
  optimizeDeps: { noDiscovery: true },
});
after(() => vite.close());

const { relayState } = await vite.ssrLoadModule(
  '/src/app/features/settings/security/relayState.ts'
);
const now = 100000;
const report = (age, handshakeAge, up = true) => ({
  enabled: true,
  received: now - age,
  report: {
    generated: now - age,
    wireguard: { up, peers: [{ latest_handshake: handshakeAge && now - age - handshakeAge }] },
  },
});
const tunnel = (relay) => relayState(relay, now).tunnel;

test('a fresh report says whether the tunnel works', () => {
  assert.equal(tunnel(report(60, 100)), 'connected');
  assert.equal(tunnel(report(60, 200)), 'disconnected');
  assert.equal(tunnel(report(60, 0)), 'disconnected');
  assert.equal(tunnel(report(60, 100, false)), 'disconnected');
});

test('an old report says nothing about now', () => {
  assert.equal(tunnel(report(900, 100)), 'connected');
  assert.equal(tunnel(report(901, 100)), 'unknown');
  assert.equal(tunnel(report(1200, 200)), 'unknown');
});

test('no report yet', () => {
  const state = relayState({ enabled: true, received: null, report: null }, now);
  assert.equal(state.stale, true);
  assert.equal(state.age, undefined);
});
