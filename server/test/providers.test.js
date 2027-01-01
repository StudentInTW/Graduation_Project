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
  path.endsWith('/models')
    ? path === '/v1/models'
      ? { data: [{ id: 'claude-test' }] }
      : { data: [{ id: 'test-model' }, { id: 'gpt-test-mini' }], models: [{ name: 'models/gemini-test', supportedGenerationMethods: ['generateContent'] }, { name: 'models/embed-test', supportedGenerationMethods: ['embedContent'] }] }
    : path.endsWith('/v1/messages')
    ? { content: [{ type: 'thinking', thinking: '...' }, { type: 'text', text: answer }], stop_reason: 'end_turn' }
    : path.endsWith(':generateContent')
      ? { candidates: [{ content: { parts: [{ text: answer }] } }] }
      : { choices: [{ message: { content: answer } }] };

before(async () => {
  fake = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => (raw += c));
    req.on('end', () => {
      const path = req.url.split('?')[0];
      seen.push({ path, method: req.method, headers: req.headers, body: raw ? JSON.parse(raw) : null });
      const [status, body] = script.shift() || [200, success(path)];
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
  assert.equal(body.max_tokens, 2000);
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

test('openai: max_completion_tokens, JSON mode, and reasoning effort only for reasoning models', async () => {
  seen.length = 0;
  await runTask(llmFor('openai', { LLM_MODEL: 'gpt-5-mini' }), 'explain', { text: 'meticulous' });
  await runTask(llmFor('openai', { LLM_MODEL: 'gpt-4.1-mini' }), 'explain', { text: 'meticulous' });
  await runTask(llmFor('openai', { LLM_MODEL: 'gpt-5-nano', LLM_EFFORT: 'minimal' }), 'recap', { pages: [{ gist: 'A ball is planned.' }] });
  const [reasoning, plain, override] = seen.map((r) => r.body);
  assert.equal(seen[0].path, '/chat/completions');
  assert.equal(reasoning.max_completion_tokens, 2000);
  assert.equal('max_tokens' in reasoning, false);
  assert.equal(reasoning.response_format.type, 'json_schema');
  assert.equal(reasoning.response_format.json_schema.strict, true);
  assert.deepEqual(reasoning.response_format.json_schema.schema.required, ['type', 'headline', 'body', 'examples', 'related', 'ipa']);
  assert.deepEqual(override.response_format.json_schema.schema.properties.questions.items.required, ['q', 'a']);
  assert.equal(reasoning.reasoning_effort, 'low');
  assert.equal('temperature' in reasoning, false);
  assert.equal('reasoning_effort' in plain, false);
  assert.equal(override.reasoning_effort, 'minimal');
});

test('openai: a model that refuses an optional parameter is asked again without it, once', async () => {
  seen.length = 0;
  script = [[400, { error: { message: "Unsupported parameter: 'reasoning_effort' is not supported with this model.", param: 'reasoning_effort' } }]];
  const llm = llmFor('openai', { LLM_MODEL: 'o9-new' });
  const out = await runTask(llm, 'explain', { text: 'x' });
  assert.equal(out.headline, 'very careful');
  await runTask(llm, 'explain', { text: 'y' });
  assert.deepEqual(seen.map((r) => 'reasoning_effort' in r.body), [true, false, false]);
});

test('no credit left: not retried, and said plainly', async () => {
  seen.length = 0;
  script = [[429, { error: { message: 'You exceeded your current quota, please check your plan and billing details.', type: 'insufficient_quota', code: 'insufficient_quota' } }]];
  await assert.rejects(runTask(llmFor('openai'), 'explain', { text: 'x' }), (e) => e.code === 'llm_quota' && e.status === 402);
  assert.equal(seen.length, 1);
  script = [[400, { type: 'error', error: { type: 'invalid_request_error', message: 'Your credit balance is too low to access the Anthropic API.' } }]];
  await assert.rejects(runTask(llmFor('anthropic'), 'explain', { text: 'x' }), (e) => e.code === 'llm_quota');
});

test('an answer cut off at the token limit is an error, not an empty card', async () => {
  script = [[200, { choices: [{ message: { content: '' }, finish_reason: 'length' }], usage: { completion_tokens: 2000, completion_tokens_details: { reasoning_tokens: 2000 } } }]];
  await assert.rejects(runTask(llmFor('openai', { LLM_MODEL: 'gpt-5-mini' }), 'explain', { text: 'x' }), (e) => e.code === 'llm_truncated' && /2000 tokens went to reasoning/.test(e.message));
});

test('token usage is counted per call and in total', async () => {
  script = [[200, { choices: [{ message: { content: answer }, finish_reason: 'stop' }], usage: { prompt_tokens: 120, completion_tokens: 30 } }]];
  const llm = llmFor('openai');
  const seenUsage = [];
  await runTask(llm, 'explain', { text: 'x' }, { onUsage: (u) => seenUsage.push(u) });
  await runTask(llm, 'explain', { text: 'y' });
  assert.deepEqual(seenUsage, [{ input: 120, output: 30 }]);
  assert.deepEqual(llm.usage, { calls: 2, input: 120, output: 30 });
  script = [[200, { content: [{ type: 'text', text: answer }], stop_reason: 'end_turn', usage: { input_tokens: 100, cache_read_input_tokens: 20, output_tokens: 40 } }]];
  const claude = llmFor('anthropic');
  await runTask(claude, 'explain', { text: 'x' });
  assert.deepEqual(claude.usage, { calls: 1, input: 120, output: 40 });
});

test('model lists work without a model set, and keys never reach error messages', async () => {
  assert.deepEqual(await llmFor('openai', { LLM_MODEL: '' }).listModels(), ['test-model', 'gpt-test-mini']);
  assert.deepEqual(await llmFor('anthropic').listModels(), ['claude-test']);
  assert.deepEqual(await llmFor('gemini').listModels(), ['gemini-test']);
  assert.equal(seen.at(-1).method, 'GET');
  script = [[401, { error: { message: 'Incorrect API key provided: sk-proj-****************abcd. You can find your API key at https://platform.openai.com/account/api-keys.' } }]];
  await assert.rejects(llmFor('openai').listModels(), (e) => e.code === 'llm_auth' && !e.message.includes('abcd') && e.message.includes('[key]'));
});
