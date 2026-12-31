// Tests which files the Media Maker opens together.
import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { createServer } from 'vite';

const vite = await createServer({
  configFile: false,
  server: { middlewareMode: true, hmr: false, watch: null },
  optimizeDeps: { noDiscovery: true },
});
after(() => vite.close());

const { selectionProblem } = await vite.ssrLoadModule('/src/app/plugins/spear/mediaMaker.ts');
const video = new File([], 'a.mp4', { type: 'video/mp4' });
const picture = new File([], 'a.png', { type: 'image/png' });

test('one video or any number of pictures', () => {
  for (const files of [[], [video], [picture], [picture, picture]]) assert.equal(selectionProblem(files), undefined);
});

test('says why other selections do not work, in any order', () => {
  assert.match(selectionProblem([video, video]), /one video at a time/);
  assert.match(selectionProblem([video, picture]), /not both/);
  assert.match(selectionProblem([picture, video]), /not both/);
});
