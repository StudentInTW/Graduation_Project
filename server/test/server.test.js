import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { createServer } from '../server.js';

let server;
let base;

before(async () => {
  ({ server } = createServer({ LLM_PROVIDER: 'mock', LOG: 'off' }));
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => server.close());

const post = (path, body, headers = {}) =>
  fetch(base + path, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) });

test('a preflight without Origin does not take the server down', async () => {
  const r = await fetch(`${base}/api/explain`, { method: 'OPTIONS' });
  assert.equal(r.status, 204);
  assert.equal((await fetch(`${base}/api/health`)).status, 200);
});

test('only local host names and extension origins are answered', async () => {
  const viaHost = await new Promise((resolve, reject) => {
    const { port } = server.address();
    http.get({ host: '127.0.0.1', port, path: '/api/health', headers: { host: 'evil.example:3000' } }, (res) => resolve(res.statusCode)).on('error', reject);
  });
  assert.equal(viaHost, 403); // DNS rebinding
  assert.equal((await post('/api/explain', { text: 'x' }, { origin: 'http://localhost:5173' })).status, 403);
});

test('health reports the provider', async () => {
  const r = await fetch(`${base}/api/health`);
  assert.equal(r.status, 200);
  assert.deepEqual(await r.json(), { ok: true, provider: 'mock', model: 'mock', problem: null, version: '2.0.0' });
});

test('explain returns every field of the schema', async () => {
  const r = await post('/api/explain', { text: 'meticulous', context: 'She kept meticulous records.' }, { origin: 'chrome-extension://abc' });
  assert.equal(r.status, 200);
  assert.equal(r.headers.get('access-control-allow-origin'), 'chrome-extension://abc');
  const j = await r.json();
  assert.equal(j.type, 'word');
  for (const k of ['headline', 'body', 'examples', 'related', 'ipa']) assert.ok(k in j, k);
});

test('digest skips pages without reading content', async () => {
  const j = await (await post('/api/digest', { text: 'NEW YORK PUBLIC LIBRARY. THE BRANCH LIBRARIES. Austen E310127' })).json();
  assert.equal(j.skip, true);
});

test('recap and recall work from page notes', async () => {
  const pages = [
    { label: 'p. 1', gist: 'Mrs. Bennet hears that Netherfield Park is let.', points: ['A rich young man is coming.'] },
    { label: 'p. 2', gist: 'She wants Mr. Bennet to visit him.', points: [] },
  ];
  const recap = await (await post('/api/recap', { pages })).json();
  assert.ok(recap.overview && recap.questions.length);
  const recall = await (await post('/api/recall', { pages, recall: 'A rich man moves in.' })).json();
  assert.ok(Array.isArray(recall.covered) && recall.tip);
});

test('bad input is a 400, unknown path a 404', async () => {
  assert.equal((await post('/api/explain', {})).status, 400);
  assert.equal((await post('/api/nope', {})).status, 404);
  const bad = await fetch(`${base}/api/explain`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{oops' });
  assert.equal(bad.status, 400);
});

test('other websites are refused', async () => {
  const r = await post('/api/explain', { text: 'x' }, { origin: 'https://evil.example' });
  assert.equal(r.status, 403);
  assert.equal(r.headers.get('access-control-allow-origin'), null);
});
