// Everything the extension remembers lives in chrome.storage.local (schema v2):
//   books        [{ id, title, author, createdAt, updatedAt }]
//   currentBookId  id | null  (null = "not saving")
//   lookups      [{ id, bookId, type, text, headline, body, examples, related, ipa, more, context, url, pageLabel, language, createdAt }]
//   sessions     [{ id, bookId, title, url, startedAt, endedAt, pages:[{ key, label, url, skip, gist, points, terms, question }],
//                   lookupIds, recap:{ title, overview, takeaways, questions }, recall:{ text, covered, missed, tip } }]
//   reviews      { [itemKey]: { box, due, last } }   (spaced practice)
//   settings     { language, autoLookup, focusMinutes, theme, serverUrl }
const local = chrome.storage.local;

export const DEFAULT_SETTINGS = { language: 'en', autoLookup: true, focusMinutes: 25, theme: 'auto', serverUrl: 'http://localhost:3000' };
export const INTERVAL_DAYS = [1, 3, 7, 14, 30]; // the 1 → 3 → 7 day rhythm, then wider
const DAY = 86_400_000;

export const uid = () => crypto.randomUUID();
export const now = () => new Date().toISOString();
export const norm = (s) => (s || '').toLowerCase().replace(/[^\p{L}\p{N}' ]+/gu, ' ').replace(/\s+/g, ' ').trim();
const pick = (o, keys) => Object.fromEntries(keys.filter((k) => o[k] !== undefined).map((k) => [k, o[k]]));

// ---------- Migration from v1 (books[].records / books[].knowledgeSessions with Mermaid maps) ----------

let migration = null;
export const migrate = () => (migration ||= runMigration());

async function runMigration() {
  const d = await local.get(null);
  if (d.schemaVersion >= 2) return;
  const toIso = (v) => {
    const t = typeof v === 'number' ? v : Date.parse(v); // v1 wrote ISO strings; accept epoch ms too
    return Number.isNaN(t) ? now() : new Date(t).toISOString();
  };
  const kindOf = (t) => ({ word: 'word', phrase: 'phrase', sentence: 'sentence', paragraph: 'paragraph', entity: 'entity' })[(t || '').toLowerCase()] || 'sentence';
  const fromRecord = (r, bookId) => {
    if (!r?.text) return null;
    if (r.interaction === 'follow-up') return { id: uid(), bookId, type: 'qa', text: r.text, body: r.explanation || '', createdAt: toIso(r.timestamp) };
    if (r.interaction && r.interaction !== 'highlight') return null; // "expand" / "page-read" logs carried no content
    return { id: uid(), bookId, type: kindOf(r.type), text: r.text, body: r.explanation || '', more: r.expandedExplanation || '', createdAt: toIso(r.timestamp) };
  };
  const oldBooks = Array.isArray(d.books) ? d.books.filter(Boolean) : [];
  const books = [];
  const lookups = [];
  const sessions = [];
  for (const b of oldBooks) {
    const id = b.id || uid();
    books.push({ id, title: b.title || 'Untitled', author: b.author || '', createdAt: toIso(b.createdAt), updatedAt: toIso(b.updatedAt || b.createdAt) });
    for (const r of b.records || []) {
      const l = fromRecord(r, id);
      if (l) lookups.push(l);
    }
    for (const s of b.knowledgeSessions || []) {
      sessions.push({
        id: uid(),
        bookId: id,
        startedAt: toIso(s.date),
        endedAt: toIso(s.date),
        pages: [],
        lookupIds: [],
        recap: { title: s.rootTopic || 'Reading session', overview: s.summary || '', takeaways: [], questions: [] },
        legacy: true,
      });
    }
  }
  for (const r of d.learningRecords || []) {
    const l = fromRecord(r, null);
    if (l) lookups.push(l);
  }
  const hadData = oldBooks.length || d.learningRecords?.length;
  await local.set({
    schemaVersion: 2,
    books,
    currentBookId: books.some((b) => b.id === d.currentBookId) ? d.currentBookId : null,
    lookups,
    sessions,
    reviews: {},
    settings: { ...DEFAULT_SETTINGS },
    ...(hadData ? { backupV1: { books: d.books ?? null, learningRecords: d.learningRecords ?? null } } : {}),
  });
  await local.remove(['learningRecords', 'focusedSessionRecords', 'knowledgeSessions', 'sidebarEnabled', 'openerTabId']);
}

// ---------- Reads ----------

export async function getAll() {
  await migrate();
  const d = await local.get(['books', 'currentBookId', 'lookups', 'sessions', 'reviews', 'settings']);
  return {
    books: d.books || [],
    currentBookId: d.currentBookId ?? null,
    lookups: d.lookups || [],
    sessions: d.sessions || [],
    reviews: d.reviews || {},
    settings: { ...DEFAULT_SETTINGS, ...d.settings },
  };
}

export async function getSettings() {
  const { settings } = await local.get('settings');
  return { ...DEFAULT_SETTINGS, ...settings };
}

/** Most recent saved explanation of the same text in the same language (saves a model call). */
export async function findCachedLookup(text, language = 'en') {
  const key = norm(text);
  const { lookups = [] } = await local.get('lookups');
  for (let i = lookups.length - 1; i >= 0; i--) {
    const l = lookups[i];
    if (l.type !== 'qa' && norm(l.text) === key && (l.language || 'en') === language && (l.headline || l.body)) return l;
  }
  return null;
}

/** Call fn() whenever another page (panel ↔ library) changes stored data. */
export function onStoreChange(fn) {
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === 'local') fn(changes);
  });
}

// ---------- Writes (serialised per page so our own writes never race) ----------

let queue = Promise.resolve();
function update(key, fn, fallback = []) {
  const run = queue.then(async () => {
    const current = (await local.get(key))[key] ?? structuredClone(fallback);
    const next = await fn(current);
    await local.set({ [key]: next });
    return next;
  });
  queue = run.catch(() => {});
  return run;
}

const upsert = (list, item) => {
  const i = list.findIndex((x) => x.id === item.id);
  if (i >= 0) list[i] = item;
  else list.push(item);
  return list;
};
const touchBook = (id) => id && update('books', (bs) => bs.map((b) => (b.id === id ? { ...b, updatedAt: now() } : b)));

export const setSettings = async (patch) => {
  const settings = { ...(await getSettings()), ...patch };
  await local.set({ settings });
  return settings;
};

/** Adds a book. The caller makes it current (after updating its own state, so its storage listener has nothing to undo). */
export async function addBook({ title, author = '' }) {
  const book = { id: uid(), title: title.trim(), author: author.trim(), createdAt: now(), updatedAt: now() };
  await update('books', (bs) => [...bs, book]);
  return book;
}

export const setCurrentBook = (id) => local.set({ currentBookId: id || null });

export const renameBook = (id, patch) => update('books', (bs) => bs.map((b) => (b.id === id ? { ...b, ...patch, updatedAt: now() } : b)));

export async function deleteBook(id) {
  await update('books', (bs) => bs.filter((b) => b.id !== id));
  await update('lookups', (ls) => ls.filter((l) => l.bookId !== id));
  await update('sessions', (ss) => ss.filter((s) => s.bookId !== id));
  const { currentBookId } = await local.get('currentBookId');
  if (currentBookId === id) await local.set({ currentBookId: null });
}

const LOOKUP_KEYS = ['id', 'bookId', 'type', 'text', 'headline', 'body', 'examples', 'related', 'ipa', 'more', 'context', 'url', 'pageLabel', 'language', 'createdAt'];

export async function saveLookup(card) {
  const record = pick(card, LOOKUP_KEYS);
  await update('lookups', (ls) => upsert(ls, record));
  await touchBook(record.bookId);
}

export const deleteLookups = (ids) => update('lookups', (ls) => ls.filter((l) => !ids.includes(l.id)));

export async function saveSession(session) {
  await update('sessions', (ss) => upsert(ss, structuredClone(session)));
  await touchBook(session.bookId);
}

export const deleteSessions = (ids) => update('sessions', (ss) => ss.filter((s) => !ids.includes(s.id)));

// ---------- Import (a backup file is outside data: every field is checked before it is stored) ----------

const TYPES = ['word', 'phrase', 'sentence', 'paragraph', 'entity', 'qa'];
const isId = (v) => typeof v === 'string' && /^[\w-]{1,64}$/.test(v);
const str = (v, max) => (typeof v === 'string' ? v.slice(0, max) : '');
const webUrl = (v) => (typeof v === 'string' && /^https?:\/\//i.test(v) ? v.slice(0, 2000) : '');
const iso = (v) => (typeof v === 'string' && !Number.isNaN(Date.parse(v)) ? new Date(v).toISOString() : now());
const strs = (v, n, max) => (Array.isArray(v) ? v.filter((x) => typeof x === 'string').slice(0, n).map((x) => x.slice(0, max)) : []);
const qa = (q) => ({ q: str(q?.q, 300), a: str(q?.a, 800) });

const cleanBook = (b) => ({ id: b.id, title: str(b.title, 200).trim() || 'Untitled', author: str(b.author, 120), createdAt: iso(b.createdAt), updatedAt: iso(b.updatedAt) });
const cleanLookup = (l) => ({
  id: l.id,
  bookId: isId(l.bookId) ? l.bookId : null,
  type: TYPES.includes(l.type) ? l.type : 'sentence',
  text: str(l.text, 2000),
  headline: str(l.headline, 300),
  body: str(l.body, 4000),
  examples: strs(l.examples, 4, 300),
  related: strs(l.related, 8, 80),
  ipa: str(l.ipa, 60),
  more: str(l.more, 6000),
  context: str(l.context, 1500),
  url: webUrl(l.url),
  pageLabel: str(l.pageLabel, 20),
  language: ['en', 'zh', 'both'].includes(l.language) ? l.language : 'en',
  createdAt: iso(l.createdAt),
});
const cleanPage = (p) => ({
  key: str(p?.key, 300),
  label: str(p?.label, 80),
  url: webUrl(p?.url),
  skip: Boolean(p?.skip),
  gist: str(p?.gist, 400),
  points: strs(p?.points, 3, 200),
  terms: Array.isArray(p?.terms) ? p.terms.slice(0, 3).map((t) => ({ term: str(t?.term, 60), note: str(t?.note, 160) })) : [],
  ...(p?.question ? { question: qa(p.question) } : {}),
});
const cleanSession = (s) => ({
  id: s.id,
  bookId: isId(s.bookId) ? s.bookId : null,
  title: str(s.title, 200),
  url: webUrl(s.url),
  startedAt: iso(s.startedAt),
  endedAt: iso(s.endedAt || s.startedAt),
  pages: Array.isArray(s.pages) ? s.pages.slice(0, 500).map(cleanPage) : [],
  lookupIds: strs(s.lookupIds, 500, 64).filter(isId),
  recap: { title: str(s.recap?.title, 200), overview: str(s.recap?.overview, 2000), takeaways: strs(s.recap?.takeaways, 6, 300), questions: Array.isArray(s.recap?.questions) ? s.recap.questions.slice(0, 6).map(qa) : [] },
  ...(s.recall?.text ? { recall: { text: str(s.recall.text, 2000), covered: strs(s.recall.covered, 6, 300), missed: strs(s.recall.missed, 6, 300), tip: str(s.recall.tip, 300) } } : {}),
  ...(s.legacy ? { legacy: true } : {}),
});
const cleanReviews = (r) =>
  Object.fromEntries(
    Object.entries(r && typeof r === 'object' ? r : {})
      .filter(([k, v]) => k.length <= 400 && Number.isFinite(v?.box) && Number.isFinite(v?.due))
      .map(([k, v]) => [k, { box: Math.min(Math.max(Math.trunc(v.box), 0), INTERVAL_DAYS.length - 1), due: v.due, last: Number.isFinite(v.last) ? v.last : 0 }]),
  );

/** Import a JSON backup made by the library's export: adds what is missing, keeps what exists. */
export async function importBackup(data) {
  if (!data || data.app !== 'contextual-learning-extension' || !Array.isArray(data.books)) throw new Error('Not a backup file from this extension');
  const valid = (list, clean) => (Array.isArray(list) ? list : []).filter((x) => isId(x?.id)).map(clean);
  const merge = (key, items) => update(key, (cur) => [...cur, ...items.filter((x) => !cur.some((c) => c.id === x.id))]);
  await merge('books', valid(data.books, cleanBook));
  await merge('lookups', valid(data.lookups, cleanLookup).filter((l) => l.text));
  await merge('sessions', valid(data.sessions, cleanSession));
  await update('reviews', (r) => ({ ...cleanReviews(data.reviews), ...r }), {});
}

// ---------- Spaced practice ----------

/** Things worth recalling later: looked-up words, phrases and names, and the recall questions of each page and session. */
export function practiceItems({ lookups, sessions, reviews }) {
  const items = [];
  const seen = new Set();
  for (const l of [...lookups].reverse()) {
    // newest first; the same word looked up twice is one card
    if (!['word', 'phrase', 'entity'].includes(l.type) || !(l.headline || l.body) || seen.has(norm(l.text))) continue;
    seen.add(norm(l.text));
    items.push({ key: `w:${norm(l.text)}`, kind: 'lookup', front: l.text, hint: l.context, back: l.headline, extra: l.body, bookId: l.bookId });
  }
  for (const s of sessions) {
    const source = s.recap?.title || s.title || 'Reading session';
    (s.recap?.questions || []).forEach((q, i) => q.q && items.push({ key: `q:${s.id}:${i}`, kind: 'question', front: q.q, back: q.a, bookId: s.bookId, source }));
    for (const p of s.pages || []) {
      if (!p.skip && p.question?.q) items.push({ key: `p:${s.id}:${p.key}`, kind: 'question', front: p.question.q, back: p.question.a, bookId: s.bookId, source: `${source} · ${p.label}` });
    }
  }
  return items.map((it) => ({ ...it, review: reviews[it.key] }));
}

/** A mixed round: overdue items first, topped up with new ones, shuffled so books and kinds interleave. */
export function pickRound(items, size = 6) {
  const t = Date.now();
  const due = items.filter((i) => i.review && i.review.due <= t).sort((a, b) => a.review.due - b.review.due);
  const fresh = items.filter((i) => !i.review);
  const round = [...due.slice(0, size), ...fresh.slice(0, Math.max(0, size - due.length))];
  for (let i = round.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [round[i], round[j]] = [round[j], round[i]];
  }
  return round;
}

export const dueCount = (items) => items.filter((i) => !i.review || i.review.due <= Date.now()).length;

export function gradeItem(key, grade) {
  return update(
    'reviews',
    (reviews) => {
      const box = reviews[key]?.box ?? -1;
      const next = grade === 'good' ? Math.min(box + 1, INTERVAL_DAYS.length - 1) : grade === 'hard' ? Math.max(box, 0) : 0;
      const days = grade === 'good' ? INTERVAL_DAYS[next] : grade === 'hard' ? 1 : 0;
      return { ...reviews, [key]: { box: next, due: Date.now() + days * DAY, last: Date.now() } };
    },
    {},
  );
}
