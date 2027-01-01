// Library: every book's map (what you read, session by session), lookups, session recaps,
// and mixed spaced practice. Reads and writes chrome.storage through lib/store.js only.
import { pageTrail, readPages, recapMarkdown, renderRecap } from './lib/recap.js';
import { deleteBook, deleteLookups, deleteSessions, dueCount, getAll, gradeItem, importBackup, INTERVAL_DAYS, migrate, norm, onStoreChange, pickRound, practiceItems, renameBook } from './lib/store.js';
import { $, applyTheme, copyText, download, formatDate, h, icon, pageUrl, KINDS, plural, richText, safeName, timeAgo, toast } from './lib/ui.js';

const state = {
  data: null,
  view: { kind: 'book', id: null, tab: 'map', openSession: null },
  query: '',
  filter: 'all',
  open: new Set(), // expanded lookup rows
  selected: new Set(), // checked lookup rows
  round: null, // practice round in progress
};

const NO_BOOK = 'none';
const bookById = (id) => state.data.books.find((b) => b.id === id) || null;
const inBook = (id) => (x) => (x.bookId ?? null) === (id === NO_BOOK ? null : id);
const hasLoose = () => state.data.lookups.some((l) => !l.bookId) || state.data.sessions.some((s) => !s.bookId);
const openPage = (p) => pageUrl(p.url) && window.open(p.url, '_blank', 'noopener');

init();

async function init() {
  await migrate();
  state.data = await getAll();
  applyTheme(state.data.settings.theme);
  const wanted = location.hash.match(/session=([\w-]+)/)?.[1];
  const session = wanted && state.data.sessions.find((s) => s.id === wanted);
  if (session) {
    state.view = { kind: 'book', id: session.bookId || NO_BOOK, tab: 'sessions', openSession: session.id };
    state.scrollTo = session.id;
  }
  else if (location.hash === '#practice') state.view = { kind: 'practice' };
  else state.view.id = state.data.currentBookId || [...state.data.books].sort(byRecent)[0]?.id || (hasLoose() ? NO_BOOK : null);
  bindTop();
  render();
  onStoreChange(async () => {
    state.data = await getAll();
    if (!state.round) render();
  });
}

const byRecent = (a, b) => (b.updatedAt || '').localeCompare(a.updatedAt || '');

function go(view) {
  state.view = view;
  state.scrollTo = view.openSession || null;
  state.query = '';
  $('#search').value = '';
  state.selected.clear();
  state.round = null;
  if (!state.scrollTo) scrollTo({ top: 0 });
  render();
}

function render() {
  renderNav();
  const main = $('#libMain');
  const content = state.query ? searchView() : state.view.kind === 'practice' ? practiceView() : state.view.id ? bookView(state.view.id) : welcome();
  main.replaceChildren(...[content].flat(Infinity).filter(Boolean));
  if (state.scrollTo) $(`[data-session="${CSS.escape(state.scrollTo)}"]`)?.scrollIntoView({ block: 'start' });
  state.scrollTo = null; // once; later re-renders keep the reader's scroll position
}

// ---------- Navigation ----------

function navItem({ current, title, sub, onclick }) {
  return h('button', { class: 'nav-item', type: 'button', 'aria-current': current ? 'true' : null, onclick }, h('span', { class: 't' }, title), sub && h('span', { class: 's' }, sub));
}

function renderNav() {
  const { books, lookups, sessions } = state.data;
  const items = practiceItems(state.data);
  const due = dueCount(items);
  const counts = (id) => `${plural(lookups.filter(inBook(id)).length, 'lookup')} · ${plural(sessions.filter(inBook(id)).length, 'session')}`;
  const nav = [
    navItem({
      current: state.view.kind === 'practice' && !state.query,
      title: due ? `Practice · ${due}` : 'Practice',
      sub: !items.length ? 'Cards appear as you read' : due ? `${plural(due, 'card')} ready` : 'All caught up',
      onclick: () => go({ kind: 'practice' }),
    }),
    h('h2', {}, 'Books'),
    ...[...books].sort(byRecent).map((b) => navItem({ current: state.view.kind === 'book' && state.view.id === b.id && !state.query, title: b.title, sub: counts(b.id), onclick: () => go({ kind: 'book', id: b.id, tab: 'map' }) })),
    hasLoose() && navItem({ current: state.view.id === NO_BOOK && !state.query, title: 'Not in a book', sub: counts(NO_BOOK), onclick: () => go({ kind: 'book', id: NO_BOOK, tab: 'lookups' }) }),
    !books.length && h('p', { class: 'small muted', style: 'padding:0 10px' }, 'Books you create in the side panel show up here.'),
  ];
  $('#libNav').replaceChildren(...nav.filter(Boolean));
}

function welcome() {
  return h(
    'div',
    { class: 'empty' },
    icon('library'),
    h('strong', {}, 'Your library is empty'),
    h('span', {}, 'Open the side panel on a page you are reading, create a book at the top, and look something up.'),
  );
}

// ---------- Book ----------

function bookView(id) {
  const book = bookById(id);
  if (!book && id !== NO_BOOK) return welcome();
  const lookups = state.data.lookups.filter(inBook(id));
  const sessions = state.data.sessions.filter(inBook(id));
  const pagesNoted = sessions.reduce((n, s) => n + readPages(s).length, 0);
  const last = [...lookups.map((l) => l.createdAt), ...sessions.map((s) => s.endedAt || s.startedAt)].sort().at(-1);
  const tab = state.view.tab || 'map';
  const tabBtn = (name, label) => h('button', { type: 'button', role: 'tab', 'aria-selected': String(tab === name), onclick: () => go({ kind: 'book', id, tab: name }) }, label);
  return [
    h(
      'div',
      { class: 'book-head' },
      h('div', {}, h('h2', {}, book ? book.title : 'Not in a book'), book?.author && h('p', { class: 'by' }, book.author)),
      book &&
        h(
          'div',
          { class: 'actions' },
          h('button', { class: 'btn ghost', type: 'button', onclick: () => editBook(book) }, 'Rename'),
          h('button', { class: 'btn ghost danger', type: 'button', onclick: () => removeBook(book, lookups.length, sessions.length) }, 'Delete'),
        ),
    ),
    h(
      'div',
      { class: 'stats' },
      stat(lookups.length, 'lookup'),
      stat(sessions.length, 'session'),
      stat(pagesNoted, 'page', ' noted'),
      last && h('span', { class: 'muted' }, `last read ${timeAgo(last)}`),
    ),
    h('nav', { class: 'tabs', role: 'tablist' }, tabBtn('map', 'Map'), tabBtn('lookups', 'Lookups'), tabBtn('sessions', 'Sessions')),
    tab === 'map' ? mapView(id, sessions) : tab === 'lookups' ? lookupsView(lookups, book) : sessionsView(sessions, book),
  ];
}

const stat = (n, word, tail = '') => h('span', {}, h('b', {}, n), `${n === 1 ? word : `${word}s`}${tail}`);
const sessionWhen = (s) => [formatDate(s.startedAt), readPages(s).length && plural(readPages(s).length, 'page')].filter(Boolean).join(' · ');

// The one map per book: every session in order, each page as one line.
function mapView(id, sessions) {
  if (!sessions.length) {
    return h('div', { class: 'empty' }, icon('book'), h('strong', {}, 'No reading sessions yet'), h('span', {}, 'Start one from the Read tab in the side panel. Each page you read becomes one line here.'));
  }
  return h(
    'div',
    { class: 'map' },
    h('p', { class: 'muted' }, 'What you have read in this book, session by session. Open a session for its recap and questions.'),
    [...sessions]
      .sort((a, b) => a.startedAt.localeCompare(b.startedAt))
      .map((s) => {
        const pages = readPages(s);
        return h(
          'div',
          { class: 'map-session' },
          h(
            'button',
            { type: 'button', onclick: () => go({ kind: 'book', id, tab: 'sessions', openSession: s.id }) },
            h('span', { class: 'when' }, sessionWhen(s)),
            h('div', { class: 'title' }, s.recap?.title || s.title || 'Reading session'),
          ),
          pages.length ? pageTrail(pages, openPage) : s.recap?.overview && h('p', { class: 'small muted' }, s.recap.overview),
        );
      }),
  );
}

function lookupsView(lookups, book) {
  const kinds = ['all', 'word', 'phrase', 'sentence', 'paragraph', 'entity', 'qa'];
  const count = (k) => (k === 'all' ? lookups.length : lookups.filter((l) => l.type === k).length);
  const list = lookups.filter((l) => state.filter === 'all' || l.type === state.filter).reverse();
  const selected = list.filter((l) => state.selected.has(l.id)).map((l) => l.id);
  return [
    h(
      'div',
      { class: 'toolbar' },
      h(
        'div',
        { class: 'chips' },
        kinds
          .filter((k) => k === 'all' || count(k))
          .map((k) =>
            h(
              'button',
              {
                class: 'chip',
                type: 'button',
                'aria-pressed': String(state.filter === k),
                onclick: () => {
                  state.filter = k;
                  render();
                },
              },
              `${k === 'all' ? 'All' : `${KINDS[k]}s`} ${count(k)}`,
            ),
          ),
      ),
      h('span', { class: 'spacer' }),
      selected.length > 0 && h('button', { class: 'btn danger', type: 'button', onclick: () => removeLookups(selected) }, icon('trash'), `Delete ${selected.length}`),
      list.length > 0 && h('button', { class: 'btn', type: 'button', onclick: () => exportCsv(list, book) }, icon('download'), 'CSV'),
    ),
    list.length ? h('div', { class: 'rows' }, list.map(lookupRow)) : h('p', { class: 'muted' }, 'Nothing here yet.'),
  ];
}

function lookupRow(l) {
  const open = state.open.has(l.id);
  const text = !open && l.text.length > 140 ? `${l.text.slice(0, 139)}…` : l.text;
  return h(
    'div',
    {
      class: `row-item${open ? ' open' : ''}`,
      onclick: (e) => {
        if (e.target.closest('input, button, a')) return;
        open ? state.open.delete(l.id) : state.open.add(l.id);
        render();
      },
    },
    h('input', {
      type: 'checkbox',
      'aria-label': `Select “${l.text.slice(0, 40)}”`,
      checked: state.selected.has(l.id),
      onchange: (e) => {
        e.target.checked ? state.selected.add(l.id) : state.selected.delete(l.id);
        render();
      },
    }),
    h('span', { class: 't' }, text),
    h('span', { class: 'd' }, [KINDS[l.type], l.pageLabel, formatDate(l.createdAt)].filter(Boolean).join(' · ')),
    l.headline && h('span', { class: 'h' }, l.headline),
    open &&
      h(
        'div',
        { class: 'detail' },
        l.body && h('div', {}, richText(l.body)),
        l.examples?.length > 0 && h('ul', {}, l.examples.map((x) => h('li', {}, h('i', {}, x)))),
        l.related?.length > 0 && h('p', { class: 'small' }, `Similar: ${l.related.join(' · ')}`),
        l.more && h('div', {}, richText(l.more)),
        l.context && h('p', { class: 'small muted' }, `Seen in: “${l.context}”`),
        pageUrl(l.url) && h('a', { class: 'small', href: l.url, target: '_blank', rel: 'noopener' }, 'Open the page'),
      ),
  );
}

function sessionsView(sessions, book) {
  if (!sessions.length) return h('p', { class: 'muted' }, 'No sessions yet. Start one from the Read tab in the side panel.');
  const lookups = state.data.lookups;
  return h(
    'div',
    { class: 'feed' },
    [...sessions].reverse().map((s) => {
      const body = h('div');
      const fill = () =>
        body.childElementCount ||
        body.append(
          renderRecap(s, { lookups, onOpenPage: openPage }),
          h(
            'div',
            { class: 'recap-actions', style: 'margin-top:16px' },
            h('button', { class: 'btn', type: 'button', onclick: () => copyText(recapMarkdown(s, { lookups, bookTitle: book?.title })) }, icon('copy'), 'Copy as Markdown'),
            h('button', { class: 'btn danger', type: 'button', onclick: () => removeSession(s) }, icon('trash'), 'Delete'),
          ),
        );
      const open = state.view.openSession === s.id;
      if (open) fill();
      return h(
        'details',
        { class: 'session-card', 'data-session': s.id, open: open || null, ontoggle: (e) => e.currentTarget.open && fill() },
        h('summary', {}, h('span', { class: 't' }, s.recap?.title || s.title || 'Reading session'), h('span', { class: 'd' }, sessionWhen(s))),
        body,
      );
    }),
  );
}

// ---------- Practice: mixed, spaced recall (1 → 3 → 7 → 14 → 30 days) ----------

function practiceView() {
  const items = practiceItems(state.data);
  const r = state.round;
  if (!r) {
    const due = dueCount(items);
    const next = items.filter((i) => i.review && i.review.due > Date.now()).sort((a, b) => a.review.due - b.review.due)[0];
    return [
      h('div', { class: 'book-head' }, h('div', {}, h('h2', {}, 'Practice'), h('p', { class: 'by' }, 'Six cards at a time, mixed from all your books. A card comes back after 1, 3, 7, 14, then 30 days.'))),
      !items.length
        ? h('div', { class: 'empty' }, icon('sparkle'), h('strong', {}, 'Nothing to practice yet'), h('span', {}, 'Words you look up and the questions from your reading sessions become cards here.'))
        : h(
            'div',
            { class: 'flash-card' },
            h('p', { class: 'front q' }, due ? `${plural(due, 'card')} ready` : 'All caught up'),
            h('p', { class: 'hint' }, due ? 'Answer in your head before you reveal. Getting it wrong is part of how it sticks.' : next ? `The next card is due ${timeUntil(next.review.due)}.` : ''),
            h('div', {}, h('button', { class: 'btn primary', type: 'button', disabled: !due, onclick: () => startRound(items) }, icon('play'), 'Start')),
          ),
    ];
  }
  const item = r.items[r.i];
  if (!item) {
    return h(
      'div',
      { class: 'flash-card' },
      h('p', { class: 'front q' }, 'Round done'),
      h('p', { class: 'hint' }, `${plural(r.done, 'card')} reviewed. Coming back to them later is what makes them last.`),
      h(
        'div',
        { class: 'inline', style: 'justify-content:center' },
        h('button', { class: 'btn primary', type: 'button', onclick: () => go({ kind: 'practice' }) }, 'Finish'),
      ),
    );
  }
  const box = item.review?.box ?? -1;
  return [
    h('div', { class: 'progress', role: 'progressbar', 'aria-valuemin': 0, 'aria-valuemax': r.items.length, 'aria-valuenow': r.i }, h('i', { style: `width:${(r.i / r.items.length) * 100}%` })),
    h(
      'div',
      { class: 'flash-card' },
      h('p', { class: 'small muted' }, item.kind === 'lookup' ? 'What does it mean here?' : item.source || 'Question'),
      h('p', { class: `front${item.kind === 'question' ? ' q' : ''}` }, item.front),
      item.kind === 'lookup' && item.hint && h('p', { class: 'hint' }, marked(item.hint, item.front)),
      r.revealed
        ? h('div', { class: 'back' }, item.back && h('p', {}, h('strong', {}, item.back)), item.extra && h('div', {}, richText(item.extra)))
        : h('div', {}, h('button', { class: 'btn primary', type: 'button', onclick: reveal }, 'Show answer'), h('p', { class: 'small muted', style: 'margin-top:8px' }, 'Space to reveal · 1 / 2 / 3 to grade')),
    ),
    r.revealed &&
      h(
        'div',
        { class: 'grade' },
        gradeButton('again', 'Again', 'later today'),
        gradeButton('hard', 'Hard', 'tomorrow'),
        gradeButton('good', 'Got it', `in ${plural(INTERVAL_DAYS[Math.min(box + 1, INTERVAL_DAYS.length - 1)], 'day')}`),
      ),
  ];
}

function startRound(items) {
  state.round = { items: pickRound(items), i: 0, revealed: false, done: 0 };
  render();
}

function reveal() {
  state.round.revealed = true;
  render();
}

const gradeButton = (grade, label, when) => h('button', { class: `btn${grade === 'good' ? ' primary' : ''}`, type: 'button', onclick: () => gradeCard(grade) }, label, h('small', {}, when));

async function gradeCard(grade) {
  const r = state.round;
  const item = r.items[r.i];
  item.review = (await gradeItem(item.key, grade))[item.key];
  if (grade === 'again') r.items.push(item); // see it again in this round
  r.i += 1;
  r.done += 1;
  r.revealed = false;
  if (r.i >= r.items.length) state.data = await getAll();
  render();
}

addEventListener('keydown', (e) => {
  const r = state.round;
  if (!r || !r.items[r.i] || e.target.closest('input, textarea')) return;
  if (!r.revealed && (e.key === ' ' || e.key === 'Enter')) {
    e.preventDefault();
    reveal();
  } else if (r.revealed && ['1', '2', '3'].includes(e.key)) gradeCard(['again', 'hard', 'good'][Number(e.key) - 1]);
});

function marked(sentence, term) {
  const i = sentence.toLowerCase().indexOf(term.toLowerCase());
  return i < 0 ? `“${sentence}”` : ['“', sentence.slice(0, i), h('mark', {}, sentence.slice(i, i + term.length)), sentence.slice(i + term.length), '”'];
}

function timeUntil(ts) {
  const days = Math.ceil((ts - Date.now()) / 86_400_000);
  return days <= 0 ? 'later today' : days === 1 ? 'tomorrow' : `in ${days} days`;
}

// ---------- Search ----------

function searchView() {
  const q = norm(state.query);
  const hit = (s) => norm(s).includes(q);
  const lookups = state.data.lookups.filter((l) => hit(l.text) || hit(l.headline) || hit(l.body)).reverse();
  const notes = state.data.sessions.flatMap((s) => readPages(s).filter((p) => hit(p.gist) || p.points?.some(hit)).map((p) => ({ s, p })));
  return [
    h('h2', {}, `Results for “${state.query}”`),
    lookups.length > 0 && [h('p', { class: 'divider' }, plural(lookups.length, 'lookup')), h('div', { class: 'rows' }, lookups.map(lookupRow))],
    notes.length > 0 && [
      h('p', { class: 'divider' }, plural(notes.length, 'page note')),
      h(
        'ol',
        { class: 'trail' },
        notes.map(({ s, p }) => h('li', {}, h('span', { class: 'label' }, `${bookById(s.bookId)?.title || 'Not in a book'} · ${p.label}`), h('p', { class: 'gist' }, p.gist))),
      ),
    ],
    !lookups.length && !notes.length && h('p', { class: 'muted' }, 'No matches.'),
  ];
}

// ---------- Changes ----------

async function removeLookups(ids) {
  if (!(await confirmDialog(`Delete ${plural(ids.length, 'lookup')}?`, 'This can’t be undone.', 'Delete'))) return;
  await deleteLookups(ids);
  ids.forEach((id) => state.selected.delete(id));
  toast(`${plural(ids.length, 'lookup')} deleted`);
}

async function removeSession(s) {
  if (!(await confirmDialog('Delete this session?', 'Its recap and page notes will be gone. This can’t be undone.', 'Delete'))) return;
  await deleteSessions([s.id]);
  toast('Session deleted');
}

async function removeBook(book, nLookups, nSessions) {
  const detail = `${plural(nLookups, 'lookup')} and ${plural(nSessions, 'session')} will be deleted with it. This can’t be undone. Export a backup first if you might want them.`;
  if (!(await confirmDialog(`Delete “${book.title}”?`, detail, 'Delete book'))) return;
  await deleteBook(book.id);
  go({ kind: 'book', id: [...state.data.books].filter((b) => b.id !== book.id).sort(byRecent)[0]?.id || null, tab: 'map' });
  toast('Book deleted');
}

function editBook(book) {
  const dlg = $('#dialog');
  const title = h('input', { type: 'text', value: book.title, required: true, maxlength: 120 });
  const author = h('input', { type: 'text', value: book.author || '', maxlength: 80 });
  dlg.replaceChildren(
    h(
      'form',
      { method: 'dialog' },
      h('h2', {}, 'Rename book'),
      h('label', { class: 'field' }, h('span', {}, 'Title'), title),
      h('label', { class: 'field' }, h('span', {}, 'Author'), author),
      h('div', { class: 'inline', style: 'justify-content:flex-end' }, h('button', { class: 'btn', value: 'cancel', formnovalidate: true }, 'Cancel'), h('button', { class: 'btn primary', value: 'ok' }, 'Save')),
    ),
  );
  dlg.onclose = () => dlg.returnValue === 'ok' && title.value.trim() && renameBook(book.id, { title: title.value.trim(), author: author.value.trim() });
  dlg.returnValue = ''; // Esc keeps the previous value otherwise
  dlg.showModal();
}

function confirmDialog(title, text, action) {
  const dlg = $('#dialog');
  dlg.replaceChildren(
    h(
      'form',
      { method: 'dialog' },
      h('h2', {}, title),
      h('p', { class: 'muted' }, text),
      h('div', { class: 'inline', style: 'justify-content:flex-end' }, h('button', { class: 'btn', value: 'cancel', autofocus: true }, 'Cancel'), h('button', { class: 'btn primary', value: 'ok', style: 'background:var(--bad)' }, action)),
    ),
  );
  dlg.returnValue = ''; // Esc must never count as "yes" left over from the previous dialog
  dlg.showModal();
  return new Promise((resolve) => (dlg.onclose = () => resolve(dlg.returnValue === 'ok')));
}

// ---------- Export / import ----------

function bindTop() {
  const menu = $('#exportMenu');
  const btn = $('#exportBtn');
  const setMenu = (open) => {
    menu.hidden = !open;
    btn.setAttribute('aria-expanded', String(open));
  };
  btn.onclick = (e) => {
    e.stopPropagation();
    setMenu(menu.hidden);
  };
  document.addEventListener('click', () => setMenu(false));
  menu.onclick = (e) => {
    const act = e.target.dataset.act;
    if (!act) return;
    setMenu(false);
    const id = state.view.kind === 'book' ? state.view.id : null;
    const book = bookById(id);
    if (act === 'md') {
      if (!id) return toast('Open a book first');
      download(`${safeName(book?.title || 'Not in a book')}.md`, bookMarkdown(id), 'text/markdown');
    } else if (act === 'csv') {
      if (!id) return toast('Open a book first');
      exportCsv(state.data.lookups.filter(inBook(id)), book);
    } else if (act === 'print') print();
    else if (act === 'json') {
      const { books, lookups, sessions, reviews } = state.data;
      download(`reading-helper-backup-${new Date().toISOString().slice(0, 10)}.json`, JSON.stringify({ app: 'contextual-learning-extension', version: 2, exportedAt: new Date().toISOString(), books, lookups, sessions, reviews }, null, 2), 'application/json');
    } else if (act === 'import') $('#importFile').click();
  };
  $('#importFile').onchange = async (e) => {
    const file = e.target.files[0];
    e.target.value = '';
    if (!file) return;
    try {
      await importBackup(JSON.parse(await file.text()));
      toast('Backup restored (existing items were kept)');
    } catch (err) {
      toast(`Could not restore: ${err.message}`);
    }
  };
  let t;
  $('#search').oninput = (e) => {
    clearTimeout(t);
    t = setTimeout(() => {
      state.query = e.target.value.trim();
      render();
    }, 150);
  };
}

function exportCsv(lookups, book) {
  // a leading = + - @ would run as a formula in Excel: prefix it with '
  const cell = (v) => {
    const s = String(v ?? '');
    return `"${(/^[=+\-@\t\r]/.test(s) ? `'${s}` : s).replace(/"/g, '""')}"`;
  };
  const rows = [['date', 'book', 'type', 'text', 'meaning', 'explanation', 'page', 'url'], ...lookups.map((l) => [l.createdAt, book?.title || '', KINDS[l.type] || l.type, l.text, l.headline, l.body, l.pageLabel, l.url])];
  download(`${safeName(book?.title || 'lookups')}.csv`, `\uFEFF${rows.map((r) => r.map(cell).join(',')).join('\r\n')}`, 'text/csv');
}

function bookMarkdown(id) {
  const book = bookById(id);
  const lookups = state.data.lookups.filter(inBook(id));
  const sessions = state.data.sessions.filter(inBook(id)).sort((a, b) => a.startedAt.localeCompare(b.startedAt));
  const out = [`# ${book?.title || 'Not in a book'}${book?.author ? ` — ${book.author}` : ''}`, ''];
  for (const s of sessions) out.push(recapMarkdown(s, { lookups }));
  if (lookups.length) {
    out.push('## Lookups', '');
    for (const l of lookups) out.push(`- **${l.text}**${l.headline ? ` — ${l.headline}` : ''}`);
  }
  return out.join('\n');
}
