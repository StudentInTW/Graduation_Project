// Small DOM helpers shared by the side panel and the library.
// Model output is always inserted as text nodes (never innerHTML): web pages and models are untrusted.

export function h(tag, props = {}, ...children) {
  const el = document.createElement(tag);
  for (const [key, value] of Object.entries(props || {})) {
    if (value == null || value === false) continue;
    if (key === 'class') el.className = value;
    else if (key === 'text') el.textContent = value;
    else if (key === 'dataset') Object.assign(el.dataset, value);
    else if (key.startsWith('on') && typeof value === 'function') el.addEventListener(key.slice(2), value);
    else el.setAttribute(key, value === true ? '' : value);
  }
  for (const child of children.flat(Infinity)) {
    if (child == null || child === false || child === '') continue;
    el.append(child instanceof Node ? child : String(child));
  }
  return el;
}

export const $ = (selector, root = document) => root.querySelector(selector);

/** Render model text safely: blank-line paragraphs, "- " / "1. " lists, **bold**. */
export function richText(text = '') {
  const frag = document.createDocumentFragment();
  for (const block of String(text).replace(/\r/g, '').split(/\n{2,}/)) {
    let list = null;
    for (const line of block.split('\n').map((l) => l.trim()).filter(Boolean)) {
      const m = line.match(/^(?:[-•*]|(\d+)[.)])\s+(.*)$/);
      if (m) {
        const tag = m[1] ? 'OL' : 'UL';
        if (!list || list.tagName !== tag) frag.append((list = h(tag.toLowerCase())));
        list.append(h('li', {}, inline(m[2])));
      } else {
        list = null;
        frag.append(h('p', {}, inline(line)));
      }
    }
  }
  return frag;
}

const inline = (s) => s.split(/\*\*(.+?)\*\*/g).map((part, i) => (i % 2 ? h('strong', {}, part) : part));

export const KINDS = {
  word: 'Word',
  phrase: 'Phrase',
  sentence: 'Sentence',
  paragraph: 'Passage',
  entity: 'Name',
  qa: 'Question',
};

// ---------- Icons (24px grid, stroke) ----------

const ICONS = {
  book: [['path', 'M5 4.5A1.5 1.5 0 0 1 6.5 3H19v15H6.5A1.5 1.5 0 0 0 5 19.5z'], ['path', 'M5 19.5A1.5 1.5 0 0 0 6.5 21H19v-3']],
  sliders: [['path', 'M4 6h9M17 6h3M4 12h3M11 12h9M4 18h11M19 18h1'], ['circle', 15, 6, 2], ['circle', 9, 12, 2], ['circle', 17, 18, 2]],
  sound: [['path', 'M4 9.5v5h3.5L12 18.5v-13L7.5 9.5z'], ['path', 'M15.5 9a4 4 0 0 1 0 6M18 6.5a7.5 7.5 0 0 1 0 11']],
  copy: [['rect', 8.5, 8.5, 11, 11, 2], ['path', 'M15.5 8.5V6a1.5 1.5 0 0 0-1.5-1.5H6A1.5 1.5 0 0 0 4.5 6v8A1.5 1.5 0 0 0 6 15.5h2.5']],
  trash: [['path', 'M4.5 7h15M9.5 7V4.5h5V7M6.5 7l.9 12.5h9.2L17.5 7']],
  plus: [['path', 'M12 5v14M5 12h14']],
  sparkle: [['path', 'M12 3.5l1.7 4.8 4.8 1.7-4.8 1.7L12 16.5l-1.7-4.8L5.5 10l4.8-1.7zM18.5 15.5l.8 2.2 2.2.8-2.2.8-.8 2.2-.8-2.2-2.2-.8 2.2-.8z']],
  clock: [['circle', 12, 12, 8.5], ['path', 'M12 7.5V12l3 2']],
  library: [['path', 'M5 4.5v15M9.5 4.5v15M14 5l4.5 14.5']],
  select: [['path', 'M4 6h16M4 12h9M4 18h6'], ['path', 'M15.5 14.5l5 1.8-2.2.9-.9 2.3z']],
  check: [['path', 'M5 12.5l4.5 4.5L19 7.5']],
  x: [['path', 'M6.5 6.5l11 11M17.5 6.5l-11 11']],
  reload: [['path', 'M19.5 11.5a7.5 7.5 0 1 1-2.2-5.3M19.5 4.5v5h-5']],
  external: [['path', 'M14 4.5h5.5V10M19.5 4.5l-8 8M17.5 14v5.5h-13v-13H10']],
  download: [['path', 'M12 4.5v11M7.5 11l4.5 4.5 4.5-4.5M5 19.5h14']],
  play: [['path', 'M8 5.5v13l10-6.5z']],
  stop: [['rect', 6.5, 6.5, 11, 11, 2]],
};

export function icon(name, label) {
  const NS = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(NS, 'svg');
  const attrs = { viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', 'stroke-width': 1.8, 'stroke-linecap': 'round', 'stroke-linejoin': 'round', class: 'icon' };
  for (const [k, v] of Object.entries(attrs)) svg.setAttribute(k, v);
  if (label) svg.setAttribute('aria-label', label);
  else svg.setAttribute('aria-hidden', 'true');
  for (const [shape, ...a] of ICONS[name] || []) {
    const el = document.createElementNS(NS, shape);
    const keys = { path: ['d'], circle: ['cx', 'cy', 'r'], rect: ['x', 'y', 'width', 'height', 'rx'] }[shape];
    keys.forEach((k, i) => el.setAttribute(k, a[i]));
    svg.append(el);
  }
  return svg;
}

// ---------- Formatting ----------

export function timeAgo(iso) {
  const s = (Date.now() - Date.parse(iso)) / 1000;
  if (s < 45) return 'just now';
  if (s < 3600) return `${Math.round(s / 60)} min ago`;
  if (s < 86400) return `${Math.round(s / 3600)} h ago`;
  if (s < 7 * 86400) return `${Math.round(s / 86400)} d ago`;
  return formatDate(iso);
}

/** Only web addresses are opened or linked; anything else (javascript:, data:, chrome:) becomes ''. */
export const httpUrl = (u) => (typeof u === 'string' && /^https?:\/\//i.test(u) ? u : '');
// A page the reader was on: a web page, or a page in the helper's own PDF reader.
export const pageUrl = (u) => httpUrl(u) || (typeof u === 'string' && u.startsWith(chrome.runtime.getURL('reader.html')) ? u : '');

export const formatDate = (iso) => new Date(iso).toLocaleDateString('en', { year: 'numeric', month: 'short', day: 'numeric' }); // same language as the UI

export function formatDuration(ms) {
  const m = Math.max(1, Math.round(ms / 60000));
  return m < 60 ? `${m} min` : `${Math.floor(m / 60)} h ${m % 60} min`;
}

export const clock = (sec) => `${Math.floor(sec / 60)}:${String(Math.floor(sec % 60)).padStart(2, '0')}`;

export const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

// ---------- Feedback & utilities ----------

export function toast(message, { action, onAction, timeout = 4500 } = {}) {
  let box = document.getElementById('toasts');
  if (!box) document.body.append((box = h('div', { id: 'toasts', class: 'toasts', 'aria-live': 'polite' })));
  const el = h(
    'div',
    { class: 'toast', role: 'status' },
    h('span', {}, message),
    action &&
      h('button', {
        type: 'button',
        text: action,
        onclick: () => {
          el.remove();
          onAction?.();
        },
      }),
  );
  box.append(el);
  setTimeout(() => el.remove(), timeout);
}

export async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
    toast('Copied');
  } catch {
    toast('Could not copy');
  }
}

let speaking = null;
/** Read text aloud (toggle). */
export function speak(text, lang = 'en-US') {
  speechSynthesis.cancel();
  if (speaking === text) {
    speaking = null;
    return;
  }
  const u = new SpeechSynthesisUtterance(text);
  u.lang = lang;
  u.rate = 0.95;
  u.onend = u.onerror = () => {
    if (speaking === text) speaking = null;
  };
  speaking = text;
  speechSynthesis.speak(u);
}

export function applyTheme(theme = 'auto') {
  const dark = matchMedia('(prefers-color-scheme: dark)');
  const set = () => (document.documentElement.dataset.theme = theme === 'auto' ? (dark.matches ? 'dark' : 'light') : theme);
  set();
  dark.onchange = theme === 'auto' ? set : null;
}

export function download(filename, text, type = 'text/plain') {
  const url = URL.createObjectURL(new Blob([text], { type: `${type};charset=utf-8` }));
  h('a', { href: url, download: filename }).click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export const safeName = (s) => (s || 'export').replace(/[\\/:*?"<>|]+/g, ' ').trim().slice(0, 80);
