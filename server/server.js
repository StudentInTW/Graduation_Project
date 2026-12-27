// Local LLM proxy for the Contextual Learning Extension.
// Plain Node (>= 20.12), no dependencies. Listens on 127.0.0.1 only and answers only the extension.
import http from 'node:http';
import { existsSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createLLM } from './llm/providers.js';
import { runTask } from './tasks.js';

const ENV_FILE = fileURLToPath(new URL('.env', import.meta.url));
if (existsSync(ENV_FILE)) process.loadEnvFile(ENV_FILE);

export const VERSION = '2.0.0';
const ROUTES = {
  '/api/explain': 'explain',
  '/api/expand': 'expand',
  '/api/ask': 'ask',
  '/api/digest': 'digest',
  '/api/recap': 'recap',
  '/api/recall': 'recall',
};

export function createServer(env = process.env) {
  const llm = createLLM(env);
  const allowList = new Set((env.ALLOWED_ORIGINS || '').split(',').map((s) => s.trim()).filter(Boolean));
  const allowCall = rateLimiter(Number(env.LLM_MAX_CALLS_PER_MIN) || 60);
  const cache = lru(300);

  // Websites you visit must not be able to spend your API credits through this server.
  // Default: any Chrome extension on this computer. ALLOWED_ORIGINS=chrome-extension://<id> allows only yours.
  const originOk = (o) => !o || (allowList.size ? allowList.has(o) : o.startsWith('chrome-extension://'));
  // A DNS-rebinding page reaches 127.0.0.1 under its own host name; answer only to local names.
  const hostOk = (h) => /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/i.test(h || '');

  // One bad request must never take the server down.
  const server = http.createServer((req, res) =>
    handle(req, res).catch((e) => {
      console.error(`✗ ${req.method} ${req.url}: ${e.message}`);
      if (res.writableEnded) return;
      if (!res.headersSent) res.writeHead(500, { 'content-type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ error: { code: 'server_error', message: 'Unexpected server error.' } }));
    }),
  );

  async function handle(req, res) {
    const started = Date.now();
    const origin = req.headers.origin;
    const { pathname } = new URL(req.url, 'http://localhost');
    let note = ''; // what this request cost, for the log
    const send = (status, data) => {
      if (res.writableEnded || res.destroyed) return;
      const headers = { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' };
      if (origin && originOk(origin)) Object.assign(headers, cors(origin));
      res.writeHead(status, headers);
      res.end(JSON.stringify(data));
      if (env.LOG !== 'off') console.log(`${new Date().toTimeString().slice(0, 8)} ${req.method} ${pathname} ${status} ${Date.now() - started}ms${note}`);
    };
    const fail = (status, code, message) => send(status, { error: { code, message } });

    if (!hostOk(req.headers.host)) return fail(403, 'forbidden_host', 'This server only answers on localhost.');
    if (!originOk(origin)) return fail(403, 'forbidden_origin', 'This server only answers the extension.');
    if (req.method === 'OPTIONS') {
      res.writeHead(204, origin ? cors(origin) : {});
      return res.end();
    }
    if (req.method === 'GET' && pathname === '/api/health') {
      return send(200, { ok: llm.ready, provider: llm.provider, model: llm.model, problem: llm.problem, version: VERSION });
    }
    const task = req.method === 'POST' ? ROUTES[pathname] : null;
    if (!task) return fail(404, 'not_found', `No endpoint ${req.method} ${pathname}`);

    // If the extension gives up (new selection, panel closed), stop paying for the answer.
    const ctl = new AbortController();
    res.on('close', () => {
      if (!res.writableEnded) ctl.abort();
    });

    try {
      const body = await readJson(req, 300_000);
      const key = `${task}:${JSON.stringify(body)}`;
      const cached = cache.get(key);
      if (cached) {
        note = ' · cached';
        return send(200, cached);
      }
      if (!allowCall()) return fail(429, 'rate_limited', 'Too many requests in the last minute. Wait a moment.');
      const onUsage = (u) => (note = ` · ${u.input} in + ${u.output} out tokens`);
      const result = await runTask(llm, task, body, { signal: ctl.signal, onUsage });
      if (!result._degraded) cache.set(key, result);
      send(200, result);
    } catch (e) {
      if (ctl.signal.aborted) return;
      const status = e.status || 500;
      if (status >= 500) console.error(`✗ ${task}: ${e.code || ''} ${e.message}`);
      fail(status, e.code || 'server_error', status === 500 && !e.code ? 'Unexpected server error (see the server window).' : e.message);
    }
  }
  return { server, llm };
}

function cors(origin) {
  return {
    'access-control-allow-origin': origin,
    'access-control-allow-methods': 'GET, POST, OPTIONS',
    'access-control-allow-headers': 'content-type',
    vary: 'Origin',
  };
}

function readJson(req, limit) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > limit) {
        reject(Object.assign(new Error('Request body too large'), { status: 413, code: 'too_large' }));
        req.destroy();
      } else chunks.push(c);
    });
    req.on('end', () => {
      try {
        resolve(chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {});
      } catch {
        reject(Object.assign(new Error('Body must be JSON'), { status: 400, code: 'bad_json' }));
      }
    });
    req.on('error', reject);
  });
}

// Caps model calls per minute, so a runaway loop cannot drain your credits.
function rateLimiter(maxPerMinute) {
  const stamps = [];
  return () => {
    const now = Date.now();
    while (stamps.length && now - stamps[0] > 60_000) stamps.shift();
    if (stamps.length >= maxPerMinute) return false;
    stamps.push(now);
    return true;
  };
}

function lru(max) {
  const map = new Map();
  return {
    get(k) {
      if (!map.has(k)) return undefined;
      const v = map.get(k);
      map.delete(k);
      map.set(k, v);
      return v;
    },
    set(k, v) {
      map.set(k, v);
      if (map.size > max) map.delete(map.keys().next().value);
    },
  };
}

if (import.meta.url === pathToFileURL(process.argv[1] || '').href) {
  const port = Number(process.env.PORT) || 3000;
  const { server, llm } = createServer();
  server.listen(port, '127.0.0.1', () => {
    console.log(`Reading Helper server ${VERSION} → http://localhost:${port}`);
    console.log(`LLM: ${llm.provider} · ${llm.model}${llm.ready ? '' : `\n⚠  ${llm.problem}. Edit server/.env and restart.`}`);
    if (llm.provider === 'mock') console.log('Mock mode: answers are canned. Set LLM_PROVIDER in server/.env for a real model.');
    else if (!process.env.ALLOWED_ORIGINS) console.log('Tip: any Chrome extension on this computer can use this server. To allow only this one, set ALLOWED_ORIGINS=chrome-extension://<id> (the id is on chrome://extensions).');
  });
}
