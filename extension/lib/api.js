// Talks to the local server (server/). No retries here: the server retries the model once, in one place.
import { getSettings } from './store.js';

export class ApiError extends Error {
  constructor(code, message, status = 0) {
    super(message);
    this.code = code;
    this.status = status;
  }
}

/** POST body to path (GET when body is undefined). Cancels on signal or after `timeout` ms. */
export async function api(path, body, { signal, timeout = 40_000 } = {}) {
  const { serverUrl } = await getSettings();
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(new ApiError('timeout', 'The model is taking too long. Try again.')), timeout);
  const cancel = () => ctl.abort(new ApiError('aborted', 'Cancelled'));
  signal?.addEventListener('abort', cancel, { once: true });
  try {
    const init = body === undefined ? { signal: ctl.signal } : { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), signal: ctl.signal };
    const res = await fetch(serverUrl.replace(/\/+$/, '') + path, init);
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new ApiError(data?.error?.code || `http_${res.status}`, data?.error?.message || res.statusText, res.status);
    return data;
  } catch (e) {
    if (e instanceof ApiError) throw e;
    if (ctl.signal.aborted) throw ctl.signal.reason;
    throw new ApiError('offline', 'The local server is not running.');
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', cancel);
  }
}

export const health = () => api('/api/health', undefined, { timeout: 4000 });

/** One sentence the reader can act on. */
export function friendly(e) {
  switch (e?.code) {
    case 'offline':
      return 'The local server is not running. Start it with “npm start” in the server folder.';
    case 'llm_auth':
      return 'The model provider rejected the API key. Check LLM_API_KEY in server/.env.';
    case 'llm_model':
      return 'The provider does not know this model. Check LLM_MODEL in server/.env.';
    case 'llm_quota':
      return 'Your API credit is used up (or a spend limit was hit). Add credit, then try again.';
    case 'llm_truncated':
      return 'The answer was cut off. Set LLM_EFFORT=low in server/.env and restart the server.';
    case 'llm_rate_limit':
    case 'rate_limited':
      return 'Too many requests right now. Wait a minute and try again.';
    case 'timeout':
    case 'llm_timeout':
      return 'The model is taking too long. Try again.';
    case 'forbidden_origin':
      return 'The server refused this extension. Check ALLOWED_ORIGINS in server/.env.';
    default:
      return e?.message || 'Something went wrong.';
  }
}
