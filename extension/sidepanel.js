// Side panel: look up what you select, ask follow-ups, and run reading sessions.
// It is the only page that calls the server; content scripts just report selections and pages.
import { api, friendly, health } from './lib/api.js';
import { readPages, recapMarkdown, renderRecap } from './lib/recap.js';
import { addBook, deleteLookups, findCachedLookup, getAll, migrate, norm, now, onStoreChange, saveLookup, saveSession, setCurrentBook, setSettings, uid } from './lib/store.js';
import { $, applyTheme, clock, copyText, formatDate, h, httpUrl, icon, KINDS, pageUrl, plural, richText, speak, timeAgo, toast } from './lib/ui.js';

const el = Object.fromEntries(
  ['bookPicker', 'bookSelect', 'statusDot', 'settingsBtn', 'newBook', 'newTitle', 'newAuthor', 'newCancel', 'settings', 'langSeg', 'autoLookup', 'themeSeg', 'serverUrl', 'serverInfo', 'openLibrary', 'notice', 'tabLookup', 'tabRead', 'readClock', 'viewLookup', 'viewRead', 'feed', 'feedEmpty', 'askForm', 'askInput'].map((id) => [id, document.getElementById(id)]),
);

const state = {
  windowId: null,
  books: [],
  bookId: null,
  settings: null,
  lookups: [], // stored lookups (all books)
  sessions: [], // stored sessions (all books)
  cards: [], // what the feed shows, newest first
  inflight: null, // AbortController of the running explanation
  session: null, // the reading session in progress
  recapView: null, // a finished session being shown
  server: null,
  notices: new Map(),
};

const currentBook = () => state.books.find((b) => b.id === state.bookId) || null;
const pick = (o, keys) => Object.fromEntries(keys.filter((k) => o[k] !== undefined).map((k) => [k, o[k]]));

init();

async function init() {
  await migrate();
  state.windowId = (await chrome.windows.getCurrent()).id;
  const data = await getAll();
  Object.assign(state, { books: data.books, bookId: data.currentBookId, settings: data.settings, lookups: data.lookups, sessions: data.sessions });
  applyTheme(state.settings.theme);
  el.settingsBtn.append(icon('sliders'));
  el.bookPicker.prepend(icon('book'));
  bindControls();
  renderBooks();
  renderSettings();
  loadFeed();
  await resumeSession();
  renderRead();
  checkServer();
  broadcastMode();
  chrome.runtime.onMessage.addListener(onMessage);
  chrome.storage.session.onChanged.addListener((c) => c.pendingLookup?.newValue && takePending());
  takePending();
  onStoreChange(onExternalChange);
  addEventListener('pagehide', () => broadcastMode(false));
  addEventListener('focus', () => state.server?.down && checkServer());
  refreshPdfHint();
  chrome.tabs.onActivated.addListener((a) => a.windowId === state.windowId && refreshPdfHint());
  chrome.tabs.onUpdated.addListener((_id, change, tab) => change.status === 'complete' && tab.active && tab.windowId === state.windowId && refreshPdfHint());
}

// ---------- Messages from content scripts ----------

// A session stays on the tab *and* the site it started on: following a link to your webmail sends nothing.
const readingFor = (tabId, origin) => {
  const s = state.session;
  return !!s && !s.ending && s.tabId === tabId && (!origin || origin === s.origin);
};
const modeFor = (tabId, origin) => ({ lookup: state.settings.autoLookup, reading: readingFor(tabId, origin), origin: state.session?.origin || null });

function onMessage(msg, sender, reply) {
  const tab = sender.tab;
  if (!tab || tab.windowId !== state.windowId) return false; // another window has its own panel
  if (msg.type === 'hello') {
    reply(modeFor(tab.id, sender.origin));
    if (tab.active) refreshPdfHint();
  } else if (msg.type === 'lookup') {
    const ok = tab.active && state.settings.autoLookup && lookupBudget(); // the tab in front, when auto-explain is on
    reply({ ok });
    if (ok) runLookup(msg);
  } else if (msg.type === 'page') {
    const ok = readingFor(tab.id, sender.origin) && roomForPage();
    reply({ ok });
    if (ok) addPage(msg);
  }
  return false;
}

// Selections from pages: at most 20 a minute, whatever a page tries.
const recentLookups = [];
function lookupBudget() {
  const t = Date.now();
  while (recentLookups.length && t - recentLookups[0] > 60_000) recentLookups.shift();
  if (recentLookups.length < 20) {
    recentLookups.push(t);
    return true;
  }
  if (t - (state.budgetToastAt || 0) > 60_000) {
    state.budgetToastAt = t;
    toast('Paused: more than 20 lookups in a minute.');
  }
  return false;
}

async function broadcastMode(on = true) {
  const tabs = await chrome.tabs.query({ windowId: state.windowId });
  for (const t of tabs) chrome.tabs.sendMessage(t.id, { type: 'mode', ...(on ? modeFor(t.id) : { lookup: false, reading: false }) }).catch(() => {});
}

// ---------- PDFs ----------
// The browser's own PDF viewer keeps extensions out, so the helper opens PDFs in its own reader (reader.html).

const READER = chrome.runtime.getURL('reader.html');
const openPdfFile = () => chrome.tabs.create({ url: READER });

async function refreshPdfHint() {
  const info = await activeTabInfo();
  if (info?.pdf && httpUrl(info.url)) showPdfHint(info.url);
  else hideNotice('pdf');
}

function showPdfHint(url) {
  showNotice('pdf', 'info', [
    h('strong', {}, 'This tab is a PDF.'),
    h('span', {}, 'The browser’s PDF viewer keeps the helper out. Open it in the helper’s PDF reader to look things up and take reading notes.'),
    h('div', {}, h('button', { class: 'btn primary', type: 'button', id: 'openInReader', onclick: () => openInReader(url) }, icon('book'), 'Open in PDF reader')),
  ]);
}

// No permission prompt here: the reader usually can fetch the PDF already, and asks for the site only if it can't.
async function openInReader(url) {
  const tab = await activeTab();
  hideNotice('pdf');
  if (tab) chrome.tabs.update(tab.id, { url: `${READER}?src=${encodeURIComponent(url)}` });
}

// Keyboard shortcut / right-click → background stores the selection for us.
async function takePending() {
  const { pendingLookup: p } = await chrome.storage.session.get('pendingLookup');
  if (!p || p.windowId !== state.windowId || Date.now() - p.at > 30_000) return;
  await chrome.storage.session.remove('pendingLookup');
  runLookup(p);
}

// ---------- Look up ----------

const guessType = (text) => {
  const n = text.split(/\s+/).length;
  return n === 1 ? 'word' : n <= 4 ? 'phrase' : 'sentence';
};
const isQuote = (c) => c.type === 'sentence' || c.type === 'paragraph';

function loadFeed() {
  const fresh = state.cards.filter((c) => !c.past && c.bookId === state.bookId);
  const freshIds = new Set(fresh.map((c) => c.id));
  const past = state.bookId ? state.lookups.filter((l) => l.bookId === state.bookId && !freshIds.has(l.id)).slice(-20).reverse() : [];
  state.cards = [...fresh, ...past.map((l) => ({ ...l, status: 'done', saved: true, past: true }))];
  renderFeed();
}

function renderFeed() {
  const fresh = state.cards.filter((c) => !c.past);
  const past = state.cards.filter((c) => c.past);
  const divider = past.length > 0 && h('p', { class: 'divider', id: 'pastDivider' }, fresh.length ? 'Earlier in this book' : 'Recently in this book');
  el.feed.replaceChildren(...[...fresh.map(cardEl), divider, ...past.map(cardEl)].filter(Boolean));
  renderEmpty();
}

function renderEmpty() {
  const empty = state.cards.length === 0;
  el.feedEmpty.hidden = !empty;
  if (!empty) return;
  const auto = state.settings.autoLookup;
  el.feedEmpty.replaceChildren(
    icon('select'),
    h('strong', {}, auto ? 'Select a word or a passage on the page' : 'Select text, then press Alt+Shift+E'),
    h('span', {}, auto ? 'What it means here shows up in this panel.' : 'Or right-click the selection → Explain.'),
    h('span', { class: 'small' }, 'Questions about it? Ask below.'),
    h('button', { class: 'btn ghost', type: 'button', id: 'openPdf', onclick: openPdfFile }, 'Reading a PDF? Open it here'),
  );
}

function putCard(card) {
  const node = cardEl(card);
  const old = el.feed.querySelector(`[data-id="${CSS.escape(card.id)}"]`);
  if (old) old.replaceWith(node);
  else el.feed.prepend(node);
  renderEmpty();
}

function dropCard(card) {
  state.cards = state.cards.filter((c) => c !== card);
  el.feed.querySelector(`[data-id="${CSS.escape(card.id)}"]`)?.remove();
  if (!state.cards.some((c) => c.past)) $('#pastDivider')?.remove();
  renderEmpty();
}

function flash(id) {
  const node = el.feed.querySelector(`[data-id="${CSS.escape(id)}"]`);
  if (!node) return;
  node.classList.remove('flash');
  void node.offsetWidth;
  node.classList.add('flash');
  node.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
}

const iconBtn = (name, label, onclick) => h('button', { class: 'icon-btn', type: 'button', 'aria-label': label, title: label, onclick }, icon(name));

function cardEl(c) {
  const loading = c.status === 'loading';
  const meta = [c.pageLabel, c.fromHistory ? 'from your notes' : c.past ? timeAgo(c.createdAt) : null, !c.bookId && c.status === 'done' ? 'not saved' : null].filter(Boolean).join(' · ');
  const subject =
    c.type === 'qa'
      ? h('p', { class: 'headline' }, c.text)
      : isQuote(c)
        ? h('p', { class: 'quote', title: 'Show all', onclick: (e) => e.currentTarget.classList.toggle('open') }, c.text)
        : h('h3', { class: 'term' }, c.text, c.ipa && h('span', { class: 'ipa' }, c.ipa));
  return h(
    'article',
    { class: 'card', dataset: { id: c.id }, style: `--kind: var(--k-${Object.hasOwn(KINDS, c.type) ? c.type : 'qa'})`, 'aria-busy': loading ? 'true' : null },
    h('header', { class: 'card-head' }, h('span', { class: 'kind' }, loading ? (c.type === 'qa' ? 'Thinking…' : 'Explaining…') : (Object.hasOwn(KINDS, c.type) && KINDS[c.type]) || 'Note'), meta && h('span', { class: 'meta' }, meta)),
    subject,
    loading && h('div', { class: 'skeleton', 'aria-hidden': 'true' }, h('i'), h('i'), h('i')),
    c.status === 'error' &&
      h('div', { class: 'error' }, c.error, ' ', h('button', { class: 'btn ghost', type: 'button', onclick: () => (c.type === 'qa' ? ask(c.text, c) : runLookup({ ...c, fresh: true })) }, 'Try again')),
    c.status === 'done' && cardBody(c),
    c.status === 'done' && cardActions(c),
  );
}

function cardBody(c) {
  if (c.type === 'qa') return h('div', { class: 'body' }, richText(c.body));
  return [
    c.headline && h('p', { class: 'headline' }, c.headline),
    c.body && h('div', { class: 'body' }, richText(c.body)),
    c.examples?.length > 0 && h('ul', { class: 'examples' }, c.examples.map((x) => h('li', {}, x))),
    c.related?.length > 0 && h('p', { class: 'related' }, h('b', {}, 'Similar: '), c.related.join(' · ')),
    c.showMore && c.more && h('div', { class: 'more' }, richText(c.more)),
  ];
}

function cardActions(c) {
  const plain = [c.text, c.headline, c.body].filter(Boolean).join('\n');
  if (c.type === 'qa') return h('footer', { class: 'card-actions' }, iconBtn('copy', 'Copy', () => copyText(`${c.text}\n\n${c.body}`)), h('span', { class: 'spacer' }), iconBtn('trash', 'Delete', () => removeCard(c)));
  return h(
    'footer',
    { class: 'card-actions' },
    h('button', { class: 'btn ghost', type: 'button', 'aria-expanded': String(!!c.showMore), onclick: () => toggleMore(c) }, icon('sparkle'), c.moreLoading ? 'Loading…' : c.showMore ? 'Less' : 'More detail'),
    iconBtn('sound', 'Read aloud', () => speak(c.text)),
    iconBtn('copy', 'Copy', () => copyText(plain)),
    c.fromHistory && h('button', { class: 'btn ghost', type: 'button', title: 'Ask again using this page as context', onclick: () => runLookup({ ...c, fresh: true }) }, 'Explain here'),
    h('span', { class: 'spacer' }),
    iconBtn('trash', 'Delete', () => removeCard(c)),
  );
}

async function runLookup(sel) {
  const text = (sel.text || '').replace(/\s+/g, ' ').trim();
  if (!text) return;
  selectTab('lookup');
  const same = state.cards.find((c) => !c.past && c.type !== 'qa' && norm(c.text) === norm(text) && c.status !== 'error');
  if (same && !sel.fresh) return flash(same.id);
  if (sel.fresh && sel.id) {
    const old = state.cards.find((c) => c.id === sel.id);
    if (old) dropCard(old);
  }
  state.inflight?.abort(); // the reader moved on: cancel the previous answer (the server stops paying for it too)
  const card = {
    id: uid(),
    bookId: state.bookId,
    type: guessType(text),
    text,
    context: sel.context || '',
    url: sel.url || '',
    pageLabel: sel.pageLabel || '',
    language: state.settings.language,
    createdAt: now(),
    status: 'loading',
  };
  state.cards.unshift(card);
  putCard(card);
  scrollTo({ top: 0, behavior: 'smooth' });
  if (state.session && !state.session.ending) {
    state.session.lookupIds.push(card.id);
    saveDraft();
  }

  if (!sel.fresh) {
    const hit = await findCachedLookup(text, card.language);
    if (hit && card.status === 'loading') {
      Object.assign(card, pick(hit, ['type', 'headline', 'body', 'examples', 'related', 'ipa', 'more']), { status: 'done', fromHistory: true });
      putCard(card);
      return persist(card);
    }
  }
  const ctl = new AbortController();
  state.inflight = ctl;
  try {
    const r = await api('/api/explain', { text, context: card.context, language: card.language }, { signal: ctl.signal });
    delete r._degraded;
    Object.assign(card, r, { status: 'done' });
    persist(card);
  } catch (e) {
    if (e.code === 'aborted') return dropCard(card);
    Object.assign(card, { status: 'error', error: friendly(e) });
    if (e.code === 'offline') checkServer();
  } finally {
    if (state.inflight === ctl) state.inflight = null;
  }
  putCard(card);
}

async function persist(card) {
  if (!card.bookId) return;
  await saveLookup(card);
  card.saved = true;
}

async function toggleMore(c) {
  if (c.more) {
    c.showMore = !c.showMore;
    return putCard(c);
  }
  if (c.moreLoading) return;
  c.moreLoading = true;
  putCard(c);
  try {
    const r = await api('/api/expand', { text: c.text, type: c.type, context: c.context, language: c.language });
    c.more = r.body;
    c.showMore = true;
    persist(c);
  } catch (e) {
    toast(friendly(e));
  } finally {
    c.moreLoading = false;
    putCard(c);
  }
}

function removeCard(c) {
  const index = state.cards.indexOf(c);
  dropCard(c);
  if (c.saved) deleteLookups([c.id]);
  toast('Deleted', {
    action: 'Undo',
    onAction: () => {
      state.cards.splice(Math.max(0, index), 0, c);
      renderFeed();
      if (c.saved) saveLookup(c);
    },
  });
}

async function ask(question, retryCard) {
  if (retryCard) dropCard(retryCard);
  selectTab('lookup');
  const card = { id: uid(), bookId: state.bookId, type: 'qa', text: question, body: '', language: state.settings.language, createdAt: now(), status: 'loading' };
  state.cards.unshift(card);
  putCard(card);
  scrollTo({ top: 0, behavior: 'smooth' });
  const context = state.cards.filter((c) => c.type !== 'qa' && c.status === 'done').slice(0, 4).map((c) => ({ text: c.text, note: c.headline || '' }));
  if (state.session) readPages(state.session).slice(-3).forEach((p) => context.push({ text: p.label, note: p.gist }));
  try {
    const r = await api('/api/ask', { question, context, language: card.language });
    Object.assign(card, { body: r.answer, status: 'done' });
    persist(card);
  } catch (e) {
    Object.assign(card, { status: 'error', error: friendly(e) });
  }
  putCard(card);
}

// ---------- Books, settings, server ----------

function renderBooks() {
  const options = [
    h('option', { value: '' }, 'Not saving'),
    state.books.length > 0 && h('optgroup', { label: 'Books' }, state.books.map((b) => h('option', { value: b.id }, b.author ? `${b.title} — ${b.author}` : b.title))),
    h('option', { value: '__new' }, '＋ New book…'),
  ];
  el.bookSelect.replaceChildren(...options.filter(Boolean));
  el.bookSelect.value = state.bookId || '';
  el.bookPicker.title = state.bookId ? 'Lookups and sessions are saved to this book' : 'Lookups are not saved';
}

function renderSettings() {
  const s = state.settings;
  for (const b of el.langSeg.children) b.setAttribute('aria-pressed', String(b.dataset.v === s.language));
  for (const b of el.themeSeg.children) b.setAttribute('aria-pressed', String(b.dataset.v === s.theme));
  el.autoLookup.checked = s.autoLookup;
  if (document.activeElement !== el.serverUrl) el.serverUrl.value = s.serverUrl;
}

async function updateSettings(patch) {
  state.settings = await setSettings(patch);
  renderSettings();
}

function toggleSheet(name, open) {
  const sheet = el[name];
  const show = open ?? sheet.hidden;
  for (const other of [el.settings, el.newBook]) other.hidden = true;
  sheet.hidden = !show;
  el.settingsBtn.setAttribute('aria-expanded', String(name === 'settings' && show));
  if (show) scrollTo({ top: 0, behavior: 'smooth' });
}

async function checkServer() {
  try {
    state.server = await health();
  } catch (e) {
    state.server = { down: true, error: e };
  }
  renderStatus();
}

function renderStatus() {
  const s = state.server;
  clearInterval(state.serverRetry);
  if (s.down || !s.ok) {
    el.statusDot.dataset.state = 'down';
    el.statusDot.title = s.down ? 'Server not running' : s.problem;
    el.serverInfo.textContent = s.down ? 'Not reachable.' : s.problem;
    showNotice('server', 'bad', [
      h('strong', {}, s.down ? 'The local server is not running.' : 'The server needs one more setting.'),
      s.down ? h('span', {}, 'In the ', h('code', {}, 'server'), ' folder run ', h('code', {}, 'npm start'), '.') : h('span', {}, s.problem, '. Edit ', h('code', {}, 'server/.env'), ' and restart.'),
      h('div', {}, h('button', { class: 'btn', type: 'button', onclick: checkServer }, icon('reload'), 'Check again')),
    ]);
    if (s.down) state.serverRetry = setInterval(checkServer, 15_000);
    return;
  }
  hideNotice('server');
  const mock = s.provider === 'mock';
  el.statusDot.dataset.state = mock ? 'mock' : 'ok';
  el.statusDot.title = mock ? 'Mock mode: canned answers. Set a model in server/.env.' : `Connected: ${s.provider} · ${s.model}`;
  el.serverInfo.textContent = mock ? 'Mock mode — canned answers, no model is called. Set LLM_PROVIDER in server/.env.' : `Connected · ${s.provider} · ${s.model}`;
}

function showNotice(key, tone, content) {
  state.notices.set(key, { tone, content });
  renderNotice();
}

function hideNotice(key) {
  state.notices.delete(key);
  renderNotice();
}

function renderNotice() {
  const last = [...state.notices.values()].at(-1);
  el.notice.hidden = !last;
  if (!last) return;
  el.notice.dataset.tone = last.tone;
  el.notice.replaceChildren(...last.content);
}

function selectTab(name) {
  const lookup = name === 'lookup';
  el.tabLookup.setAttribute('aria-selected', String(lookup));
  el.tabRead.setAttribute('aria-selected', String(!lookup));
  el.viewLookup.hidden = !lookup;
  el.viewRead.hidden = lookup;
  el.askForm.hidden = !lookup;
}

function bindControls() {
  el.tabLookup.onclick = () => selectTab('lookup');
  el.tabRead.onclick = () => selectTab('read');
  el.settingsBtn.onclick = () => toggleSheet('settings');
  addEventListener('keydown', (e) => e.key === 'Escape' && toggleSheet('settings', false));

  el.bookSelect.onchange = async () => {
    const v = el.bookSelect.value;
    if (v === '__new') {
      el.bookSelect.value = state.bookId || '';
      toggleSheet('newBook', true);
      const guess = await activeTabInfo();
      if (guess?.title && !el.newTitle.value) {
        const [title, author] = guess.title.split(' : ');
        el.newTitle.value = title.trim();
        if (author && !el.newAuthor.value) el.newAuthor.value = author.replace(/,\s*\d{4}-\d{4}$/, '').trim();
      }
      el.newTitle.focus();
      el.newTitle.select();
      return;
    }
    state.bookId = v || null;
    await setCurrentBook(state.bookId);
    loadFeed();
    renderRead();
  };
  el.newCancel.onclick = () => toggleSheet('newBook', false);
  el.newBook.onsubmit = async (e) => {
    e.preventDefault();
    const book = await addBook({ title: el.newTitle.value, author: el.newAuthor.value });
    // the storage listener may have added it already
    Object.assign(state, { books: [...state.books.filter((b) => b.id !== book.id), book], bookId: book.id });
    await setCurrentBook(book.id);
    // what was looked up just before, while "Not saving", goes into the new book
    const loose = state.cards.filter((c) => !c.past && !c.bookId && c.status === 'done');
    for (const c of loose) {
      c.bookId = book.id;
      await persist(c);
    }
    el.newBook.reset();
    toggleSheet('newBook', false);
    renderBooks();
    loadFeed();
    renderRead();
    toast(loose.length ? `Saving to “${book.title}”, with ${plural(loose.length, 'earlier lookup')}` : `Saving to “${book.title}”`);
  };

  el.langSeg.onclick = (e) => e.target.dataset.v && updateSettings({ language: e.target.dataset.v });
  el.themeSeg.onclick = (e) => {
    if (!e.target.dataset.v) return;
    updateSettings({ theme: e.target.dataset.v });
    applyTheme(e.target.dataset.v);
  };
  el.autoLookup.onchange = async () => {
    await updateSettings({ autoLookup: el.autoLookup.checked });
    broadcastMode();
    renderEmpty();
  };
  el.serverUrl.onchange = async () => {
    await updateSettings({ serverUrl: el.serverUrl.value.trim() || 'http://localhost:3000' });
    checkServer();
  };
  el.openLibrary.onclick = () => chrome.tabs.create({ url: chrome.runtime.getURL('library.html') });

  el.askForm.onsubmit = (e) => {
    e.preventDefault();
    const q = el.askInput.value.trim();
    if (!q) return;
    el.askInput.value = '';
    ask(q);
  };
}

async function activeTab() {
  const [tab] = await chrome.tabs.query({ active: true, windowId: state.windowId });
  return tab;
}

async function activeTabInfo() {
  const tab = await activeTab();
  return tab ? chrome.tabs.sendMessage(tab.id, { type: 'ping' }).catch(() => null) : null;
}

function onExternalChange(changes) {
  if (changes.books) {
    state.books = changes.books.newValue || [];
    renderBooks();
  }
  if (changes.currentBookId && (changes.currentBookId.newValue ?? null) !== state.bookId) {
    state.bookId = changes.currentBookId.newValue ?? null;
    renderBooks();
    loadFeed();
  }
  if (changes.settings) {
    state.settings = { ...state.settings, ...changes.settings.newValue };
    applyTheme(state.settings.theme);
    renderSettings();
  }
  if (changes.lookups) {
    state.lookups = changes.lookups.newValue || [];
    const ids = new Set(state.lookups.map((l) => l.id));
    state.cards.filter((c) => c.saved && !ids.has(c.id)).forEach(dropCard); // deleted in the library
  }
  if (changes.sessions) {
    state.sessions = changes.sessions.newValue || [];
    if (!state.session && !state.recapView) renderRead();
  }
}

// ---------- Reading session ----------

const DRAFT_KEY = 'activeSession';
const draftOf = (s) => ({ ...s, windowId: state.windowId, pages: s.pages.map(({ job, ...p }) => p) });
const saveDraft = () => state.session && chrome.storage.session.set({ [DRAFT_KEY]: draftOf(state.session) });
const clearDraft = () => chrome.storage.session.remove(DRAFT_KEY);

async function resumeSession() {
  const { [DRAFT_KEY]: draft } = await chrome.storage.session.get(DRAFT_KEY);
  if (!draft || draft.windowId !== state.windowId) return;
  state.session = draft;
  draft.pages.filter((p) => p.status === 'digesting').forEach(digest);
  if (!draft.ending) {
    chrome.tabs.sendMessage(draft.tabId, { type: 'reading', on: true, origin: draft.origin }).catch(() => {});
    startClock();
  }
}

function renderRead() {
  const view = state.recapView ? recapView(state.recapView) : !state.session ? idleView() : state.session.ending ? recallView() : activeView();
  el.viewRead.replaceChildren(...[view].flat().filter(Boolean));
}

function idleView() {
  const book = currentBook();
  const past = state.bookId ? state.sessions.filter((s) => s.bookId === state.bookId).slice(-5).reverse() : [];
  const minutes = state.settings.focusMinutes;
  const timer = h(
    'div',
    { class: 'seg', role: 'group', 'aria-label': 'Timer' },
    [0, 15, 25, 45].map((m) =>
      h(
        'button',
        {
          type: 'button',
          'aria-pressed': String(m === minutes),
          onclick: async () => {
            await updateSettings({ focusMinutes: m });
            renderRead();
          },
        },
        m ? `${m} min` : 'No timer',
      ),
    ),
  );
  return [
    h(
      'div',
      { class: 'read-intro' },
      h('h2', {}, 'Reading session'),
      h(
        'ol',
        { class: 'steps' },
        h('li', {}, 'Read as usual. Each page you stay on becomes a one-line note.'),
        h('li', {}, 'When you finish, write down what you remember.'),
        h('li', {}, 'Get a short recap and questions to check yourself.'),
      ),
      h('div', { class: 'field' }, h('span', {}, 'Timer'), timer),
      h('button', { class: 'btn primary wide', type: 'button', id: 'startBtn', onclick: startSession }, icon('play'), 'Start reading session'),
      !book && h('p', { class: 'small muted' }, 'Not saving: pick or create a book at the top to keep the recap.'),
      h('button', { class: 'btn ghost', type: 'button', onclick: openPdfFile }, 'Reading a PDF? Open it here'),
    ),
    past.length > 0 && h('p', { class: 'divider' }, 'Earlier sessions'),
    past.length > 0 &&
      h(
        'div',
        { class: 'past' },
        past.map((s) =>
          h(
            'button',
            { type: 'button', onclick: () => showRecap(s) },
            h('span', { class: 't' }, s.recap?.title || s.title || 'Reading session'),
            h('span', { class: 'small muted' }, [formatDate(s.startedAt), readPages(s).length && plural(readPages(s).length, 'page')].filter(Boolean).join(' · ')),
          ),
        ),
      ),
  ];
}

async function startSession() {
  const tab = await activeTab();
  const reply = tab && (await chrome.tabs.sendMessage(tab.id, { type: 'reading', on: true }).catch(() => null));
  if (reply?.pdf && httpUrl(reply.url)) return showPdfHint(reply.url); // the browser's PDF viewer can't be read
  if (!reply?.ok) {
    return showNotice('page', 'warn', [
      h('strong', {}, 'The helper can’t read this page yet.'),
      h('span', {}, 'Reload the page and press Start again. (Browser pages like chrome:// can’t be read.)'),
      h(
        'div',
        {},
        h(
          'button',
          {
            class: 'btn',
            type: 'button',
            onclick: () => {
              if (tab) chrome.tabs.reload(tab.id);
              hideNotice('page');
            },
          },
          icon('reload'),
          'Reload page',
        ),
      ),
    ]);
  }
  hideNotice('page');
  state.recapView = null;
  state.session = { id: uid(), bookId: state.bookId, tabId: tab.id, origin: new URL(reply.url).origin, title: reply.title || '', url: reply.url || '', startedAt: now(), plannedMin: state.settings.focusMinutes, pages: [], lookupIds: [] };
  saveDraft();
  startClock();
  renderRead();
}

function startClock() {
  clearInterval(state.tick);
  state.tick = setInterval(tick, 1000);
  tick();
}

function clockLabel(s) {
  const elapsed = (Date.now() - Date.parse(s.startedAt)) / 1000;
  const left = s.plannedMin ? s.plannedMin * 60 - elapsed : null;
  return { label: clock(left == null ? elapsed : Math.max(0, left)), over: left != null && left <= 0 };
}

function tick() {
  const s = state.session;
  if (!s || s.ending) return;
  const { label, over } = clockLabel(s);
  el.readClock.textContent = ` · ${label}`;
  const c = $('#clock');
  if (c) c.textContent = label;
  if (over) {
    toast('Time’s up — nice reading.');
    endSession();
  }
}

function activeView() {
  const s = state.session;
  const book = currentBook();
  return [
    h(
      'div',
      { class: 'session-bar' },
      h('span', { class: 'clock', id: 'clock' }, clockLabel(s).label),
      h('span', { class: 'what' }, `${s.plannedMin ? 'left' : 'so far'} · ${plural(readPages(s).length, 'page')} noted`, h('br'), book?.title || s.title || 'Current tab'),
      h('button', { class: 'btn primary', type: 'button', onclick: endSession }, 'Finish'),
    ),
    s.pages.length ? liveTrail(s) : h('div', { class: 'empty' }, h('strong', {}, 'Reading along…'), h('span', {}, 'Stay on a page for a few seconds and its note appears here.')),
  ];
}

function liveTrail(s) {
  return h(
    'ol',
    { class: 'trail', id: 'liveTrail' },
    s.pages.map((p) =>
      h(
        'li',
        { 'data-status': p.status },
        h('span', { class: 'label' }, p.label),
        p.status === 'digesting' && h('p', { class: 'gist muted' }, 'Taking notes…'),
        p.status === 'skipped' && h('p', { class: 'gist muted' }, 'No reading text here — skipped.'),
        p.status === 'error' && h('p', { class: 'gist' }, h('span', { class: 'muted' }, p.error, ' '), p.text && h('button', { class: 'btn ghost', type: 'button', onclick: () => digest(p) }, 'Retry')),
        p.status === 'done' && h('p', { class: 'gist' }, p.gist),
        p.status === 'done' && (p.points?.length > 0 || p.terms?.length > 0) &&
          h(
            'details',
            {},
            h('summary', {}, 'More'),
            p.points?.length > 0 && h('ul', {}, p.points.map((x) => h('li', {}, x))),
            p.terms?.length > 0 && h('p', { class: 'small' }, p.terms.map((t, i) => [i ? ' · ' : '', h('b', {}, t.term), t.note ? ` — ${t.note}` : ''])),
          ),
      ),
    ),
  );
}

function addPage(msg) {
  const s = state.session;
  if (s.pages.some((p) => p.key === msg.key)) return;
  const page = { key: msg.key, label: msg.label || `Page ${s.pages.length + 1}`, url: msg.url || '', text: msg.text, status: 'digesting' };
  s.pages.push(page);
  if (!s.title && msg.title) s.title = msg.title;
  digest(page);
}

const MAX_PAGES = 200;
function roomForPage() {
  const s = state.session;
  if (s.pages.length < MAX_PAGES) return true;
  if (!s.full) {
    s.full = true;
    toast(`This session has ${MAX_PAGES} pages. Finish it to get the recap.`);
  }
  return false;
}

// Two page notes at a time: enough for a two-page spread, never a burst.
const digestQueue = [];
let digesting = 0;

function digest(page) {
  page.status = 'digesting';
  rerenderSession();
  page.job = new Promise((done) => digestQueue.push(() => runDigest(page).finally(done)));
  pumpDigests();
  return page.job;
}

function pumpDigests() {
  while (digesting < 2 && digestQueue.length) {
    digesting += 1;
    digestQueue
      .shift()()
      .finally(() => {
        digesting -= 1;
        pumpDigests();
      });
  }
}

function runDigest(page) {
  const s = state.session;
  return api('/api/digest', { text: page.text, label: page.label, title: currentBook()?.title || s?.title || '', language: state.settings.language }, { timeout: 60_000 })
    .then((r) => {
      delete r._degraded;
      Object.assign(page, r, { status: r.skip ? 'skipped' : 'done' });
      delete page.text; // the note is kept, the page text is not
    })
    .catch((e) => Object.assign(page, { status: 'error', error: friendly(e) }))
    .finally(() => {
      saveDraft();
      rerenderSession();
    });
}

function rerenderSession() {
  if (state.session && !state.session.ending && !state.recapView) renderRead();
}

async function endSession() {
  const s = state.session;
  if (!s || s.ending) return;
  s.ending = true;
  s.endedAt = now();
  clearInterval(state.tick);
  el.readClock.textContent = '';
  chrome.tabs.sendMessage(s.tabId, { type: 'reading', on: false }).catch(() => {});
  selectTab('read');
  if (!s.pages.length) {
    state.session = null;
    clearDraft();
    renderRead();
    return toast('No pages were noted, so there is nothing to recap.');
  }
  saveDraft();
  renderRead();
  $('#recallText')?.focus();
}

function recallView() {
  const s = state.session;
  const input = h('textarea', { id: 'recallText', placeholder: 'This part was about…', maxlength: '1500' });
  return h(
    'div',
    { class: 'recall-box' },
    h('h2', {}, 'Before the recap: what do you remember?'),
    h('p', { class: 'muted' }, 'Write a sentence or two without looking back. Recalling first helps it stay with you for days, not minutes.'),
    input,
    h(
      'div',
      { class: 'inline' },
      h('button', { class: 'btn primary', type: 'button', onclick: () => makeRecap(input.value.trim()) }, 'Show my recap'),
      h('button', { class: 'btn ghost', type: 'button', onclick: () => makeRecap('') }, 'Skip'),
    ),
    h('p', { class: 'small muted' }, `${plural(s.pages.length, 'page')} captured`),
  );
}

async function makeRecap(recallText) {
  const s = state.session;
  el.viewRead.replaceChildren(h('div', { class: 'recall-box' }, h('h2', {}, 'Writing your recap…'), h('div', { class: 'skeleton' }, h('i'), h('i'), h('i'))));
  await Promise.allSettled(s.pages.map((p) => p.job));
  const failed = s.pages.filter((p) => p.status === 'error' && p.text);
  if (failed.length) await Promise.allSettled(failed.map(digest));
  const pages = readPages(s).map((p) => ({ label: p.label, gist: p.gist, points: p.points || [] }));
  if (!pages.length) {
    state.session = null;
    clearDraft();
    renderRead();
    return toast('None of the captured pages had reading text (covers or blank pages?).');
  }
  const lookups = state.cards.filter((c) => s.lookupIds.includes(c.id)).map((c) => c.text);
  const language = state.settings.language;
  try {
    const [recap, recall] = await Promise.all([
      api('/api/recap', { title: currentBook()?.title || s.title, pages, lookups, language }, { timeout: 90_000 }),
      recallText ? api('/api/recall', { recall: recallText, pages, language }, { timeout: 60_000 }).catch(() => null) : null,
    ]);
    delete recap._degraded;
    s.recap = recap;
    if (recallText) s.recall = { text: recallText, ...(recall ? pick(recall, ['covered', 'missed', 'tip']) : {}) };
  } catch (e) {
    el.viewRead.replaceChildren(
      h(
        'div',
        { class: 'recall-box' },
        h('h2', {}, 'The recap didn’t come through'),
        h('p', { class: 'muted' }, friendly(e)),
        h('div', { class: 'inline' }, h('button', { class: 'btn primary', type: 'button', onclick: () => makeRecap(recallText) }, 'Try again'), h('button', { class: 'btn ghost', type: 'button', onclick: () => finish(s) }, 'Keep page notes only')),
      ),
    );
    return;
  }
  finish(s);
}

async function finish(s) {
  const done = {
    ...pick(s, ['id', 'bookId', 'title', 'url', 'startedAt', 'endedAt', 'lookupIds', 'recap', 'recall']),
    pages: s.pages.map((p) => pick(p, ['key', 'label', 'url', 'skip', 'gist', 'points', 'terms', 'question'])),
  };
  done.recap ||= { title: '', overview: '', takeaways: [], questions: [] };
  done.bookId ||= state.bookId; // a book picked during the session still gets it
  if (done.bookId) await saveSession(done);
  else toast('Not saved: pick a book next time to keep recaps.');
  state.session = null;
  clearDraft();
  showRecap(done);
}

function showRecap(session) {
  state.recapView = session;
  selectTab('read');
  renderRead();
  scrollTo({ top: 0 });
}

function recapView(session) {
  const book = state.books.find((b) => b.id === session.bookId);
  const lookups = [...state.lookups, ...state.cards.filter((c) => !c.saved)];
  return [
    h('div', { class: 'recap-actions', style: 'margin-bottom:12px' }, h('button', { class: 'btn ghost', type: 'button', onclick: closeRecap }, '← Reading sessions')),
    renderRecap(session, {
      lookups,
      onOpenPage: async (p) => {
        const tab = await activeTab();
        if (tab && pageUrl(p.url)) chrome.tabs.update(tab.id, { url: p.url });
      },
    }),
    h(
      'div',
      { class: 'recap-actions', style: 'margin-top:18px' },
      h('button', { class: 'btn', type: 'button', onclick: () => copyText(recapMarkdown(session, { lookups, bookTitle: book?.title })) }, icon('copy'), 'Copy as Markdown'),
      h('button', { class: 'btn', type: 'button', onclick: () => chrome.tabs.create({ url: chrome.runtime.getURL(`library.html#session=${session.id}`) }) }, icon('library'), 'Open in library'),
    ),
  ];
}

function closeRecap() {
  state.recapView = null;
  renderRead();
}
