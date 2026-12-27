// End-to-end check: a real Chrome with the unpacked extension, the server in mock mode (no model, no key),
// a page that copies archive.org's BookReader markup, and a small generated PDF for the helper's PDF reader.
//
//   node tools/e2e/run.mjs      → PASS/FAIL per step; screenshots in tools/e2e/out/
//
// Needs a Chrome that still accepts --load-extension (Chrome ≤ 136, Chromium or Chrome for Testing);
// CHROME=<path to chrome.exe> picks one. Port 3000 must be free: it is the extension's default server URL.
// In Chrome the side panel sits beside the tab; here it is opened as a second tab of the same window.
import { spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer } from '../../server/server.js';

const here = dirname(fileURLToPath(import.meta.url));
const EXT = resolve(here, '../../extension');
const OUT = join(here, 'out');
const CHROME = process.env.CHROME || 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const API_PORT = 3000;
const PAGE_PORT = 8765;
const CDP_PORT = 9333;
const BOOK_URL = `http://127.0.0.1:${PAGE_PORT}/details/prideprejudice00aust/page/n0/mode/2up`;
const PANEL_SIZE = { width: 360, height: 820 };
const LIB_SIZE = { width: 1280, height: 860 };

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const results = [];
const errors = [];

function check(name, ok, detail = '') {
  results.push({ name, ok: Boolean(ok) });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  (${detail})` : ''}`);
}

async function step(name, fn) {
  try {
    await fn();
  } catch (e) {
    check(name, false, String(e.message).split('\n')[0]);
  }
}

async function until(fn, what, timeout = 10_000) {
  const end = Date.now() + timeout;
  while (Date.now() < end) {
    const v = await fn().catch(() => null);
    if (v) return v;
    await sleep(150);
  }
  throw new Error(`timed out waiting for ${what}`);
}

// ---------- Servers ----------

let api = null;
const startApi = () =>
  new Promise((ok, fail) => {
    ({ server: api } = createServer({ LLM_PROVIDER: 'mock', LOG: 'off' }));
    api.once('error', fail).listen(API_PORT, '127.0.0.1', ok);
  });
const stopApi = () =>
  new Promise((ok) => {
    api.closeAllConnections?.();
    api.close(() => ok());
  });

const fixture = readFileSync(join(here, 'fixture.html'));
const PDF_TEXT = [
  [
    'It is a truth universally acknowledged, that a single man',
    'in possession of a good fortune, must be in want of a wife.',
    'However little known the feelings or views of such a man',
    'may be on his first entering a neighbourhood, this truth is',
    'so well fixed in the minds of the surrounding families.',
  ],
  ['My dear Mr. Bennet, said his lady to him one day,', 'have you heard that Netherfield Park is let at last?', 'Mr. Bennet replied that he had not.'],
  ['But it is, returned she; for Mrs. Long has just been here,', 'and she told me all about it.'],
];
const pdf = makePdf('The Reading Test', PDF_TEXT);
const pages = http.createServer((req, res) => {
  if (req.url.startsWith('/doc/')) {
    res.writeHead(200, { 'content-type': 'application/pdf', 'access-control-allow-origin': '*' });
    return res.end(pdf);
  }
  res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
  res.end(fixture);
});

// A minimal text PDF: one Times-Roman line per string, pages of US Letter size, a /Title in the info dictionary.
function makePdf(title, pageLines) {
  const esc = (s) => s.replace(/[\\()]/g, '\\$&');
  const objects = ['<< /Type /Catalog /Pages 2 0 R >>', null, '<< /Type /Font /Subtype /Type1 /BaseFont /Times-Roman >>', `<< /Title (${esc(title)}) >>`];
  const kids = [];
  for (const lines of pageLines) {
    const stream = `BT /F1 14 Tf 18 TL 72 720 Td ${lines.map((l) => `(${esc(l)}) Tj T*`).join(' ')} ET`;
    objects.push(`<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`);
    objects.push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 3 0 R >> >> /Contents ${objects.length} 0 R >>`);
    kids.push(`${objects.length} 0 R`);
  }
  objects[1] = `<< /Type /Pages /Kids [${kids.join(' ')}] /Count ${kids.length} >>`;
  let out = '%PDF-1.4\n';
  const offsets = objects.map((body, i) => {
    const at = out.length;
    out += `${i + 1} 0 obj\n${body}\nendobj\n`;
    return at;
  });
  const xref = out.length;
  out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('')}`;
  out += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R /Info 4 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(out, 'latin1');
}

// ---------- Chrome DevTools Protocol over the built-in WebSocket ----------

class Cdp {
  constructor(url) {
    this.ws = new WebSocket(url);
    this.seq = 0;
    this.pending = new Map();
    this.listeners = [];
    this.open = new Promise((ok, fail) => {
      this.ws.onopen = ok;
      this.ws.onerror = fail;
    });
    this.ws.onmessage = (e) => {
      const msg = JSON.parse(e.data);
      const p = msg.id && this.pending.get(msg.id);
      if (p) {
        this.pending.delete(msg.id);
        if (msg.error) p.reject(new Error(`${p.method}: ${msg.error.message}`));
        else p.resolve(msg.result);
      } else this.listeners.forEach((fn) => fn(msg));
    };
  }
  send(method, params = {}, sessionId) {
    const id = ++this.seq;
    this.ws.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }));
    return new Promise((resolve, reject) => this.pending.set(id, { resolve, reject, method }));
  }
}

let cdp = null;
const labels = new Map();

async function attach(targetId, label) {
  const { sessionId } = await cdp.send('Target.attachToTarget', { targetId, flatten: true });
  labels.set(sessionId, label);
  const send = (method, params) => cdp.send(method, params, sessionId);
  const page = {
    label,
    send,
    async eval(expression) {
      const r = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true, userGesture: true });
      if (r.exceptionDetails) throw new Error(`${label}: ${r.exceptionDetails.exception?.description || r.exceptionDetails.text}`);
      return r.result.value;
    },
    async waitFor(expression, what = expression, timeout = 10_000) {
      let last;
      const end = Date.now() + timeout;
      while (Date.now() < end) {
        try {
          last = await page.eval(expression);
          if (last) return last;
        } catch (e) {
          last = e.message;
        }
        await sleep(150);
      }
      throw new Error(`${label}: timed out waiting for ${what} (last: ${JSON.stringify(last)?.slice(0, 160)})`);
    },
    async shot(name, { full = false } = {}) {
      let extra = {};
      if (full) {
        const { w, h } = await page.eval('scrollTo(0, 0), { w: innerWidth, h: document.documentElement.scrollHeight }');
        extra = { captureBeyondViewport: true, clip: { x: 0, y: 0, width: w, height: Math.min(h, 7000), scale: 1 } };
      }
      const { data } = await send('Page.captureScreenshot', { format: 'png', ...extra });
      writeFileSync(join(OUT, `${name}.png`), Buffer.from(data, 'base64'));
    },
  };
  await send('Runtime.enable');
  await send('Page.enable');
  await send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: 'light' }] }); // "Auto" theme → light
  return page;
}

function watchErrors() {
  cdp.listeners.push((m) => {
    const where = labels.get(m.sessionId) || 'browser';
    if (m.method === 'Runtime.exceptionThrown') errors.push(`${where}: ${m.params.exceptionDetails.exception?.description || m.params.exceptionDetails.text}`);
    if (m.method === 'Runtime.consoleAPICalled' && ['error', 'assert'].includes(m.params.type)) errors.push(`${where}: console.${m.params.type} ${m.params.args.map((a) => a.value ?? a.description).join(' ')}`);
  });
}

// ---------- Run ----------

let chrome = null;
let profile = null;

try {
  mkdirSync(OUT, { recursive: true });
  await startApi().catch((e) => {
    throw new Error(e.code === 'EADDRINUSE' ? `port ${API_PORT} is in use. Stop the running server first.` : e.message);
  });
  await new Promise((ok, fail) => pages.once('error', fail).listen(PAGE_PORT, '127.0.0.1', ok));
  profile = mkdtempSync(join(tmpdir(), 'reading-helper-e2e-'));
  chrome = spawn(
    CHROME,
    ['--headless=new', `--user-data-dir=${profile}`, `--load-extension=${EXT}`, `--disable-extensions-except=${EXT}`, `--remote-debugging-port=${CDP_PORT}`, '--no-first-run', '--no-default-browser-check', '--disable-sync', '--window-size=1280,860', 'about:blank'],
    { stdio: 'ignore' },
  );
  const version = await until(async () => (await fetch(`http://127.0.0.1:${CDP_PORT}/json/version`)).json(), 'Chrome to start', 20_000);
  console.log(`Chrome ${version.Browser}`);
  cdp = new Cdp(version.webSocketDebuggerUrl);
  await cdp.open;
  watchErrors();

  const targets = async () => (await cdp.send('Target.getTargets')).targetInfos;
  const worker = await until(async () => (await targets()).find((t) => t.type === 'service_worker' && t.url.startsWith('chrome-extension://')), 'the extension to load');
  const base = `chrome-extension://${new URL(worker.url).host}`;

  // The book tab
  const book = await attach((await targets()).find((t) => t.type === 'page').targetId, 'book');
  await book.send('Page.navigate', { url: BOOK_URL });
  await book.waitFor("document.readyState === 'complete' && typeof flip === 'function'", 'book page');

  // The side panel, as a background tab in the same window
  const { targetId: panelTarget } = await cdp.send('Target.createTarget', { url: `${base}/sidepanel.html`, background: true });
  const panel = await attach(panelTarget, 'panel');
  await panel.send('Emulation.setDeviceMetricsOverride', { ...PANEL_SIZE, deviceScaleFactor: 1, mobile: false });
  await panel.waitFor("!!document.querySelector('#statusDot')?.dataset.state", 'panel to start');
  const win = await panel.eval(
    '(async () => { const me = await chrome.tabs.getCurrent(); const all = await chrome.tabs.query({}); return { me: me.id, windowId: me.windowId, others: all.filter((t) => t.id !== me.id).map((t) => ({ id: t.id, windowId: t.windowId })) }; })()',
  );
  const bookTab = win.others[0].id;
  if (win.others[0].windowId !== win.windowId) await panel.eval(`chrome.tabs.move(${bookTab}, { windowId: ${win.windowId}, index: 0 }).then(() => true)`);
  const activate = (id) => panel.eval(`chrome.tabs.update(${id}, { active: true }).then(() => true)`);
  await activate(bookTab);
  await panel.send('Page.reload'); // start again now that both tabs share a window
  await panel.waitFor("!!document.querySelector('#statusDot')?.dataset.state", 'panel to restart');
  const spy = '(() => { if (window.__calls) return true; window.__calls = []; const real = window.fetch; window.fetch = (url, init) => { if (init?.body) window.__calls.push({ path: new URL(url).pathname, body: JSON.parse(init.body) }); return real(url, init); }; return true; })()';
  await panel.eval(spy);

  const calls = (path) => panel.eval(`window.__calls.filter((c) => c.path === ${JSON.stringify(path)})`);
  const storage = (key) => panel.eval(`chrome.storage.local.get(${JSON.stringify(key)}).then((d) => d[${JSON.stringify(key)}])`);
  const clickText = (page, selector, text) =>
    page.eval(`(() => { const el = [...document.querySelectorAll(${JSON.stringify(selector)})].find((e) => e.textContent.includes(${JSON.stringify(text)})); if (!el) throw new Error('no ${selector} “${text}”'); el.click(); return true; })()`);
  const click = (page, selector) => page.eval(`(() => { const el = document.querySelector(${JSON.stringify(selector)}); if (!el) throw new Error('no ${selector}'); el.click(); return true; })()`);
  const panelShot = async (name, opts) => {
    await activate(win.me);
    await sleep(400);
    await panel.shot(name, opts);
    await activate(bookTab);
  };
  // A real key press (trusted input): Shift up is one of the two gestures the content script listens to.
  await book.send('Emulation.setFocusEmulationEnabled', { enabled: true });
  const pressShift = async () => {
    await book.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: 'Shift', code: 'ShiftLeft', windowsVirtualKeyCode: 16, modifiers: 8 });
    await book.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Shift', code: 'ShiftLeft', windowsVirtualKeyCode: 16, modifiers: 0 });
  };
  // Select words on a page of the book (in the page's own world), then a real Shift press.
  const select = async (...args) => {
    await setSelection(...args);
    await pressShift();
  };
  const setSelection = (page, first, last, { startOffset = 0, endOffset = null } = {}) =>
    book.eval(`(() => {
      const words = [...document.querySelectorAll('.pagediv${page} .BRparagraphElement:not(.ocr-role-header-footer) .BRwordElement')];
      const a = words.findIndex((w) => w.textContent === ${JSON.stringify(first)});
      const b = words.findIndex((w, i) => i >= a && w.textContent === ${JSON.stringify(last)});
      if (a < 0 || b < 0) throw new Error('word not found');
      const r = document.createRange();
      r.setStart(words[a].firstChild, ${startOffset});
      r.setEnd(words[b].firstChild, ${endOffset ?? 'words[b].textContent.length'});
      const s = getSelection(); s.removeAllRanges(); s.addRange(r);
      return true;
    })()`);
  const unselect = async () => {
    await book.eval('getSelection().removeAllRanges(), true');
    await pressShift();
  };
  const cardInfo = `(c) => c && { subject: (c.querySelector('.term')?.firstChild?.textContent || c.querySelector('.quote')?.textContent || c.querySelector('.headline')?.textContent || '').trim(), kind: c.querySelector('.kind')?.textContent, meta: c.querySelector('.meta')?.textContent || '', busy: c.getAttribute('aria-busy') === 'true', error: c.querySelector('.error')?.textContent || '', more: !!c.querySelector('.more'), flash: c.classList.contains('flash') }`;
  const cards = () => panel.eval(`[...document.querySelectorAll('#feed .card')].map(${cardInfo})`);
  const waitCard = (subject, timeout) =>
    panel.waitFor(`(() => { const c = [...document.querySelectorAll('#feed .card')].map(${cardInfo}).find((c) => c.subject === ${JSON.stringify(subject)}); return c && !c.busy && c; })()`, `card “${subject}”`, timeout);

  // ---------- 1. Panel opens ----------
  await step('panel shows server status and the empty state', async () => {
    const s = await panel.eval("({ dot: document.querySelector('#statusDot').dataset.state, empty: !document.querySelector('#feedEmpty').hidden && document.querySelector('#feedEmpty').textContent })");
    check('panel shows server status and the empty state', s.dot === 'mock' && /Select a word/.test(s.empty), `dot=${s.dot}`);
    const ping = await panel.eval(`chrome.tabs.sendMessage(${bookTab}, { type: 'ping' })`);
    check('content script answers in the book tab', ping?.ok && /^Pride and prejudice : Austen/.test(ping.title), ping?.title);
    await panelShot('01-panel-empty');
  });

  // ---------- 2. Look up ----------
  await step('word lookup', async () => {
    await select(1, 'universally', 'universally');
    const c = await waitCard('universally');
    check('word lookup: card with kind and page label', c.kind === 'Word' && c.meta.includes('#2') && c.meta.includes('not saved'), `${c.kind} · ${c.meta}`);
    const [call] = await calls('/api/explain');
    check('word lookup: the sentence around it is sent as context', call?.body.context.includes('It is a truth universally acknowledged'), call?.body.context.slice(0, 60));
  });

  await step('partial selection becomes whole words', async () => {
    await select(1, 'single', 'possession', { startOffset: 3, endOffset: 4 });
    const c = await waitCard('single man in possession');
    check('partial selection becomes whole words', c.kind === 'Phrase', c.kind);
  });

  await step('selection ending at a word edge', async () => {
    await select(1, 'good', 'fortune,', { endOffset: 0 });
    const c = await waitCard('good');
    check('selection ending at the edge of the next word takes only the selected word', c.kind === 'Word');
  });

  await step('clause lookup', async () => {
    await select(1, 'However', 'neighbourhood,');
    const c = await waitCard('However little known the feelings or views of such a man may be on his first entering a neighbourhood,');
    check('longer selection shows as a quote', ['Sentence', 'Passage'].includes(c.kind), c.kind);
  });

  await step('duplicate selection', async () => {
    const before = (await cards()).length;
    const explains = (await calls('/api/explain')).length;
    await unselect();
    await select(1, 'universally', 'universally');
    await sleep(1200);
    const after = await cards();
    const u = after.find((c) => c.subject === 'universally');
    check('selecting the same text again flashes the card instead of asking again', after.length === before && (await calls('/api/explain')).length === explains && u.flash);
  });

  await step('forged selection events', async () => {
    const explains = (await calls('/api/explain')).length;
    await setSelection(1, 'daughters.', 'daughters.');
    await book.eval("document.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, button: 0 })), true"); // what a page's own script could do
    await sleep(1200);
    const forged = (await calls('/api/explain')).length === explains && !(await cards()).some((c) => c.subject === 'daughters.');
    await pressShift(); // a real key press with the same selection
    const real = await waitCard('daughters.');
    check('a page script faking a selection is ignored; real input works', forged && real.kind === 'Word');
  });

  await step('more detail', async () => {
    const card = "[...document.querySelectorAll('#feed .card')].find((c) => c.querySelector('.term')?.firstChild?.textContent === 'universally')";
    await panel.eval(`${card}.querySelector('.card-actions .btn').click(), true`);
    await panel.waitFor(`!!${card}.querySelector('.more')`, 'expanded text');
    await panel.eval(`${card}.querySelector('.card-actions .btn').click(), true`); // Less
    await panel.eval(`${card}.querySelector('.card-actions .btn').click(), true`); // More again: cached
    await sleep(300);
    const n = (await calls('/api/expand')).length;
    check('More detail makes one request and is cached after that', n === 1, `${n} request(s)`);
  });

  await step('ask', async () => {
    const q = 'Why does the narrator call it a truth?';
    await panel.eval(`document.querySelector('#askInput').value = ${JSON.stringify(q)}; document.querySelector('#askForm').requestSubmit(); true`);
    const c = await waitCard(q);
    const [call] = await calls('/api/ask');
    check('ask: answer card, with recent lookups as context', c.kind === 'Question' && call?.body.context.length >= 3, `${call?.body.context.length} context items`);
  });

  await step('hand-off from shortcut / right-click', async () => {
    await panel.eval(`chrome.storage.session.set({ pendingLookup: { text: 'acknowledged', context: 'It is a truth universally acknowledged, that a single man', pageLabel: '#2', windowId: ${win.windowId}, at: Date.now() } }).then(() => true)`);
    const c = await waitCard('acknowledged');
    check('Alt+Shift+E / right-click hand-off is picked up by the panel', c.kind === 'Word');
  });
  await panelShot('02-panel-lookups');

  // ---------- 3. Books ----------
  await step('new book', async () => {
    await panel.eval("const s = document.querySelector('#bookSelect'); s.value = '__new'; s.dispatchEvent(new Event('change')); true");
    const f = await panel.waitFor("!document.querySelector('#newBook').hidden && document.querySelector('#newTitle').value && { title: document.querySelector('#newTitle').value, author: document.querySelector('#newAuthor').value }", 'new book sheet');
    check('new book: title and author guessed from the page', f.title === 'Pride and prejudice' && f.author === 'Austen, Jane', `${f.title} / ${f.author}`);
    await panelShot('03-new-book');
    await panel.eval("document.querySelector('#newBook').requestSubmit(); true");
    await panel.waitFor("!['', '__new'].includes(document.querySelector('#bookSelect').value)", 'book to be selected');
    await sleep(300);
    const lookups = await storage('lookups');
    check('new book: lookups made before choosing a book are kept in it', lookups?.length === 7 && lookups.every((l) => l.bookId), `${lookups?.length} saved`);
  });

  // ---------- 4. Reading session ----------
  await step('reading session', async () => {
    await click(panel, '#tabRead');
    await panel.waitFor("!!document.querySelector('#startBtn')", 'Start button');
    await panelShot('04-read-idle');
    await click(panel, '#startBtn');
    await panel.waitFor("!!document.querySelector('.session-bar')", 'session bar');
    const trail = (n) =>
      panel.waitFor(`(() => { const li = [...document.querySelectorAll('#liveTrail > li')]; return li.length >= ${n} && li.every((l) => l.dataset.status !== 'digesting') && li.map((l) => l.dataset.status); })()`, `${n} page notes`, 20_000);
    await trail(2);
    await select(1, 'rightful', 'property'); // a lookup during the session
    await waitCard('rightful property');
    await click(panel, '#tabRead');
    // Following a link to another site in the same tab: nothing is captured there.
    await book.send('Page.navigate', { url: BOOK_URL.replace('127.0.0.1', 'localhost') });
    await book.waitFor("location.hostname === 'localhost' && document.readyState === 'complete' && typeof flip === 'function'", 'the other site');
    await book.eval('flip(2), true');
    await sleep(7500);
    const elsewhere = await panel.eval("document.querySelectorAll('#liveTrail > li').length");
    check('reading session stays on the site it started on (another site in the same tab sends nothing)', elsewhere === 2, `${elsewhere} notes`);
    await book.send('Page.navigate', { url: BOOK_URL });
    await book.waitFor("location.hostname === '127.0.0.1' && document.readyState === 'complete' && typeof flip === 'function'", 'the book again');
    await book.eval('flip(2), true');
    await trail(4);
    await book.eval('flip(4), true');
    const statuses = await trail(6);
    check('reading session: each page held for a few seconds becomes a note; front matter is skipped', statuses[0] === 'skipped' && statuses.slice(1).every((s) => s === 'done'), statuses.join(','));
    await panelShot('05-read-active');

    await clickText(panel, '.session-bar .btn', 'Finish');
    await panel.waitFor("!!document.querySelector('#recallText')", 'recall step');
    await panel.eval("document.querySelector('#recallText').value = 'Mrs Bennet wants one of her daughters to marry the rich newcomer, Mr Bingley. Mr Bennet teases her.'; true");
    await panelShot('06-recall');
    await clickText(panel, '#viewRead .btn', 'Show my recap');
    await panel.waitFor("!!document.querySelector('#viewRead .recap')", 'recap', 20_000);
    const r = await panel.eval("({ h3: [...document.querySelectorAll('#viewRead .recap h3')].map((h) => h.textContent), pages: document.querySelectorAll('#viewRead .recap .trail > li').length })");
    const want = ['From memory', 'In short', 'Worth keeping', 'Check yourself', 'Page by page', 'You looked up'];
    check('recap: memory first, then gist, points, questions, page trail, lookups', want.every((w) => r.h3.includes(w)) && r.pages === 5, `${r.h3.join(' / ')} · ${r.pages} pages`);
    const [s] = (await storage('sessions')) || [];
    check(
      'recap: session saved without the page text',
      s && s.bookId && s.pages.length === 6 && s.pages.every((p) => !('text' in p)) && s.recall?.text && s.lookupIds?.length === 1,
      s ? `${s.pages.length} pages, ${s.lookupIds?.length} lookup` : 'none',
    );
    const draft = await panel.eval("chrome.storage.session.get('activeSession').then((d) => d.activeSession || null)");
    check('recap: the in-progress draft is cleared', draft === null);
    await panelShot('07-recap', { full: true });
  });

  // ---------- 5. Settings and dark theme ----------
  await step('settings and dark theme', async () => {
    await click(panel, '#settingsBtn');
    await panelShot('08-settings');
    await panel.eval("document.querySelector('#themeSeg [data-v=dark]').click(), true");
    await panel.waitFor("document.documentElement.dataset.theme === 'dark'", 'dark theme');
    await click(panel, '#settingsBtn');
    await panelShot('09-recap-dark', { full: true });
    await click(panel, '#tabLookup');
    await panelShot('10-lookups-dark');
    await click(panel, '#settingsBtn');
    await panel.eval("document.querySelector('#themeSeg [data-v=auto]').click(), true");
    await click(panel, '#settingsBtn');
    check('settings: theme switches and is remembered', (await storage('settings')).theme === 'auto');
  });

  // ---------- 6. Library ----------
  let lib = null;
  await step('library opens on the session', async () => {
    await click(panel, '#tabRead');
    await clickText(panel, '#viewRead .btn', 'Open in library');
    const t = await until(async () => (await targets()).find((x) => x.type === 'page' && x.url.includes('library.html#session=')), 'library tab');
    lib = await attach(t.targetId, 'library');
    await lib.send('Emulation.setDeviceMetricsOverride', { ...LIB_SIZE, deviceScaleFactor: 1, mobile: false });
    await lib.waitFor("!!document.querySelector('details.session-card[open] .recap')", 'open session');
    check('library: Open in library shows that session, opened', true);
    await lib.shot('11-library-session');
  });

  if (lib) {
    await step('library map and lookups', async () => {
      await clickText(lib, '.lib-main .tabs button', 'Map');
      const m = await lib.waitFor("document.querySelectorAll('.map .trail > li').length", 'map');
      check('library: the book map lists every page note', m === 5, `${m} lines`);
      await lib.shot('12-library-map', { full: true });
      await lib.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 1, mobile: false });
      await sleep(200);
      const narrow = await lib.eval('document.documentElement.scrollWidth <= innerWidth');
      check('library: narrow window has no sideways scrolling', narrow);
      await lib.shot('19-library-narrow');
      await lib.send('Emulation.setDeviceMetricsOverride', { ...LIB_SIZE, deviceScaleFactor: 1, mobile: false });
      await clickText(lib, '.lib-main .tabs button', 'Lookups');
      const n = await lib.waitFor("document.querySelectorAll('.rows .row-item').length", 'lookup rows');
      await click(lib, '.rows .row-item');
      check('library: lookups list', n === 8, `${n} rows`);
      await lib.shot('13-library-lookups');
    });

    await step('practice', async () => {
      await clickText(lib, '.lib-nav .nav-item', 'Practice');
      await lib.waitFor("[...document.querySelectorAll('.lib-main .btn')].some((b) => b.textContent.includes('Start'))", 'practice start');
      await lib.shot('14-practice-start');
      await clickText(lib, '.lib-main .btn', 'Start');
      let shot = false;
      for (let i = 0; i < 20; i++) {
        const st = await lib.eval("({ show: [...document.querySelectorAll('.flash-card .btn')].some((b) => b.textContent === 'Show answer'), grade: !!document.querySelector('.grade'), done: document.body.textContent.includes('Round done') })");
        if (st.done) break;
        if (st.show) await clickText(lib, '.flash-card .btn', 'Show answer');
        else if (st.grade) {
          if (!shot) {
            await lib.shot('15-practice-card');
            shot = true;
          }
          await clickText(lib, '.grade .btn', 'Got it');
        }
        await sleep(120);
      }
      const reviews = Object.keys((await storage('reviews')) || {}).length;
      const done = await lib.eval("document.body.textContent.includes('Round done')");
      check('practice: a round of 6 mixed cards, each graded and scheduled', done && reviews === 6, `${reviews} scheduled`);
    });

    await step('search', async () => {
      await lib.eval("const s = document.querySelector('#search'); s.value = 'Bennet'; s.dispatchEvent(new Event('input')); true");
      const n = await lib.waitFor("document.querySelector('.lib-main h2')?.textContent.startsWith('Results') && document.querySelectorAll('.lib-main .trail li, .lib-main .row-item').length", 'search results');
      check('library: search finds page notes and lookups', n > 0, `${n} results`);
      await lib.shot('16-library-search');
    });

    await step('dialogs', async () => {
      await clickText(lib, '.lib-nav .nav-item', 'Pride and prejudice');
      await clickText(lib, '.book-head .btn', 'Rename');
      await lib.eval("const i = document.querySelector('#dialog input'); i.value = 'Pride and Prejudice'; document.querySelector('#dialog .btn.primary').click(); true");
      await lib.waitFor("document.querySelector('.book-head h2')?.textContent === 'Pride and Prejudice'", 'renamed title');
      await clickText(lib, '.book-head .btn', 'Delete');
      await lib.waitFor("document.querySelector('#dialog').open", 'delete dialog');
      await lib.eval("document.querySelector('#dialog').close(), true"); // like pressing Esc
      await sleep(300);
      const books = await storage('books');
      check('library: rename works; closing the delete dialog without choosing keeps the book', books.length === 1 && books[0].title === 'Pride and Prejudice');
    });

    await step('restore is cleaned', async () => {
      const r = await lib.eval(`(async () => {
        const { importBackup } = await import(new URL('lib/store.js', location.href).href);
        await importBackup({ app: 'contextual-learning-extension',
          books: [{ id: 'imported-book', title: 'Imported' }, { id: 'bad id"]', title: 'Bad' }],
          lookups: [{ id: 'evil-1', bookId: 'imported-book', type: 'x);background:url(https://attacker.example/x)', text: 'the', url: 'javascript:alert(1)' },
                    { id: 'evil-2', type: 'word', text: 'ok', url: 'https://example.org/ok', examples: 'not a list' }],
          sessions: [{ id: 'evil-s', pages: [{ label: 'p', gist: 'g', url: 'data:text/html,hi' }] }],
          reviews: { k: { box: 99, due: 1 } } });
        const d = await chrome.storage.local.get(null);
        const l1 = d.lookups.find((l) => l.id === 'evil-1'), l2 = d.lookups.find((l) => l.id === 'evil-2'), s = d.sessions.find((x) => x.id === 'evil-s');
        return { badBook: d.books.some((b) => b.id === 'bad id"]'), okBook: d.books.some((b) => b.id === 'imported-book'), t1: l1?.type, u1: l1?.url, u2: l2?.url, ex2: l2?.examples, pageUrl: s?.pages[0].url, box: d.reviews.k?.box };
      })()`);
      const ok = !r.badBook && r.okBook && r.t1 === 'sentence' && r.u1 === '' && r.u2 === 'https://example.org/ok' && Array.isArray(r.ex2) && !r.ex2.length && r.pageUrl === '' && r.box === 4;
      check('restore: a crafted backup is cleaned (bad ids, unknown types, non-web links, bad numbers)', ok, ok ? '' : JSON.stringify(r));
    });
  }

  // ---------- 7. Server down, then back ----------
  await step('server offline', async () => {
    await stopApi();
    await click(panel, '#tabLookup');
    await activate(bookTab); // the library tab is in front; selections only count in the tab you're reading
    await sleep(300);
    await unselect();
    await select(1, 'wife.', 'wife.');
    const c = await waitCard('wife.');
    await panel.waitFor("document.querySelector('#statusDot').dataset.state === 'down'", 'status to show the server is down', 6000).catch(() => {});
    const s = await panel.eval("({ dot: document.querySelector('#statusDot').dataset.state, notice: !document.querySelector('#notice').hidden && document.querySelector('#notice').textContent })");
    check('server down: the card says what to do and a notice offers to check again', /not running/.test(c.error) && s.dot === 'down' && /npm start/.test(s.notice), s.dot);
    await panelShot('17-offline');
    await startApi();
    await clickText(panel, '#notice .btn', 'Check again');
    await panel.waitFor("document.querySelector('#notice').hidden && document.querySelector('#statusDot').dataset.state === 'mock'", 'notice to clear');
    await clickText(panel, '#feed .card .error .btn', 'Try again');
    const again = await waitCard('wife.');
    check('server back: Check again clears the notice and Try again works', !again.error && again.kind === 'Word');
  });

  // ---------- 8. PDFs: the helper's own reader ----------
  const PDF_URL = `http://127.0.0.1:${PAGE_PORT}/doc/sample.pdf`;
  const reader = (src) => `${base}/reader.html${src ? `?src=${encodeURIComponent(src)}` : ''}`;
  const pdfReady = "document.querySelectorAll('.pdf-page').length === 3 && !!document.querySelector('.pdf-page[data-index=\"0\"] .textLayer span') && !!document.querySelector('.pdf-page[data-index=\"0\"] canvas')";
  // Select in the PDF text layer, from `first` to the end of the next `last` after it, then a real Shift press.
  const selectPdf = async (page, first, last, { startOffset = 0, endOffset = null } = {}) => {
    await book.eval(`(() => {
      const spans = [...document.querySelectorAll('.pdf-page[data-index="${page - 1}"] .textLayer span')].filter((s) => s.firstChild?.nodeType === 3);
      const find = (w, i0, k0) => { for (let i = i0; i < spans.length; i++) { const k = spans[i].textContent.indexOf(w, i === i0 ? k0 : 0); if (k >= 0) return [i, k]; } return null; };
      const a = find(${JSON.stringify(first)}, 0, 0);
      const b = a && find(${JSON.stringify(last)}, a[0], a[1] + ${first.length});
      if (!a || !b) throw new Error('text not found in the PDF text layer');
      const r = document.createRange();
      r.setStart(spans[a[0]].firstChild, a[1] + ${startOffset});
      r.setEnd(spans[b[0]].firstChild, b[1] + ${endOffset ?? last.length});
      const s = getSelection(); s.removeAllRanges(); s.addRange(r);
      return true;
    })()`);
    await pressShift();
  };

  await step('pdf reader', async () => {
    await click(panel, '#tabLookup');
    await activate(bookTab);
    await book.send('Page.navigate', { url: reader(PDF_URL) });
    await book.waitFor(pdfReady, 'the PDF to be drawn with its text layer', 20_000);
    const r = await book.eval("({ title: document.title, name: document.querySelector('#docName').textContent, info: document.querySelector('#pageInfo').textContent, text: document.querySelector('.pdf-page').dataset.text })");
    check('pdf reader: pages drawn, title from the PDF, page text read', r.title === 'The Reading Test' && r.info === '1 / 3' && r.text.includes('in possession of a good fortune'), `${r.title} · ${r.info}`);
    const ping = await panel.eval(`chrome.tabs.sendMessage(${bookTab}, { type: 'ping' })`);
    check('pdf reader: the panel can talk to the reader tab', ping?.ok && ping.title === 'The Reading Test' && !ping.pdf, ping?.title);

    await selectPdf(1, 'truth', 'universally', { startOffset: 2, endOffset: 5 });
    const c = await waitCard('truth universally');
    const call = (await calls('/api/explain')).at(-1);
    check('pdf lookup: half-selected words become whole words, with the page label', c.kind === 'Phrase' && c.meta.includes('p. 1'), `${c.kind} · ${c.meta}`);
    check('pdf lookup: the text around it on the page is sent as context', call?.body.context.includes('in possession of a good fortune'), call?.body.context.slice(0, 60));
    await selectPdf(1, 'man', 'in');
    await waitCard('man in');
    check('pdf lookup: a selection across a line break reads as words with a space', true);
    await book.shot('19-pdf-reader');
    await panelShot('20-pdf-lookup');
  });

  await step('pdf reading session', async () => {
    await click(panel, '#tabRead');
    await panel.eval("document.querySelector('#viewRead .recap-actions .btn')?.click(), true"); // back from an earlier recap
    await panel.waitFor("!!document.querySelector('#startBtn')", 'Start button');
    await click(panel, '#startBtn');
    await panel.waitFor("!!document.querySelector('.session-bar')", 'session bar');
    const labels = (n) =>
      panel.waitFor(`(() => { const li = [...document.querySelectorAll('#liveTrail > li')]; return li.length >= ${n} && li.every((l) => l.dataset.status === 'done') && li.map((l) => l.textContent); })()`, `${n} PDF page notes`, 20_000);
    await labels(1);
    await book.eval("document.querySelector('#viewer').scrollTop = document.querySelector('.pdf-page[data-index=\"1\"]').offsetTop, true");
    const got = await labels(2);
    check('pdf reading session: each page held for a few seconds becomes a note', got[0].includes('p. 1') && got[1].includes('p. 2'), got.map((t) => t.slice(0, 12)).join(' | '));
    await clickText(panel, '.session-bar .btn', 'Finish');
    await panel.waitFor("!!document.querySelector('#recallText')", 'recall step');
    await panel.eval("document.querySelector('#recallText').value = 'A rich single man is wanted as a husband; Mrs Bennet tells Mr Bennet about Netherfield Park.'; true");
    await clickText(panel, '#viewRead .btn', 'Show my recap');
    await panel.waitFor("!!document.querySelector('#viewRead .recap')", 'recap', 20_000);
    const links = await panel.eval("document.querySelectorAll('#viewRead .recap .trail .page-link').length");
    check('pdf recap: page links go back into the PDF reader', links === 2, `${links} links`);
    await activate(bookTab);
    await book.eval("document.querySelector('#viewer').scrollTop = 0, true");
    await sleep(300);
    await panel.eval("[...document.querySelectorAll('#viewRead .recap .trail .page-link')].find((b) => b.textContent === 'p. 2').click(), true");
    const info = await book.waitFor("location.hash === '#page=2' && document.querySelector('#pageInfo').textContent === '2 / 3' && document.querySelector('#pageInfo').textContent", 'the reader to jump to page 2');
    check('pdf recap: a page link opens that page', info === '2 / 3');
    await click(panel, '#viewRead .recap-actions .btn'); // ← Reading sessions
  });

  await step('pdf in the browser viewer', async () => {
    await click(panel, '#tabLookup');
    await book.send('Page.navigate', { url: PDF_URL });
    await sleep(2500);
    const ping = await panel.eval(`chrome.tabs.sendMessage(${bookTab}, { type: 'ping' }).catch(() => null)`);
    if (!ping?.pdf) return console.log('SKIP  this Chrome does not run content scripts in its PDF viewer here; the "Open in PDF reader" hint was not checked');
    const hint = await panel.waitFor("!document.querySelector('#notice').hidden && document.querySelector('#notice').textContent", 'the PDF hint');
    check('browser PDF viewer: the panel offers to open the PDF in the helper’s reader', /This tab is a PDF/.test(hint) && !!(await panel.eval("!!document.querySelector('#openInReader')")));
    // No screenshot: here the panel is a tab, and bringing it to the front would make it the active tab and hide the hint.
  });

  await step('pdf fetch problems and local files', async () => {
    await book.send('Page.navigate', { url: reader('http://127.0.0.1:9/missing.pdf') }); // nothing listens on port 9
    const ask = await book.waitFor("document.querySelector('.start-card')?.textContent.includes('needs your OK') && document.querySelector('.start-card').textContent", 'the allow-this-site screen');
    check('pdf that can’t be fetched: the reader offers to allow that site or open the file', /Allow 127\.0\.0\.1/.test(ask) && /Open the file instead/.test(ask));
    await book.shot('22-pdf-allow-site');
    await book.send('Page.navigate', { url: reader('file:///C:/Users/someone/Downloads/local.pdf') });
    const again = await book.waitFor("document.querySelector('.start-card')?.textContent.includes('once more') && document.querySelector('.start-card').textContent", 'the choose-again screen');
    check('pdf by file address: the reader asks to choose the file (extensions can’t read local files by themselves)', /Choose the file/.test(again));
    await book.shot('23-pdf-choose-again');
    await book.send('Page.navigate', { url: reader() });
    await book.waitFor("document.querySelector('.start-card')?.textContent.includes('Open a PDF to read it')", 'the start screen');
    await book.shot('24-pdf-start');
    const file = join(profile, 'local.pdf');
    writeFileSync(file, pdf);
    const { root } = await book.send('DOM.getDocument');
    const { nodeId } = await book.send('DOM.querySelector', { nodeId: root.nodeId, selector: '#fileInput' });
    await book.send('DOM.setFileInputFiles', { nodeId, files: [file] });
    await book.waitFor(pdfReady, 'the local PDF', 20_000);
    check('pdf from this computer: a chosen file opens in the reader', (await book.eval('location.search')) === '');
    await activate(win.me);
    await activate(bookTab);
    const hidden = await panel.waitFor("document.querySelector('#notice').hidden || 'shown'", 'the PDF hint to go away');
    check('the PDF hint goes away on a page the helper can read', hidden === true);
  });

  // ---------- 9. Version 1 data is migrated ----------
  await step('migration from v1', async () => {
    await panel.eval(`(async () => {
      await chrome.storage.local.clear();
      await chrome.storage.local.set({
        books: [{ id: 'b1', title: 'Old book', createdAt: '2023-11-14T09:00:00.000Z', records: [
          { text: 'ephemeral', type: 'word', explanation: 'lasting a very short time', interaction: 'highlight', timestamp: '2023-11-14T10:00:00.000Z' },
          { text: 'ephemeral', interaction: 'expand', timestamp: '2023-11-14T10:01:00.000Z' },
          { text: 'What is a sonnet?', explanation: 'A 14-line poem.', interaction: 'follow-up', timestamp: '2023-11-14T10:02:00.000Z' }],
          knowledgeSessions: [{ date: '2024-01-01', rootTopic: 'Chapter 1', summary: 'Old summary', mermaidCode: 'graph TD; A-->B' }] }],
        learningRecords: [{ text: 'loose', type: 'word', explanation: 'not tight', interaction: 'highlight', timestamp: 1700000003000 }],
        currentBookId: 'b1', sidebarEnabled: true });
      return true;
    })()`);
    const { targetId } = await cdp.send('Target.createTarget', { url: `${base}/library.html` });
    const fresh = await attach(targetId, 'library-v1');
    await fresh.send('Emulation.setDeviceMetricsOverride', { ...LIB_SIZE, deviceScaleFactor: 1, mobile: false });
    await fresh.waitFor("document.querySelectorAll('.lib-nav .nav-item').length >= 3", 'migrated library');
    const d = await panel.eval('chrome.storage.local.get(null)');
    const ok = d.schemaVersion === 2 && d.books.length === 1 && !d.books[0].records && d.lookups.length === 3 && d.sessions.length === 1 && d.sessions[0].legacy && d.backupV1 && !('sidebarEnabled' in d) && d.currentBookId === 'b1';
    check('v1 data is migrated once: books, lookups, legacy sessions, with a backup', ok, `${d.lookups?.length} lookups, ${d.sessions?.length} session`);
    const dates = [d.lookups[0]?.createdAt, d.lookups[2]?.createdAt, d.sessions[0]?.startedAt];
    check('v1 dates are kept', dates[0] === '2023-11-14T10:00:00.000Z' && dates[1] === new Date(1700000003000).toISOString() && dates[2]?.startsWith('2024-01-01'), dates.join(' '));
    await clickText(fresh, '.lib-main .tabs button', 'Sessions');
    await fresh.eval("document.querySelector('details.session-card').open = true; true");
    await sleep(200);
    await fresh.shot('18-migrated-v1');
  });

  // ---------- 10. No script errors anywhere ----------
  check('no uncaught errors in the panel, library or pages', errors.length === 0, errors.slice(0, 3).join(' | '));
} catch (e) {
  check('setup', false, e.message);
} finally {
  await cdp?.send('Browser.close').catch(() => {});
  chrome?.kill();
  await Promise.allSettled([api && stopApi(), new Promise((ok) => pages.close(() => ok()))]);
  for (let i = 0; i < 10 && profile; i++) {
    try {
      rmSync(profile, { recursive: true, force: true });
      break;
    } catch {
      await sleep(300);
    }
  }
  const failed = results.filter((r) => !r.ok).length;
  console.log(`\n${results.length - failed}/${results.length} passed · screenshots in ${OUT}`);
  if (errors.length) console.log(`Errors:\n  ${errors.join('\n  ')}`);
  process.exit(failed ? 1 : 0);
}
