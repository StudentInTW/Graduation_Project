// Runs in every page, and in the helper's own PDF reader (reader.html). Quiet unless the side panel is open in this window:
//  - lookup mode: report what the reader selects (with the sentence around it)
//  - reading mode: report each page the reader stays on (archive.org BookReader pages, PDF reader pages, or the article text)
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
  // The browser's own PDF viewer: nothing in it can be read from here, so the panel offers the helper's reader instead.
  const isPdf = document.contentType === 'application/pdf';
  const inReader = document.documentElement.dataset.reader === 'pdf';
  const about = () => ({ ok: true, title: docTitle(), url: location.href, pdf: isPdf });

  // ---------- Mode ----------

  const hello = send({ type: 'hello', pdf: isPdf }).then(applyMode); // the panel answers only if it is open in this window

  chrome.runtime.onMessage.addListener((msg, _sender, reply) => {
    switch (msg.type) {
      case 'mode':
        applyMode(msg);
        return reply({ ok: true });
      case 'reading':
        setReading(Boolean(msg.on) && sameSite(msg.origin) && !isPdf);
        return reply(about());
      case 'get-selection':
        return reply(readSelection());
      case 'ping':
        return reply(about());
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
    clearTimeout(selectTimer);
    selectTimer = setTimeout(async () => {
      await hello; // right after a page loads, the panel's first answer may still be on its way
      if (!lookupOn) return;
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
    const pdfPage = inReader ? el.closest('.pdf-page') || nodeEl(range.startContainer)?.closest('.pdf-page') : null;
    if (pdfPage) {
      const text = clean(pdfWords(range));
      if (!text || text.length > 2000 || !/\p{L}/u.test(text)) return null;
      return { text, context: pageContext(pdfPage, text), url: location.href, title: docTitle(), pageLabel: pdfPage.dataset.label || '' };
    }
    const text = clean(bookReaderWords(el, s) || s.toString());
    if (!text || text.length > 2000 || !/\p{L}/u.test(text)) return null;
    return { text, context: contextAround(el, text), url: location.href, title: docTitle(), pageLabel: pageLabel(el.closest('.BRpagecontainer')) };
  }

  const nodeEl = (n) => (n.nodeType === 1 ? n : n.parentElement);

  // PDF text layer: text runs, not words. Grow a half-selected word to the whole word,
  // read line breaks as spaces, and join words hyphenated across lines.
  function pdfWords(range) {
    const r = range.cloneRange();
    const word = (ch) => !!ch && /[\p{L}\p{N}'’]/u.test(ch);
    if (r.startContainer.nodeType === 3) {
      const t = r.startContainer.data;
      let i = r.startOffset;
      if (word(t[i])) while (i > 0 && word(t[i - 1])) i--;
      r.setStart(r.startContainer, i);
    }
    if (r.endContainer.nodeType === 3) {
      const t = r.endContainer.data;
      let j = r.endOffset;
      if (word(t[j - 1])) while (j < t.length && word(t[j])) j++;
      r.setEnd(r.endContainer, j);
    }
    let out = '';
    const walk = document.createTreeWalker(nodeEl(r.commonAncestorContainer), NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT);
    for (let n = walk.currentNode; n; n = walk.nextNode()) {
      if (!r.intersectsNode(n)) continue;
      if (n.nodeType === 1) {
        if (n.tagName === 'BR' || n.classList.contains('pdf-page')) out += ' ';
        continue;
      }
      out += n.data.slice(n === r.startContainer ? r.startOffset : 0, n === r.endContainer ? r.endOffset : n.data.length);
    }
    return out.replace(/(\p{L})- +(\p{Ll})/gu, '$1$2');
  }

  // Context for a PDF selection: the text around it on the same page (reader.js stores each page's text).
  function pageContext(pageEl, text) {
    const full = clean(pageEl.dataset.text);
    if (!full || full === text) return '';
    if (full.length <= 600) return full;
    let at = full.indexOf(text);
    if (at < 0) at = full.indexOf(text.split(' ').slice(0, 3).join(' '));
    at = Math.max(0, at);
    return full.slice(Math.max(0, at - 260), at + text.length + 260);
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
    const pages = (document.getElementById('BookReader') ? visibleBookPages() : inReader ? visiblePdfPages() : [articlePage()]).filter(Boolean).slice(0, 4);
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

  // The helper's PDF reader: pages at least half on screen carry .visible, and data-text holds their words.
  function visiblePdfPages() {
    const doc = document.documentElement.dataset.doc;
    if (!doc) return []; // nothing open yet
    const base = location.href.split('#')[0];
    return [...document.querySelectorAll('.pdf-page.visible')].map((pc) => {
      const text = pc.dataset.text || '';
      if (text.length < 40) return null; // not drawn yet, a blank page, or a scanned page without text
      const n = Number(pc.dataset.index) + 1;
      return { key: `pdf:${doc}#${n}`, label: pc.dataset.label, text: text.slice(0, 8000), url: `${base}#page=${n}`, title: docTitle(), dwell: 5000 };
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
