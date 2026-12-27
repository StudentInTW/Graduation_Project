// Runs in every page. Quiet unless the side panel is open in this window:
//  - lookup mode: report what the reader selects (with the sentence around it)
//  - reading mode: report each page the reader stays on (archive.org BookReader pages, or the article text)
// It never calls the server itself.
(() => {
  if (window.__readingHelper) return;
  window.__readingHelper = true;

  let lookupOn = false;
  let readingOn = false;
  let lastText = '';
  let selectTimer = null;
  let readTimer = null;
  const sent = new Set(); // page keys already reported
  const seenSince = new Map(); // page key → first time it was on screen

  const alive = () => {
    try {
      return Boolean(chrome.runtime?.id);
    } catch {
      return false; // extension was reloaded; this copy is orphaned
    }
  };
  const send = (msg) => (alive() ? chrome.runtime.sendMessage(msg).catch(() => undefined) : Promise.resolve(undefined));
  const clean = (s) => (s || '').replace(/\s+/g, ' ').trim();

  // ---------- Mode ----------

  send({ type: 'hello' }).then(applyMode); // the panel answers only if it is open in this window

  chrome.runtime.onMessage.addListener((msg, _sender, reply) => {
    switch (msg.type) {
      case 'mode':
        applyMode(msg);
        return reply({ ok: true });
      case 'reading':
        setReading(Boolean(msg.on) && sameSite(msg.origin));
        return reply({ ok: true, title: docTitle(), url: location.href });
      case 'get-selection':
        return reply(readSelection());
      case 'ping':
        return reply({ ok: true, title: docTitle(), url: location.href });
    }
  });

  function applyMode(mode) {
    lookupOn = Boolean(mode?.lookup);
    setReading(Boolean(mode?.reading) && sameSite(mode.origin));
  }

  // A reading session belongs to the site it started on.
  const sameSite = (origin) => !origin || origin === location.origin;

  // ---------- Selections ----------
  // Real input only (isTrusted): the page's own scripts can't fake a selection to spend lookups.

  document.addEventListener('pointerup', (e) => e.isTrusted && e.button === 0 && scheduleLookup(), true);
  document.addEventListener('keyup', (e) => e.isTrusted && (e.shiftKey || e.key === 'Shift') && scheduleLookup(), true);

  function scheduleLookup() {
    if (!lookupOn) return;
    clearTimeout(selectTimer);
    selectTimer = setTimeout(() => {
      const sel = readSelection();
      if (!sel) lastText = ''; // a click elsewhere: the same text may be looked up again later
      if (!sel || sel.text === lastText) return;
      lastText = sel.text;
      send({ type: 'lookup', ...sel }).then((r) => {
        if (!r) lookupOn = false; // the panel is gone; stay quiet until it says hello again
      });
    }, 300);
  }

  function readSelection() {
    const s = window.getSelection();
    if (!s || s.isCollapsed || !s.rangeCount) return null;
    const range = s.getRangeAt(0);
    const node = range.commonAncestorContainer;
    const el = node.nodeType === 1 ? node : node.parentElement;
    if (!el || el.closest('input, textarea, [contenteditable=""], [contenteditable="true"]')) return null;
    const text = clean(bookReaderWords(el, s) || s.toString());
    if (!text || text.length > 2000 || !/\p{L}/u.test(text)) return null;
    return { text, context: contextAround(el, text), url: location.href, title: docTitle(), pageLabel: pageLabel(el.closest('.BRpagecontainer')) };
  }

  // archive.org's text layer is one <span> per word: take whole words, never half of one.
  function bookReaderWords(el, s) {
    const word = el.closest('.BRwordElement');
    if (word) return word.textContent;
    if (!el.closest('.BRtextLayer') && !el.querySelector('.BRwordElement')) return '';
    const range = s.getRangeAt(0);
    return [...el.querySelectorAll('.BRwordElement')]
      .filter((w) => touches(range, w))
      .map((w) => w.textContent)
      .join(' ');
  }

  // True when at least one character of el is selected (a range that merely ends at its edge doesn't count).
  function touches(range, el) {
    const r = document.createRange();
    r.selectNodeContents(el);
    if (r.compareBoundaryPoints(Range.START_TO_START, range) < 0) r.setStart(range.startContainer, range.startOffset);
    if (r.compareBoundaryPoints(Range.END_TO_END, range) > 0) r.setEnd(range.endContainer, range.endOffset);
    return /\S/.test(r.toString());
  }

  // The sentence(s) around the selection, so the model can pick the right sense of a word.
  function contextAround(el, text) {
    const block = el.closest('.BRparagraphElement, p, li, blockquote, dd, td, figcaption, h1, h2, h3, h4') || el;
    const full = block.classList?.contains('BRparagraphElement') ? wordsOf(block) : clean(block.textContent);
    if (!full || full === text) return '';
    if (full.length <= 600) return full;
    const at = Math.max(0, full.indexOf(text));
    return full.slice(Math.max(0, at - 260), at + text.length + 260);
  }

  const wordsOf = (root) => [...root.querySelectorAll('.BRwordElement')].map((w) => w.textContent).join(' ');

  // ---------- Reading mode ----------

  function setReading(on) {
    if (on === readingOn) return;
    readingOn = on;
    clearInterval(readTimer);
    seenSince.clear();
    if (on) {
      readTimer = setInterval(capturePages, 2000);
      capturePages();
    }
  }

  function capturePages() {
    if (!alive()) return setReading(false);
    if (document.hidden) return;
    // a two-page spread with room to spare; a page that fakes hundreds of "pages" gets four per round
    const pages = (document.getElementById('BookReader') ? visibleBookPages() : [articlePage()]).filter(Boolean).slice(0, 4);
    const t = Date.now();
    for (const page of pages) {
      if (sent.has(page.key)) continue;
      if (!seenSince.has(page.key)) seenSince.set(page.key, t);
      if (t - seenSince.get(page.key) < page.dwell) continue; // skimming past a page doesn't count
      sent.add(page.key);
      const { dwell, ...payload } = page;
      send({ type: 'page', ...payload }).then((r) => {
        if (r?.ok) return;
        sent.delete(page.key); // not recorded: send it again if the session resumes
        setReading(false); // the panel closed or the session ended; it says so when it resumes
      });
    }
    for (const key of seenSince.keys()) if (!pages.some((p) => p.key === key)) seenSince.delete(key);
  }

  // archive.org BookReader: visible pages carry .BRpage-visible; header/footer lines are tagged by the OCR.
  function visibleBookPages() {
    const [, root, id] = location.pathname.split('/');
    const bookId = root === 'details' && id ? id : location.pathname;
    return [...document.querySelectorAll('.BRpagecontainer.BRpage-visible')].map((pc) => {
      const text = [...pc.querySelectorAll('.BRtextLayer .BRparagraphElement')]
        .filter((p) => !p.classList.contains('ocr-role-header-footer'))
        .map(wordsOf)
        .join('\n')
        .trim();
      if (text.length < 40) return null; // text layer not loaded yet, or a blank page
      const num = pc.dataset.pageNum;
      const url = root === 'details' && id && num ? `${location.origin}/details/${id}/page/${encodeURIComponent(num)}` : location.href;
      return { key: `${bookId}#${pc.dataset.index}`, label: pageLabel(pc), text: text.slice(0, 8000), url, title: docTitle(), dwell: 5000 };
    });
  }

  // Any other site: one "page" per URL, from the main article text.
  function articlePage() {
    const root = document.querySelector('article, main, [role="main"]') || document.body;
    const text = (root.innerText || '').replace(/[ \t]+/g, ' ').replace(/\n{3,}/g, '\n\n').trim();
    if (text.length < 200) return null;
    return { key: location.origin + location.pathname, label: docTitle().slice(0, 60) || 'This page', text: text.slice(0, 8000), url: location.href, title: docTitle(), dwell: 8000 };
  }

  function pageLabel(pc) {
    if (!pc) return '';
    const num = pc.dataset.pageNum || '';
    return /^n\d+$/.test(num) || !num ? `#${Number(pc.dataset.index) + 1}` : `p. ${num}`;
  }

  function docTitle() {
    return clean(document.title.replace(/\s*:\s*Free Download, Borrow, and Streaming\s*:\s*Internet Archive\s*$/i, ''));
  }
})();
