// How a finished reading session is shown — in the side panel and in the library.
// Replaces the v1 mind-map image: memory first, then the gist, a few points, recall questions,
// and a page-by-page trail of one-line notes (one sentence per page, never a diagram per page).
import { formatDate, formatDuration, h, pageUrl, plural, richText } from './ui.js';

const shortText = (s, n = 40) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);
export const readPages = (session) => (session.pages || []).filter((p) => !p.skip && p.gist);
const lookedUp = (session, lookups) => lookups.filter((l) => session.lookupIds?.includes(l.id));

export function renderRecap(session, { lookups = [], onOpenPage } = {}) {
  const r = session.recap || {};
  const pages = readPages(session);
  const looked = lookedUp(session, lookups);
  const minutes = !session.legacy && session.endedAt ? formatDuration(Date.parse(session.endedAt) - Date.parse(session.startedAt)) : null;
  const meta = [formatDate(session.startedAt), minutes, pages.length && plural(pages.length, 'page'), looked.length && plural(looked.length, 'lookup')].filter(Boolean).join(' · ');

  return h(
    'article',
    { class: 'recap' },
    h('header', { class: 'recap-head' }, h('h2', {}, r.title || session.title || 'Reading session'), h('p', { class: 'meta' }, meta)),
    session.recall?.text && recallResult(session.recall),
    r.overview && h('section', {}, h('h3', {}, 'In short'), h('div', { class: 'overview' }, richText(r.overview))),
    r.takeaways?.length > 0 && h('section', {}, h('h3', {}, 'Worth keeping'), h('ul', { class: 'points' }, r.takeaways.map((t) => h('li', {}, t)))),
    r.questions?.length > 0 &&
      h('section', {}, h('h3', {}, 'Check yourself'), h('div', { class: 'qa-list' }, r.questions.map((q) => h('details', {}, h('summary', {}, q.q), h('p', {}, q.a))))),
    pages.length > 0 && h('section', {}, h('h3', {}, 'Page by page'), pageTrail(pages, onOpenPage)),
    looked.length > 0 &&
      h('section', {}, h('h3', {}, 'You looked up'), h('div', { class: 'chips' }, looked.map((l) => h('span', { class: 'chip', title: l.headline || '' }, shortText(l.text))))),
    session.legacy && h('p', { class: 'muted small' }, 'Saved by version 1, so there are no page notes for this session.'),
  );
}

function recallResult(rc) {
  return h(
    'section',
    { class: 'recall-result' },
    h('h3', {}, 'From memory'),
    h('p', { class: 'yours' }, `“${rc.text}”`),
    rc.covered?.length > 0 && h('ul', { class: 'covered' }, rc.covered.map((x) => h('li', {}, x))),
    rc.missed?.length > 0 && h('ul', { class: 'missed' }, rc.missed.map((x) => h('li', {}, x))),
    rc.tip && h('p', { class: 'small muted' }, rc.tip),
  );
}

/** One line per page, in reading order. Details (points, names) stay folded. */
export function pageTrail(pages, onOpenPage) {
  return h(
    'ol',
    { class: 'trail' },
    pages.map((p) =>
      h(
        'li',
        {},
        onOpenPage && pageUrl(p.url)
          ? h('button', { class: 'page-link', type: 'button', title: 'Open this page', onclick: () => onOpenPage(p) }, p.label || 'Page')
          : h('span', { class: 'label' }, p.label || 'Page'),
        h('p', { class: 'gist' }, p.gist),
        (p.points?.length > 0 || p.terms?.length > 0) &&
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

export function recapMarkdown(session, { lookups = [], bookTitle = '' } = {}) {
  const r = session.recap || {};
  const out = [`## ${r.title || session.title || 'Reading session'}`, `*${[bookTitle, formatDate(session.startedAt)].filter(Boolean).join(' · ')}*`, ''];
  const rc = session.recall;
  if (rc?.text) {
    out.push(`**From memory:** ${rc.text}`);
    rc.covered?.forEach((x) => out.push(`- ✓ ${x}`));
    rc.missed?.forEach((x) => out.push(`- ○ ${x}`));
    out.push('');
  }
  if (r.overview) out.push(r.overview, '');
  if (r.takeaways?.length) out.push('**Worth keeping**', ...r.takeaways.map((t) => `- ${t}`), '');
  if (r.questions?.length) out.push('**Check yourself**', ...r.questions.flatMap((q) => [`- ${q.q}`, `  - ${q.a}`]), '');
  const pages = readPages(session);
  if (pages.length) out.push('**Page by page**', ...pages.map((p) => `- ${p.label}: ${p.gist}`), '');
  const looked = lookedUp(session, lookups);
  if (looked.length) out.push('**Looked up**', ...looked.map((l) => `- ${l.text}${l.headline ? ` — ${l.headline}` : ''}`), '');
  return out.join('\n');
}
