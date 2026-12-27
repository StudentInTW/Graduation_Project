// One small interface over several LLM providers: complete({ system, prompt, schema, maxTokens, effort, signal }) → text.
// Nothing else in the server knows which provider is in use. Configure it in server/.env.
import { strictSchema } from '../lib/json.js';
import { mockComplete } from './mock.js';

export class LLMError extends Error {
  constructor(status, code, message, { retryable = false, retryAfterMs } = {}) {
    super(message);
    this.status = status;
    this.code = code;
    this.retryable = retryable;
    this.retryAfterMs = retryAfterMs;
  }
}

const RETRYABLE_STATUS = new Set([408, 409, 425, 429, 500, 502, 503, 504, 529]);
const isLocal = (url) => /^https?:\/\/(localhost|127\.0\.0\.1)/.test(url || '');
const trimSlash = (s) => s.replace(/\/+$/, '');

export function createLLM(env = process.env) {
  const provider = (env.LLM_PROVIDER || 'mock').trim().toLowerCase();
  if (provider === 'mock') return { provider, model: 'mock', ready: true, problem: null, complete: mockComplete };

  const adapters = { openai, 'openai-compatible': openai, anthropic, gemini };
  const adapter = adapters[provider];
  const config = {
    provider,
    model: (env.LLM_MODEL || '').trim(),
    key: (env.LLM_API_KEY || '').trim(),
    base: (env.LLM_BASE_URL || '').trim(),
    jsonMode: (env.LLM_JSON_MODE || '').trim(),
    effortOff: (env.LLM_EFFORT || '').trim().toLowerCase() === 'off',
  };
  const problem = !adapter
    ? `Unknown LLM_PROVIDER "${provider}" (use mock, openai, openai-compatible, anthropic or gemini)`
    : !config.model
      ? 'LLM_MODEL is empty'
      : !config.key && !isLocal(config.base)
        ? 'LLM_API_KEY is empty'
        : provider === 'openai-compatible' && !config.base
          ? 'LLM_BASE_URL is required for openai-compatible'
          : null;
  const timeoutMs = Number(env.LLM_TIMEOUT_MS) || 45_000;

  return {
    provider,
    model: config.model || '(not set)',
    ready: !problem,
    problem,
    async complete(req) {
      if (problem) throw new LLMError(503, 'llm_config', `${problem}. Edit server/.env and restart the server.`);
      return withRetry((signal) => adapter({ ...req, ...config, signal }), { timeoutMs, outer: req.signal });
    },
  };
}

// Retries live in this one layer only: limited, exponential backoff with jitter,
// Retry-After honoured, and never for errors that will fail again (auth, bad request).
async function withRetry(call, { timeoutMs, outer, attempts = 3 }) {
  for (let n = 0; ; n++) {
    const ctl = new AbortController();
    const forward = () => ctl.abort(new LLMError(499, 'client_closed', 'Request cancelled'));
    outer?.addEventListener('abort', forward, { once: true });
    const timer = setTimeout(() => ctl.abort(new LLMError(504, 'llm_timeout', 'The model took too long to answer')), timeoutMs);
    try {
      return await call(ctl.signal);
    } catch (err) {
      const e = err instanceof LLMError ? err : ctl.signal.aborted ? ctl.signal.reason : new LLMError(502, 'llm_unreachable', `Could not reach the provider: ${err.message}`, { retryable: true });
      if (!e.retryable || n >= attempts - 1 || outer?.aborted) throw e;
      const wait = Math.min(e.retryAfterMs ?? 600 * 2 ** n, 10_000) * (0.8 + Math.random() * 0.4);
      await new Promise((r) => setTimeout(r, wait));
    } finally {
      clearTimeout(timer);
      outer?.removeEventListener('abort', forward);
    }
  }
}

async function postJSON(url, headers, body, signal) {
  const res = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body), signal });
  const text = await res.text();
  let data = null;
  try {
    data = JSON.parse(text);
  } catch {}
  if (res.ok) return data;
  const detail = data?.error?.message || data?.message || text.slice(0, 200) || res.statusText;
  const code =
    res.status === 401 || res.status === 403 ? 'llm_auth' : res.status === 404 ? 'llm_model' : res.status === 429 ? 'llm_rate_limit' : res.status >= 500 ? 'llm_unavailable' : 'llm_bad_request';
  const retryAfter = Number(res.headers.get('retry-after'));
  throw new LLMError(res.status === 429 ? 429 : 502, code, `Provider answered ${res.status}: ${detail}`, {
    retryable: RETRYABLE_STATUS.has(res.status),
    retryAfterMs: retryAfter > 0 ? retryAfter * 1000 : undefined,
  });
}

// OpenAI Chat Completions, and the many services that copy it (OpenRouter, Groq, DeepSeek, Ollama, LM Studio ...).
async function openai({ provider, model, key, base, jsonMode, system, prompt, schema, maxTokens, signal }) {
  const official = provider === 'openai' && !base;
  const body = { model, messages: [{ role: 'system', content: system }, { role: 'user', content: prompt }] };
  body[official ? 'max_completion_tokens' : 'max_tokens'] = maxTokens;
  const wantJson = jsonMode ? jsonMode === '1' : official;
  if (schema && wantJson) body.response_format = { type: 'json_object' };
  const data = await postJSON(`${trimSlash(base || 'https://api.openai.com/v1')}/chat/completions`, key ? { authorization: `Bearer ${key}` } : {}, body, signal);
  return data?.choices?.[0]?.message?.content ?? '';
}

// Anthropic Messages API, version 2026-10-21 (no temperature/top_p/top_k; JSON via output_config.format).
async function anthropic({ model, key, base, jsonMode, effortOff, system, prompt, schema, maxTokens, effort, signal }) {
  const body = { model, max_tokens: maxTokens, system, messages: [{ role: 'user', content: prompt }] };
  const outputConfig = {};
  if (effort && !effortOff) outputConfig.effort = effort;
  if (schema && jsonMode !== '0') outputConfig.format = { type: 'json_schema', schema: strictSchema(schema) };
  if (Object.keys(outputConfig).length) body.output_config = outputConfig;
  const data = await postJSON(`${trimSlash(base || 'https://api.anthropic.com')}/v1/messages`, { 'x-api-key': key, 'anthropic-version': '2026-10-21' }, body, signal);
  if (data?.stop_reason === 'max_tokens') throw new LLMError(502, 'llm_truncated', 'The answer was cut off at max tokens; raise maxTokens for this task in server/tasks.js');
  return (data?.content || []).filter((b) => b.type === 'text').map((b) => b.text).join('');
}

// Google Gemini generateContent.
async function gemini({ model, key, base, jsonMode, system, prompt, schema, maxTokens, signal }) {
  const generationConfig = { maxOutputTokens: maxTokens };
  if (schema && jsonMode !== '0') generationConfig.responseMimeType = 'application/json';
  const body = { systemInstruction: { parts: [{ text: system }] }, contents: [{ role: 'user', parts: [{ text: prompt }] }], generationConfig };
  const url = `${trimSlash(base || 'https://generativelanguage.googleapis.com/v1beta')}/models/${model.replace(/^models\//, '')}:generateContent`;
  const data = await postJSON(url, { 'x-goog-api-key': key }, body, signal);
  return (data?.candidates?.[0]?.content?.parts || []).map((p) => p.text || '').join('');
}
