// Mock provider: answers every task with plausible, deterministic JSON built from the input.
// Lets the whole extension run (and be demoed or tested) without an API key.

const sentences = (t) => (t.replace(/\s+/g, ' ').match(/[^.!?]+[.!?]+["”’)]*/g) || [t]).map((s) => s.trim()).filter(Boolean);
const words = (t) => t.trim().split(/\s+/).filter(Boolean);
const short = (s = '', n) => (s.length > n ? `${s.slice(0, n - 1).trimEnd()}…` : s);
const STOP = new Set(['The', 'This', 'That', 'There', 'They', 'When', 'What', 'With', 'From', 'Page', 'Chapter', 'Then', 'And', 'But', 'Their', 'However']);

function wait(ms, signal) {
  return new Promise((resolve, reject) => {
    const t = setTimeout(resolve, ms);
    signal?.addEventListener('abort', () => {
      clearTimeout(t);
      reject(signal.reason);
    }, { once: true });
  });
}

const MOCK = {
  explain({ text, context }) {
    const n = words(text).length;
    const type = /^[A-Z][a-z]+(\s[A-Z][a-z]+){0,2}$/.test(text)
      ? 'entity'
      : n === 1
        ? 'word'
        : n <= 4
          ? 'phrase'
          : sentences(text).length > 1
            ? 'paragraph'
            : 'sentence';
    const t = short(text, 50);
    return {
      type,
      headline: {
        word: `What “${t}” means here (mock answer)`,
        phrase: `What “${t}” means here (mock answer)`,
        sentence: 'The same sentence in plain words (mock answer)',
        paragraph: 'The main point of this passage (mock answer)',
        entity: `Who or what “${t}” is (mock answer)`,
      }[type],
      body:
        type === 'paragraph'
          ? sentences(text).slice(0, 3).map((s) => `- ${short(s, 80)}`).join('\n')
          : `No model was called: the server runs in mock mode. Set LLM_PROVIDER in server/.env for real answers.${context ? `\nContext seen: “${short(context, 90)}”` : ''}`,
      examples: type === 'word' || type === 'phrase' ? [`She was ${t} about every detail.`, `Try to be ${t} next time.`] : [],
      related: type === 'word' ? ['careful', 'precise', 'thorough'] : type === 'phrase' ? ['take something as given'] : [],
      ipa: type === 'word' ? '/mɒk/' : '',
    };
  },
  expand: ({ text, type }) => ({
    body: `- Deeper note for this ${type || 'text'}: “${short(text, 40)}” (mock).\n- A real model adds usage, grammar or background here.`,
  }),
  ask: ({ question, context }) => ({
    answer: `Mock answer to “${short(question, 80)}”.${context.length ? ` A real model would use your ${context.length} recent item(s) as context.` : ''}`,
  }),
  digest({ text, label }) {
    const ss = sentences(text).filter((s) => words(s).length > 3);
    if (!ss.length || text.length < 120) return { skip: true, gist: '', points: [], terms: [], question: { q: '', a: '' } };
    const names = [...new Set(text.match(/\b[A-Z][a-z]{3,}\b/g) || [])].filter((w) => !STOP.has(w)).slice(0, 3);
    return {
      skip: false,
      gist: short(ss[0], 150),
      points: ss.slice(1, 4).map((s) => short(s, 90)),
      terms: names.map((term) => ({ term, note: 'named on this page (mock note)' })),
      question: { q: `What happens on ${label || 'this page'}?`, a: short(ss[0], 120) },
    };
  },
  recap: ({ pages, title }) => ({
    title: title ? `${short(title, 40)} — session recap` : 'Reading session recap',
    overview: `Mock recap of ${pages.length} page${pages.length === 1 ? '' : 's'}. It opens with: ${short(pages[0]?.gist, 140)}`,
    takeaways: pages.slice(0, 4).map((p) => short(p.points[0] || p.gist, 110)),
    questions: pages.slice(0, 3).map((p) => ({ q: `What did ${p.label || 'this page'} say?`, a: short(p.gist, 140) })),
  }),
  recall: ({ recall, pages }) => ({
    covered: [short(recall, 110)],
    missed: pages.slice(0, 2).map((p) => short(p.gist, 110)),
    tip: 'Mock tip: say who did what before the details.',
  }),
};

export async function mockComplete({ task, input, signal }) {
  await wait(250 + Math.random() * 450, signal);
  return JSON.stringify(MOCK[task](input));
}
