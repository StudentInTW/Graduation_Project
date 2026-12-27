// One small interface over several LLM providers: complete({ system, prompt, schema, maxTokens, effort, onUsage, signal }) → text.
// Nothing else in the server knows which provider is in use. Configure it in server/.env.
import { strictSchema } from '../lib/json.js';
import { mockComplete } from './mock.js';

export class LLMError extends Error {
  constructor(status, code, message, { retryable = false, retryAfterMs, param } = {}) {
    super(message);
    this.status = status;
    this.code = code;
    this.retryable = retryable;
    this.retryAfterMs = retryAfterMs;
    this.param = param;
  }
}

const RETRYABLE_STATUS = new Set([408, 409, 425, 429, 500, 502, 503, 504, 529]);
const BASES = { openai: 'https://api.openai.com/v1', anthropic: 'https://api.anthropic.com', gemini: 'https://generativelanguage.googleapis.com/v1beta' };
const ANTHROPIC_VERSION = '2026-10-21';
const isLocal = (url) => /^https?:\/\/(localhost|127\.0\.0\.1)/.test(url || '');
const trimSlash = (s) => s.replace(/\/+$/, '');
// Provider messages end up in logs and in the panel; never let them carry a key, even a masked one.
const redact = (s) => String(s).replace(/\b(sk-[\w*-]{6,}|AIza[\w-]{20,})/g, '[key]');
const truncated = (reasoning) =>
  new LLMError(502, 'llm_truncated', `The answer was cut off at the token limit${reasoning ? ` (${reasoning} tokens went to reasoning)` : ''}. Set LLM_EFFORT=low (or lower) in server/.env, or raise maxTokens for this task in server/tasks.js.`);

export function createLLM(env = process.env) {
  const provider = (env.LLM_PROVIDER || 'mock').trim().toLowerCase();
  const usage = { calls: 0, input: 0, output: 0 };
  if (provider === 'mock') return { provider, model: 'mock', ready: true, problem: null, usage, complete: mockComplete, listModels: async () => ['mock'] };

  const adapters = { openai, 'openai-compatible': openai, anthropic, gemini };
  const adapter = adapters[provider];
  const config = {
    provider,
    model: (env.LLM_MODEL || '').trim(),
    key: (env.LLM_API_KEY || '').trim(),
    base: trimSlash((env.LLM_BASE_URL || '').trim()),
    jsonMode: (env.LLM_JSON_MODE || '').trim(),
    turnedDown: new Map(), // model → optional parameters it refused (sent once, never again)
  };
  // Empty = each task's own effort; "off" = never send one; anything else = this value for every task.
  const effortSetting = (env.LLM_EFFORT || '').trim().toLowerCase();
  const setupProblem = !adapter
    ? `Unknown LLM_PROVIDER "${provider}" (use mock, openai, openai-compatible, anthropic or gemini)`
    : !config.key && !isLocal(config.base)
      ? 'LLM_API_KEY is empty'
      : provider === 'openai-compatible' && !config.base
        ? 'LLM_BASE_URL is required for openai-compatible'
        : null;
  const problem = setupProblem || (config.model ? null : 'LLM_MODEL is empty');
  const timeoutMs = Number(env.LLM_TIMEOUT_MS) || 45_000;

  return {
    provider,
    model: config.model || '(not set)',
    ready: !problem,
    problem,
    usage,
    async complete(req) {
      if (problem) throw new LLMError(503, 'llm_config', `${problem}. Edit server/.env and restart the server.`);
      const effort = effortSetting === 'off' ? undefined : effortSetting || req.effort;
      const out = await withRetry((signal) => adapter({ ...req, ...config, effort, signal }), { timeoutMs, outer: req.signal });
      usage.calls++;
      usage.input += out.usage.input;
      usage.output += out.usage.output;
      req.onUsage?.(out.usage);
      return out.text;
    },
    // The model IDs this key can use. Listing is free; it needs a key but no model.
    async listModels() {
      if (setupProblem) throw new LLMError(503, 'llm_config', setupProblem);
      const signal = AbortSignal.timeout(timeoutMs);
      if (provider === 'anthropic') {
        const data = await request(`${config.base || BASES.anthropic}/v1/models?limit=1000`, { 'x-api-key': config.key, 'anthropic-version': ANTHROPIC_VERSION }, undefined, signal);
        return (data?.data || []).map((m) => m.id);
      }
      if (provider === 'gemini') {
        const data = await request(`${config.base || BASES.gemini}/models?pageSize=1000`, { 'x-goog-api-key': config.key }, undefined, signal);
        return (data?.models || []).filter((m) => m.supportedGenerationMethods?.includes('generateContent')).map((m) => m.name.replace(/^models\//, ''));
      }
      const data = await request(`${config.base || BASES.openai}/models`, config.key ? { authorization: `Bearer ${config.key}` } : {}, undefined, signal);
      return (data?.data || []).map((m) => m.id);
    },
  };
}

// Retries live in this one layer only: limited, exponential backoff with jitter,
// Retry-After honoured, and never for errors that will fail again (auth, bad request, no credit).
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

/** GET when body is undefined, otherwise POST JSON. Errors become LLMError with a code the panel can explain. */
async function request(url, headers, body, signal) {
  const init = body === undefined ? { headers, signal } : { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body), signal };
  const res = await fetch(url, init);
  const text = await res.text();
  let data = null;
  try {
    data = JSON.parse(text);
  } catch {}
  if (res.ok) return data;
  const err = data?.error && typeof data.error === 'object' ? data.error : {};
  const detail = redact(err.message || data?.message || text.slice(0, 200) || res.statusText);
  // Out of credit or over a spend limit: OpenAI says so in error.type / error.code, Anthropic in the message.
  const billing = /quota|spend_limit|credit_balance/i.test(`${err.type} ${err.code}`) || /credit balance is too low/i.test(detail);
  const code = billing
    ? 'llm_quota'
    : res.status === 401 || res.status === 403
      ? 'llm_auth'
      : res.status === 404
        ? 'llm_model'
        : res.status === 429
          ? 'llm_rate_limit'
          : res.status >= 500
            ? 'llm_unavailable'
            : 'llm_bad_request';
  const retryAfter = Number(res.headers.get('retry-after'));
  throw new LLMError(billing ? 402 : res.status === 429 ? 429 : 502, code, `Provider answered ${res.status}: ${detail}`, {
    retryable: !billing && RETRYABLE_STATUS.has(res.status),
    retryAfterMs: retryAfter > 0 ? retryAfter * 1000 : undefined,
    param: typeof err.param === 'string' ? err.param : undefined,
  });
}

// Non-reasoning OpenAI families: never send them reasoning_effort.
const NON_REASONING = /^(gpt-3|gpt-4|chatgpt)|-chat\b/i;
const OPTIONAL = ['reasoning_effort', 'response_format'];

// OpenAI Chat Completions, and the many services that copy it (OpenRouter, Groq, DeepSeek, Ollama, LM Studio ...).
async function openai({ provider, model, key, base, jsonMode, turnedDown, system, prompt, schema, maxTokens, effort, signal }) {
  const official = provider === 'openai';
  const body = { model, messages: [{ role: 'system', content: system }, { role: 'user', content: prompt }] };
  // Reasoning tokens count against max_completion_tokens, so the task limits leave room for them.
  body[official ? 'max_completion_tokens' : 'max_tokens'] = maxTokens;
  if (official && effort && !NON_REASONING.test(model)) body.reasoning_effort = effort;
  // Official OpenAI gets the exact schema (structured outputs), so the model cannot rename keys;
  // look-alike services get plain JSON mode, which more of them support.
  if (schema && (jsonMode ? jsonMode === '1' : official)) {
    body.response_format = official
      ? { type: 'json_schema', json_schema: { name: 'reply', strict: true, schema: strictSchema(schema) } }
      : { type: 'json_object' };
  }
  const refused = turnedDown.get(model) ?? new Set();
  for (const p of refused) delete body[p];
  const url = `${base || BASES.openai}/chat/completions`;
  const headers = key ? { authorization: `Bearer ${key}` } : {};
  let data;
  for (;;) {
    try {
      data = await request(url, headers, body, signal);
      break;
    } catch (e) {
      // A model that refuses an optional parameter gets the request again without it, and never sees it again.
      const p = e.code === 'llm_bad_request' && OPTIONAL.find((k) => k in body && (e.param === k || e.message.includes(k)));
      if (!p) throw e;
      turnedDown.set(model, refused.add(p));
      delete body[p];
    }
  }
  const choice = data?.choices?.[0];
  if (choice?.finish_reason === 'length') throw truncated(data?.usage?.completion_tokens_details?.reasoning_tokens);
  return { text: choice?.message?.content ?? '', usage: { input: data?.usage?.prompt_tokens || 0, output: data?.usage?.completion_tokens || 0 } };
}

// Anthropic Messages API, version 2026-10-21 (no temperature/top_p/top_k; JSON via output_config.format).
async function anthropic({ model, key, base, jsonMode, system, prompt, schema, maxTokens, effort, signal }) {
  const body = { model, max_tokens: maxTokens, system, messages: [{ role: 'user', content: prompt }] };
  const outputConfig = {};
  if (effort) outputConfig.effort = effort;
  if (schema && jsonMode !== '0') outputConfig.format = { type: 'json_schema', schema: strictSchema(schema) };
  if (Object.keys(outputConfig).length) body.output_config = outputConfig;
  const data = await request(`${base || BASES.anthropic}/v1/messages`, { 'x-api-key': key, 'anthropic-version': ANTHROPIC_VERSION }, body, signal);
  if (data?.stop_reason === 'max_tokens') throw truncated();
  const u = data?.usage || {};
  return {
    text: (data?.content || []).filter((b) => b.type === 'text').map((b) => b.text).join(''),
    usage: { input: (u.input_tokens || 0) + (u.cache_creation_input_tokens || 0) + (u.cache_read_input_tokens || 0), output: u.output_tokens || 0 },
  };
}

// Google Gemini generateContent.
async function gemini({ model, key, base, jsonMode, system, prompt, schema, maxTokens, signal }) {
  const generationConfig = { maxOutputTokens: maxTokens };
  if (schema && jsonMode !== '0') generationConfig.responseMimeType = 'application/json';
  const body = { systemInstruction: { parts: [{ text: system }] }, contents: [{ role: 'user', parts: [{ text: prompt }] }], generationConfig };
  const data = await request(`${base || BASES.gemini}/models/${model.replace(/^models\//, '')}:generateContent`, { 'x-goog-api-key': key }, body, signal);
  const candidate = data?.candidates?.[0];
  const m = data?.usageMetadata || {};
  if (candidate?.finishReason === 'MAX_TOKENS') throw truncated(m.thoughtsTokenCount);
  return {
    text: (candidate?.content?.parts || []).map((p) => p.text || '').join(''),
    usage: { input: m.promptTokenCount || 0, output: (m.candidatesTokenCount || 0) + (m.thoughtsTokenCount || 0) },
  };
}
