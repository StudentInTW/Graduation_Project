// PDF reader. Browsers show PDFs in a built-in viewer that extensions can't see into, so the helper
// opens them here instead: each page is drawn by PDF.js with a selectable text layer on top.
// content.js (loaded by reader.html) then does lookups and reading mode exactly as on archive.org:
// it reads the .pdf-page elements, their data-text, and the .visible class kept up to date below.
import * as pdfjs from './vendor/pdfjs/pdf.min.mjs';
import { $, applyTheme, h, icon, toast } from './lib/ui.js';
import { getSettings, onStoreChange } from './lib/store.js';

const VENDOR = chrome.runtime.getURL('vendor/pdfjs/');
pdfjs.GlobalWorkerOptions.workerSrc = `${VENDOR}pdf.worker.min.mjs`;

const MIN_SCALE = 0.4;
const MAX_SCALE = 4;
const ZOOM_STEP = 1.2;
const FIT_WIDTH = 1000; // "Fit" stops growing here: lines longer than this are hard to read
const PAD = 24;

const el = {
  viewer: $('#viewer'),
  start: $('#start'),
  openBtn: $('#openBtn'),
  fileInput: $('#fileInput'),
  docName: $('#docName'),
  pageInfo: $('#pageInfo'),
  zoomIn: $('#zoomIn'),
  zoomOut: $('#zoomOut'),
  zoomFit: $('#zoomFit'),
};

const state = {
  doc: null,
  pages: [], // { n, el, size: { w, h } at scale 1, near, gen, busy, task, tc }
  base: { w: 612, h: 792 },
  fit: true,
  scale: 1, // used when fit is off
  renderScale: 1,
  gen: 0, // bumped on every layout: older renders are thrown away
  current: 0,
  text: { checked: 0, found: 0, warned: false },
  near: null,
  seen: null,
};

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

init();

async function init() {
  applyTheme((await getSettings()).theme);
  onStoreChange((c) => c.settings && applyTheme(c.settings.newValue?.theme));
  bindControls();
  const src = new URLSearchParams(location.search).get('src');
  if (src) openUrl(src);
  else showStart();
}

function bindControls() {
  el.openBtn.onclick = () => el.fileInput.click();
  el.fileInput.onchange = () => el.fileInput.files[0] && openFile(el.fileInput.files[0]);
  el.zoomIn.onclick = () => zoom(ZOOM_STEP);
  el.zoomOut.onclick = () => zoom(1 / ZOOM_STEP);
  el.zoomFit.onclick = () => {
    state.fit = true;
    layout();
  };
  addEventListener('dragover', (e) => {
    e.preventDefault();
    document.body.classList.add('dropping');
  });
  addEventListener('dragleave', (e) => e.relatedTarget === null && document.body.classList.remove('dropping'));
  addEventListener('drop', (e) => {
    e.preventDefault();
    document.body.classList.remove('dropping');
    const file = e.dataTransfer?.files?.[0];
    if (file) openFile(file);
  });
  el.viewer.addEventListener('scroll', () => (state.raf ||= requestAnimationFrame(updatePageInfo)), { passive: true });
  // A page link from a recap or the library ("…reader.html?src=…#page=7") in a tab already showing this PDF.
  addEventListener('hashchange', () => state.doc && hashPage() && layout(hashPage()));
  // Only a real change of width re-fits the pages (a re-fit redraws them and drops the selection).
  new ResizeObserver(() => {
    if (!state.doc || !state.fit || el.viewer.clientWidth === state.width) return;
    clearTimeout(state.resizeTimer);
    state.resizeTimer = setTimeout(layout, 150);
  }).observe(el.viewer);
}

// ---------- Opening ----------

async function openUrl(src) {
  let url;
  try {
    url = new URL(src);
  } catch {
    return showStart({ title: 'That link is not a valid address.' });
  }
  if (!/^(https?|file):$/.test(url.protocol)) return showStart({ title: 'Only web links and files can be opened.' });
  const name = nameFrom(url);
  showStart({ title: 'Opening…', text: name, busy: true });
  let data;
  try {
    const res = await fetch(url, { credentials: 'include' });
    if (!res.ok) throw new Error(`the site answered ${res.status}`);
    data = await res.arrayBuffer();
  } catch (e) {
    return cannotFetch(url, name, e);
  }
  openData(data, name);
}

async function cannotFetch(url, name, error) {
  const pick = h('button', { class: 'btn', type: 'button', onclick: () => el.fileInput.click() }, 'Open the file instead…');
  if (url.protocol === 'file:') {
    return showStart({
      title: `Choose “${name}” once more`,
      text: 'Browsers don’t let extensions read files on your computer by themselves. Pick the same file and it opens here.',
      actions: [h('button', { class: 'btn primary', type: 'button', onclick: () => el.fileInput.click() }, 'Choose the file…')],
    });
  }
  const origins = [`${url.origin}/*`];
  if (!(await chrome.permissions.contains({ origins }).catch(() => false))) {
    const allow = h(
      'button',
      {
        class: 'btn primary',
        type: 'button',
        onclick: async () => {
          if (await chrome.permissions.request({ origins }).catch(() => false)) location.reload();
          else toast('Not allowed. You can still download the PDF and open the file here.');
        },
      },
      `Allow ${url.hostname}`,
    );
    return showStart({
      title: `The helper needs your OK to read PDFs from ${url.hostname}`,
      text: 'Your browser asks once per site. Or download the PDF and open the file here.',
      actions: [allow, pick],
    });
  }
  showStart({
    title: 'This PDF could not be downloaded',
    text: `${String(error?.message || error)}. If the site needs you to sign in, download the PDF and open the file here.`,
    actions: [pick],
  });
}

async function openFile(file) {
  if (!/pdf$/i.test(file.type) && !/\.pdf$/i.test(file.name)) return toast('That isn’t a PDF file.');
  history.replaceState(null, '', location.pathname); // a local file has no address to come back to
  showStart({ title: 'Opening…', text: file.name, busy: true });
  openData(await file.arrayBuffer(), file.name);
}

async function openData(data, name) {
  closeDoc();
  const task = pdfjs.getDocument({
    data,
    cMapUrl: `${VENDOR}cmaps/`,
    cMapPacked: true,
    standardFontDataUrl: `${VENDOR}standard_fonts/`,
    wasmUrl: `${VENDOR}wasm/`,
    useWasm: false, // the extension's script policy has no wasm; PDF.js ships plain-JS image decoders for this
    enableXfa: false,
  });
  task.onPassword = (answer, reason) => {
    const pw = prompt(reason === pdfjs.PasswordResponses.INCORRECT_PASSWORD ? 'Wrong password. Try again:' : 'This PDF needs a password:');
    if (pw == null) task.destroy();
    else answer(pw);
  };
  let doc;
  try {
    doc = await task.promise;
  } catch (e) {
    if (e?.name === 'PasswordException' || task.destroyed) return showStart({ title: 'The PDF stayed locked.' });
    return showStart({ title: 'This file could not be read as a PDF.', text: String(e?.message || e), actions: [openAnother()] });
  }
  state.doc = doc;
  const info = (await doc.getMetadata().catch(() => null))?.info;
  const title = goodTitle(info?.Title) || name.replace(/\.pdf$/i, '');
  document.title = title;
  el.docName.textContent = title;
  el.docName.title = name;
  document.documentElement.dataset.doc = doc.fingerprints?.[0] || name;
  await buildPages(doc);
  layout(hashPage() || 1);
  el.viewer.focus({ preventScroll: true });
}

function closeDoc() {
  state.near?.disconnect();
  state.seen?.disconnect();
  for (const p of state.pages) p.task?.cancel();
  state.doc?.destroy();
  state.gen += 1; // renders still in flight for the old document stop at their next check
  Object.assign(state, { doc: null, pages: [], current: 0, text: { checked: 0, found: 0, warned: false } });
  el.viewer.replaceChildren();
  el.pageInfo.textContent = '';
  document.body.classList.remove('has-doc');
  delete document.documentElement.dataset.doc;
}

// ---------- Pages ----------

async function buildPages(doc) {
  const first = await doc.getPage(1);
  const vp = first.getViewport({ scale: 1 });
  state.base = { w: vp.width, h: vp.height };
  const byEl = new Map();
  state.pages = Array.from({ length: doc.numPages }, (_, i) => {
    const p = { n: i + 1, size: { ...state.base }, near: false, gen: 0, busy: 0, task: null, tc: null };
    p.el = h('div', { class: 'pdf-page', dataset: { index: i, label: `p. ${i + 1}` } });
    byEl.set(p.el, p);
    return p;
  });
  el.start.hidden = true;
  el.viewer.hidden = false;
  document.body.classList.add('has-doc');
  el.viewer.replaceChildren(...state.pages.map((p) => p.el));
  // Pages near the screen get drawn; pages far away give their memory back.
  state.near = new IntersectionObserver(
    (entries) => {
      for (const e of entries) {
        const p = byEl.get(e.target);
        p.near = e.isIntersecting;
        if (p.near) render(p);
        else release(p);
      }
    },
    { root: el.viewer, rootMargin: '120% 0px' },
  );
  // "Visible" = at least half of the page, or half of the screen: what reading mode counts as being read.
  state.seen = new IntersectionObserver(
    (entries) => {
      for (const e of entries) {
        const screen = e.rootBounds?.height || el.viewer.clientHeight;
        e.target.classList.toggle('visible', e.intersectionRatio >= 0.5 || e.intersectionRect.height >= screen * 0.5);
      }
    },
    { root: el.viewer, threshold: Array.from({ length: 11 }, (_, i) => i / 10) },
  );
  for (const p of state.pages) {
    state.near.observe(p.el);
    state.seen.observe(p.el);
  }
}

const fitScale = () => clamp(Math.min(el.viewer.clientWidth - PAD * 2, FIT_WIDTH) / state.base.w, MIN_SCALE, MAX_SCALE);

function zoom(factor) {
  if (!state.doc) return;
  state.scale = clamp((state.fit ? fitScale() : state.scale) * factor, MIN_SCALE, MAX_SCALE);
  state.fit = false;
  layout();
}

/** Size every page for the current zoom, keep the reader's place, and redraw what is on screen. */
function layout(goToPage) {
  if (!state.doc) return;
  const anchor = goToPage ? { n: goToPage, f: 0 } : placeInPage();
  state.width = el.viewer.clientWidth;
  state.renderScale = state.fit ? fitScale() : state.scale;
  state.gen += 1;
  for (const p of state.pages) {
    release(p);
    sizePage(p);
  }
  el.zoomFit.setAttribute('aria-pressed', String(state.fit));
  el.zoomOut.disabled = !state.fit && state.scale <= MIN_SCALE;
  el.zoomIn.disabled = !state.fit && state.scale >= MAX_SCALE;
  const target = state.pages[clamp(anchor.n, 1, state.pages.length) - 1].el;
  el.viewer.scrollTop = target.offsetTop - PAD / 2 + anchor.f * target.offsetHeight;
  for (const p of state.pages) if (p.near) render(p);
  updatePageInfo();
}

function sizePage(p) {
  const s = state.renderScale;
  p.el.style.width = `${Math.floor(p.size.w * s)}px`;
  p.el.style.height = `${Math.floor(p.size.h * s)}px`;
  p.el.style.setProperty('--total-scale-factor', s); // PDF.js's text layer sizes its text from this
}

function placeInPage() {
  const p = state.pages[state.current - 1] || state.pages[0];
  const f = p.el.offsetHeight ? (el.viewer.scrollTop + PAD / 2 - p.el.offsetTop) / p.el.offsetHeight : 0;
  return { n: p.n, f: clamp(f, 0, 1) };
}

async function render(p) {
  const gen = state.gen;
  if (p.gen === gen || p.busy === gen) return;
  p.busy = gen;
  try {
    const page = await state.doc.getPage(p.n);
    if (gen !== state.gen || !p.near) return;
    const own = page.getViewport({ scale: 1 }); // pages can differ in size from the first one
    if (Math.abs(own.width - p.size.w) > 0.5 || Math.abs(own.height - p.size.h) > 0.5) {
      p.size = { w: own.width, h: own.height };
      sizePage(p);
    }
    const viewport = page.getViewport({ scale: state.renderScale });
    const dpr = Math.min(devicePixelRatio || 1, 3);
    const canvas = h('canvas', { 'aria-hidden': 'true' });
    canvas.width = Math.floor(viewport.width * dpr);
    canvas.height = Math.floor(viewport.height * dpr);
    p.task = page.render({ canvas, viewport, transform: dpr === 1 ? undefined : [dpr, 0, 0, dpr, 0, 0] });
    const tc = p.tc || (p.tc = await page.getTextContent());
    if (!('text' in p.el.dataset)) noteText(p, pageText(tc.items));
    const layer = h('div', { class: 'textLayer' });
    await Promise.all([p.task.promise, new pdfjs.TextLayer({ textContentSource: tc, container: layer, viewport }).render()]);
    if (gen !== state.gen || !p.near) return;
    p.el.replaceChildren(canvas, layer);
    p.gen = gen;
  } catch (e) {
    if (e?.name !== 'RenderingCancelledException' && gen === state.gen) {
      p.el.dataset.failed = '';
      console.warn(`Page ${p.n} could not be drawn:`, e);
    }
  } finally {
    if (p.busy === gen) p.busy = 0;
    p.task = null;
  }
}

function release(p) {
  p.task?.cancel();
  p.task = null;
  p.gen = 0;
  p.busy = 0;
  p.tc = null;
  if (p.el.firstChild) p.el.replaceChildren();
}

// The page's words in reading order, lines kept, hyphenated line breaks joined again.
function pageText(items) {
  let s = '';
  for (const it of items) {
    if (typeof it.str !== 'string') continue; // marked-content markers
    s += it.str;
    if (it.hasEOL) s += '\n';
  }
  return s
    .replace(/(\p{L})-\n(\p{Ll})/gu, '$1$2')
    .replace(/[ \t\u00a0]+/g, ' ')
    .replace(/ ?\n ?/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function noteText(p, text) {
  p.el.dataset.text = text;
  const t = state.text;
  t.checked += 1;
  if (text.length >= 20) t.found += 1;
  if (t.checked >= 3 && t.found === 0 && !t.warned) {
    t.warned = true;
    toast('This PDF has no selectable text (it looks scanned), so look-ups and reading notes can’t work here.', { timeout: 10_000 });
  }
}

function updatePageInfo() {
  state.raf = 0;
  if (!state.pages.length) return;
  const line = el.viewer.scrollTop + el.viewer.clientHeight / 3;
  let n = 1;
  for (const p of state.pages) {
    if (p.el.offsetTop > line) break;
    n = p.n;
  }
  if (n === state.current) return;
  state.current = n;
  el.pageInfo.textContent = `${n} / ${state.pages.length}`;
  history.replaceState(null, '', `${location.pathname}${location.search}#page=${n}`);
}

// ---------- Start screen and helpers ----------

function showStart({ title = 'Open a PDF to read it with the helper', text, actions, busy = false } = {}) {
  closeDoc();
  el.viewer.hidden = true;
  el.start.hidden = false;
  el.docName.textContent = '';
  const welcome = !text && !actions && !busy;
  el.start.replaceChildren(
    h(
      'div',
      { class: 'start-card', 'aria-busy': String(busy) },
      icon(busy ? 'clock' : 'book'),
      h('strong', {}, title),
      text && h('span', {}, text),
      welcome && h('span', {}, 'Select a word or a passage to look it up, and start a reading session for page notes — the same as on archive.org.'),
      welcome && h('button', { class: 'btn primary', type: 'button', onclick: () => el.fileInput.click() }, 'Choose a PDF…'),
      welcome && h('span', { class: 'small muted' }, 'or drop a PDF file anywhere on this page. Scanned PDFs without a text layer can be read, but not looked up.'),
      actions && h('div', { class: 'row' }, actions),
    ),
  );
}

const hashPage = () => Number(/(?:^|&)page=(\d+)/.exec(location.hash.slice(1))?.[1]) || 0;

const openAnother = () => h('button', { class: 'btn', type: 'button', onclick: () => el.fileInput.click() }, 'Open another PDF…');

function nameFrom(url) {
  const last = url.pathname.split('/').filter(Boolean).pop() || '';
  try {
    return decodeURIComponent(last) || url.hostname;
  } catch {
    return last || url.hostname;
  }
}

// Many PDFs carry a useless title ("Microsoft Word - draft3.docx", "untitled"): then the file name is better.
function goodTitle(t) {
  t = (t || '').trim();
  return t.length >= 3 && !/^(untitled|microsoft (word|powerpoint)\b|document\d*$)/i.test(t) && !/\.(docx?|pptx?|pdf|tex|indd|dvi)$/i.test(t) ? t : '';
}
