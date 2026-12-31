// Tests that saved settings which lack newer options get the defaults for those.
import assert from 'node:assert/strict';
import { after, beforeEach, test } from 'node:test';
import { createStore } from 'jotai';
import { createServer } from 'vite';

const saved = new Map();
globalThis.localStorage = {
  getItem: (key) => saved.get(key) ?? null,
  setItem: (key, value) => saved.set(key, value),
  removeItem: (key) => saved.delete(key),
};
globalThis.window = { localStorage: globalThis.localStorage };

const vite = await createServer({
  configFile: false,
  server: { middlewareMode: true, hmr: false, watch: null },
  optimizeDeps: { noDiscovery: true },
});
after(() => vite.close());
beforeEach(() => saved.clear());

const { makeSettingsAtom } = await vite.ssrLoadModule('/src/app/state/settings.ts');
const user = '@friend:example.invalid';
const read = () => createStore().get(makeSettingsAtom(user));

test('fills in options missing from the saved settings', () => {
  const defaults = read();
  saved.set(`settings${user}`, JSON.stringify({ themeId: 'dark-theme', urlPreview: false }));
  assert.deepEqual(read(), { ...defaults, themeId: 'dark-theme', urlPreview: false });
  assert.equal(read().pageZoom, 100);
});

test('fills them in for settings saved before they were kept per user', () => {
  saved.set('settings', JSON.stringify({ themeId: 'dark-theme' }));
  assert.equal(read().themeId, 'dark-theme');
  assert.equal(read().pageZoom, 100);
  assert.equal(saved.has('settings'), false);
});
