// Contract tests for the provider adapters against a local fake API (no network, no credits).
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { createLLM } from '../llm/providers.js';
import { runTask } from '../tasks.js';

const seen = [];
let script = []; // queued [status, body] replies; default is a success for the path
let fake;
let base;

const answer = JSON.stringify({ type: 'word', headline: 'very careful', body: 'adjective', examples: ['a', 'b'], related: ['careful'], ipa: '' });
const success = (path) =>
  path.endsWith('/v1/messages')
    ? { content: [{ type: 'thinking', thinking: '...' }, { type: 'text', text: answer }], stop_reason: 'end_turn' }
    : path.endsWith(':generateContent')
      ? { candidates: [{ content: { parts: [{ text: answer }] } }] }
      : { choices: [{ message: { content: answer } }] };

before(async () => {
  fake = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => (raw += c));
    req.on('end', () => {
      seen.push({ path: req.url, headers: req.headers, body: JSON.parse(raw) });
      const [status, body] = script.shift() || [200, success(req.url)];
      res.writeHead(status, { 'content-type': 'application/json', 'retry-after': status === 529 ? '0' : '' });
      res.end(JSON.stringify(body));
    });
  });
  await new Promise((r) => fake.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${fake.address().port}`;
});
after(() => fake.close());

const llmFor = (provider, extra = {}) => createLLM({ LLM_PROVIDER: provider, LLM_MODEL: 'test-model', LLM_API_KEY: 'test-key', LLM_BASE_URL: base, ...extra });

test('anthropic: 2026-10-21 headers, strict schema, effort, text blocks only', async () => {
  seen.length = 0;
  const out = await runTask(llmFor('anthropic'), 'explain', { text: 'meticulous' });
  assert.equal(out.headline, 'very careful');
  const { path, headers, body } = seen[0];
  assert.equal(path, '/v1/messages');
  assert.equal(headers['anthropic-version'], '2026-10-21');
  assert.equal(headers['x-api-key'], 'test-key');
  assert.equal(body.model, 'test-model');
  assert.equal(body.output_config.effort, 'low');
  assert.equal(body.output_config.format.type, 'json_schema');
  assert.equal(body.output_config.format.schema.additionalProperties, false);
  assert.equal('temperature' in body, false);
  assert.equal(body.messages[0].role, 'user');
});

test('anthropic: LLM_EFFORT=off and LLM_JSON_MODE=0 remove output_config', async () => {
  seen.length = 0;
  await runTask(llmFor('anthropic', { LLM_EFFORT: 'off', LLM_JSON_MODE: '0' }), 'explain', { text: 'x' });
  assert.equal('output_config' in seen[0].body, false);
});

test('openai-compatible: bearer auth, max_tokens, no response_format by default', async () => {
  seen.length = 0;
  const out = await runTask(llmFor('openai-compatible'), 'explain', { text: 'meticulous' });
  assert.equal(out.type, 'word');
  const { path, headers, body } = seen[0];
  assert.equal(path, '/chat/completions');
  assert.equal(headers.authorization, 'Bearer test-key');
  assert.equal(body.max_tokens, 1500);
  assert.equal('response_format' in body, false);
  assert.equal(body.messages[0].role, 'system');
});

test('gemini: key header, JSON mime type, systemInstruction', async () => {
  seen.length = 0;
  const out = await runTask(llmFor('gemini', { LLM_MODEL: 'models/test-model' }), 'explain', { text: 'meticulous' });
  assert.equal(out.headline, 'very careful');
  const { path, headers, body } = seen[0];
  assert.equal(path, '/models/test-model:generateContent');
  assert.equal(headers['x-goog-api-key'], 'test-key');
  assert.equal(body.generationConfig.responseMimeType, 'application/json');
  assert.ok(body.systemInstruction.parts[0].text.includes('reading tutor'));
});

test('retries an overloaded provider, then succeeds', async () => {
  seen.length = 0;
  script = [[529, { error: { message: 'overloaded' } }]];
  const out = await runTask(llmFor('anthropic'), 'explain', { text: 'x' });
  assert.equal(out.headline, 'very careful');
  assert.equal(seen.length, 2);
});

test('does not retry a rejected key, and says what to fix', async () => {
  seen.length = 0;
  script = [[401, { error: { message: 'invalid x-api-key' } }]];
  await assert.rejects(runTask(llmFor('anthropic'), 'explain', { text: 'x' }), (e) => e.code === 'llm_auth' && e.status === 502);
  assert.equal(seen.length, 1);
});

test('a missing model is reported before any call', async () => {
  const llm = createLLM({ LLM_PROVIDER: 'anthropic', LLM_API_KEY: 'k' });
  assert.equal(llm.ready, false);
  await assert.rejects(llm.complete({}), (e) => e.code === 'llm_config');
});

test('a reply that is not JSON degrades to raw text instead of failing', async () => {
  script = [[200, { choices: [{ message: { content: 'Meticulous means very careful.' } }] }]];
  const out = await runTask(llmFor('openai-compatible'), 'explain', { text: 'meticulous' });
  assert.equal(out._degraded, true);
  assert.equal(out.body, 'Meticulous means very careful.');
});
