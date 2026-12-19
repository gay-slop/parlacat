import { ttsUrls } from './parla.js';
import { wordRangeAt, showDefinition, hideDefinition } from './define.js';
export const ORIGIN = 'https://parla.cat/parlacatfront/';

// Optional parts are often null; never let them render as the text "null".
for (const name of ['replaceChildren', 'append', 'prepend']) {
  for (const proto of [Element.prototype, DocumentFragment.prototype]) {
    const original = proto[name];
    proto[name] = function (...nodes) { return original.apply(this, nodes.filter((n) => n != null && n !== false)); };
  }
}

export function h(tag, attrs = {}, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v == null || v === false) continue;
    if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2), v);
    else if (k === 'html') el.append(htmlFragment(v));
    else if (k === 'style' && typeof v === 'object') Object.assign(el.style, v);
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const c of children.flat()) {
    if (c == null || c === false) continue;
    el.append(c instanceof Node ? c : String(c));
  }
  return el;
}

export const asset = (p) => (!p ? p : /^(https?:|data:|blob:|\/)/.test(p) ? p : ORIGIN + p.replace(/^\.\//, ''));

export function fixAssets(root) {
  for (const el of root.querySelectorAll('[src]')) {
    const src = el.getAttribute('src');
    if (src && !/^(https?:|data:|blob:)/.test(src)) el.setAttribute('src', asset(src));
  }
  for (const el of root.querySelectorAll('a[href]')) {
    const href = el.getAttribute('href');
    if (href.startsWith('external/')) el.setAttribute('href', asset(href));
    if (/^https?:/.test(el.getAttribute('href'))) {
      el.target = '_blank';
      el.rel = 'noopener';
    }
  }
  for (const el of root.querySelectorAll('[style*="url("]')) {
    el.setAttribute('style', el.getAttribute('style').replace(/url\((['"]?)(?!https?:|data:|blob:|\/)([^'")]+)\1\)/g, (_, q, u) => `url(${q}${asset(u)}${q})`));
  }
  for (const v of root.querySelectorAll('video')) {
    v.playsInline = true;
    v.setAttribute('playsinline', '');
  }
  return root;
}

export function htmlFragment(html) {
  const t = document.createElement('template');
  t.innerHTML = html || '';
  fixAssets(t.content);
  scrollTables(t.content);
  return t.content;
}

// Tables keep their columns readable: text and answer cells get a minimum width and the table scrolls sideways.
function scrollTables(root) {
  for (const table of root.querySelectorAll('table')) {
    const cells = [...table.querySelectorAll('td, th')].filter((c) => c.textContent.trim() || c.children.length);
    if (cells.length && cells.every((c) => c.querySelector('custom-checkbox'))) table.classList.add('choice-grid');
    if (!table.parentElement?.classList.contains('table-scroll')) {
      const wrap = document.createElement('div');
      wrap.className = 'table-scroll';
      table.replaceWith(wrap);
      wrap.append(table);
    }
    if (table.classList.contains('choice-grid')) table.parentElement.classList.add('choice-wrap');
    for (const cell of table.querySelectorAll('td, th')) {
      const text = cell.textContent.replace(/\s+/g, ' ').trim();
      if (/^\d{1,2}\.?$/.test(text)) continue;
      const field = [...cell.querySelectorAll('*')].some((e) => /^(CUSTOM-(INPUT|SELECT|DROP|DROP-GROUP|DRAG)|INPUT|SELECT)$/.test(e.tagName));
      if (text.length >= 12) cell.classList.add('cell-txt');
      else if (field) cell.classList.add('cell-field');
    }
  }
}

export function openSheet(...content) {
  const sheet = document.getElementById('sheet');
  const body = sheet.querySelector('.sheet-body');
  body.replaceChildren(...content.map((c) => (typeof c === 'string' ? htmlFragment(c) : c)));
  makeSentencesTappable(body);
  if (!sheet.open) sheet.showModal();
  body.scrollTop = 0;
  return sheet;
}

// Text that appears on a tap shows in a popup by what was tapped, so the page never reflows around it.
// It stays until something else is tapped; tapping the same thing again shows it afresh.
let tapPop = null;
export function hideTapPopup() {
  tapPop?.el.remove();
  tapPop = null;
}
function placeTapPopup() {
  if (!tapPop) return;
  const { el, anchor } = tapPop;
  if (!anchor.isConnected) { hideTapPopup(); return; }
  const r = anchor.getBoundingClientRect();
  const margin = 8;
  const top = document.getElementById('top')?.getBoundingClientRect().bottom ?? 0;
  const bottom = document.getElementById('bottom')?.getBoundingClientRect().top ?? window.innerHeight;
  el.style.left = '0px';
  const w = el.offsetWidth;
  const h = el.offsetHeight;
  const left = Math.min(Math.max(margin, r.left), window.innerWidth - w - margin);
  let y = r.bottom + 8;
  if (y + h > bottom - margin && r.top - h - 8 >= top + margin) y = r.top - h - 8;
  el.style.left = `${left}px`;
  el.style.top = `${Math.max(top + margin, Math.min(y, bottom - h - margin))}px`;
}
export function showTapPopup(anchor, content) {
  hideTapPopup();
  const el = document.createElement('div');
  el.className = 'tap-pop html';
  el.setAttribute('popover', 'manual');
  el.append(content);
  // Inside an open sheet, so it stays tappable: everything outside a modal sheet is inert.
  (anchor.closest('dialog[open]') || document.body).append(el);
  el.showPopover?.();
  tapPop = { el, anchor };
  makeSentencesTappable(el);
  placeTapPopup();
  // Pictures arriving later change its size.
  for (const i of el.querySelectorAll('img')) if (!i.complete) i.addEventListener('load', placeTapPopup, { once: true });
  return el;
}
document.addEventListener('click', (e) => {
  if (tapPop && !e.target.closest?.('.tap-pop, .def-pop') && !tapPop.anchor.contains(e.target)) hideTapPopup();
}, { capture: true });
document.addEventListener('scroll', placeTapPopup, { capture: true, passive: true });
window.addEventListener('resize', placeTapPopup);
window.addEventListener('hashchange', hideTapPopup);
document.getElementById('sheet')?.addEventListener('close', () => { if (tapPop?.el.closest('dialog')) hideTapPopup(); });

let player;
let playingButton;
let onStop = null;
let starting = false;
let queue = [];
let playingSrc = null;
export function playAudio(src, button, rate = 1, stopped = null) {
  if (!player) {
    player = new Audio();
    player.addEventListener('ended', () => {
      if (!queue.length) { setPlaying(null); return; }
      starting = true;
      player.src = queue.shift();
      player.play().catch(() => { starting = false; setPlaying(null); });
    });
    player.addEventListener('playing', () => { starting = false; });
    player.addEventListener('pause', () => { if (!starting) setPlaying(null); });
  }
  const tts = src.startsWith('/api/tts?') ? ttsUrls(new URLSearchParams(src.slice(9)).get('q') || '') : null;
  const urls = tts || [new URL(asset(src), location.href).href];
  if (!player.paused && playingSrc === src && playingButton === button) {
    player.pause();
    return;
  }
  window.dispatchEvent(new Event('pc-audio'));
  playingSrc = src;
  queue = urls.slice(1);
  player.src = urls[0];
  player.preservesPitch = true;
  player.webkitPreservesPitch = true;
  player.defaultPlaybackRate = rate;
  player.playbackRate = rate;
  starting = true;
  player.play().catch(() => { starting = false; setPlaying(null); });
  setPlaying(button, stopped);
}

// Only the read-aloud voice follows the speed setting; Parla.cat's own recordings keep their speed.
export function setTtsRate(rate) {
  if (player && player.src.includes('translate_tts')) player.playbackRate = rate;
}
export function stopAudio() {
  starting = false;
  player?.pause();
  setPlaying(null);
}
function setPlaying(button, stopped = null) {
  playingButton?.classList.remove('playing');
  if (onStop && playingButton !== button) { const cb = onStop; onStop = null; cb(); }
  playingButton = button;
  button?.classList.add('playing');
  if (stopped) onStop = stopped;
}

const PATHS = {
  speaker: '<path d="M11 5 6 9H3v6h3l5 4z"/><path d="M15.5 8.5a5 5 0 0 1 0 7"/><path d="M18.5 5.5a9 9 0 0 1 0 13"/>',
  mic: '<rect x="9" y="2" width="6" height="12" rx="3"/><path d="M5 10a7 7 0 0 0 14 0"/><path d="M12 17v4"/>',
  check: '<path d="M20 6 9 17l-5-5"/>',
  text: '<path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><path d="M14 2v6h6"/><path d="M8 13h8M8 17h6"/>',
  bulb: '<path d="M9 18h6M10 21h4"/><path d="M12 3a6 6 0 0 0-3.5 10.9V16h7v-2.1A6 6 0 0 0 12 3z"/>',
  book: '<path d="M3 5h6a3 3 0 0 1 3 3v12a2.5 2.5 0 0 0-2.5-2.5H3z"/><path d="M21 5h-6a3 3 0 0 0-3 3v12a2.5 2.5 0 0 1 2.5-2.5H21z"/>',
  globe: '<circle cx="12" cy="12" r="9"/><path d="M3 12h18"/><path d="M12 3a14 14 0 0 1 0 18a14 14 0 0 1 0-18"/>',
  external: '<path d="M15 3h6v6M10 14 21 3"/><path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"/>',
  back: '<path d="M15 18 9 12l6-6"/>',
  stop: '<rect x="7" y="7" width="10" height="10" rx="1.5" fill="currentColor"/>',
  play: '<path d="M7 4.5v15l12-7.5z" fill="currentColor"/>',
  compare: '<path d="M8 3 4 7l4 4M4 7h16M16 21l4-4-4-4M20 17H4"/>',
  info: '<circle cx="12" cy="12" r="9"/><path d="M12 11v5M12 8h.01"/>',
  close: '<path d="M18 6 6 18M6 6l12 12"/>',
  pause: '<rect x="6.5" y="5" width="3.5" height="14" rx="1" fill="currentColor"/><rect x="14" y="5" width="3.5" height="14" rx="1" fill="currentColor"/>',
  restart: '<path d="M5 5v14"/><path d="M19 5 9 12l10 7z" fill="currentColor"/>',
  speed: '<path d="M4.5 17a8.5 8.5 0 1 1 15 0"/><path d="M12 13.5l4-4.5"/><circle cx="12" cy="13.5" r="1.3" fill="currentColor"/>',
  eraser: '<path d="M7 21h13"/><path d="M5.6 15.4 14.8 6.2a2 2 0 0 1 2.8 0l2.2 2.2a2 2 0 0 1 0 2.8L11 20H8.2l-2.6-2.6a1.4 1.4 0 0 1 0-2z"/><path d="m10 11 5 5"/>',
  cloudOk: '<path d="M7 18a4.5 4.5 0 1 1 .9-8.9A6 6 0 0 1 19.5 11 3.5 3.5 0 0 1 18 18z"/><path d="m9.5 13.5 2 2 3.5-4"/>',
  cloudOff: '<path d="M7 18a4.5 4.5 0 1 1 .9-8.9A6 6 0 0 1 19.5 11 3.5 3.5 0 0 1 18 18z"/><path d="M12 11v3M12 16.5h.01"/>',
  retry: '<path d="M3 12a9 9 0 1 0 3-6.7L3 8"/><path d="M3 3v5h5"/>',
  eye: '<path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12z"/><circle cx="12" cy="12" r="3"/>',
  next: '<path d="m9 18 6-6-6-6"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  user: '<circle cx="12" cy="8" r="4"/><path d="M4 21a8 8 0 0 1 16 0"/>',
  key: '<circle cx="7.5" cy="15.5" r="4.5"/><path d="m10.7 12.3 9.3-9.3M17 6l3 3M14.5 8.5l2 2"/>',
  login: '<path d="M15 3h4a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2h-4"/><path d="M10 17l5-5-5-5"/><path d="M15 12H3"/>',
  logout: '<path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4"/><path d="M16 17l5-5-5-5"/><path d="M21 12H9"/>',
  shuffle: '<path d="M16 3h5v5M4 20 21 3M21 16v5h-5M15 15l6 6M4 4l5 5"/>',
  wrong: '<path d="M18 6 6 18M6 6l12 12"/>',
  empty: '<circle cx="12" cy="12" r="8" stroke-dasharray="3 3"/>',
  warn: '<path d="M12 3 2 21h20z"/><path d="M12 10v5M12 18h.01"/>',
  coin: '<circle cx="12" cy="12" r="9"/><circle cx="12" cy="12" r="5" stroke-dasharray="2 2"/>',
  timer: '<circle cx="12" cy="13" r="8"/><path d="M12 9v4l2 2M9 2h6"/>',
};
export function icon(name) {
  const span = document.createElement('span');
  span.className = 'ico';
  span.innerHTML = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${PATHS[name] || ''}</svg>`;
  return span;
}

export const ICONS = {
  listen: 'speaker',
  listenBefore: 'speaker',
  record: 'mic',
  verify: 'check',
  verifySome: 'check',
  transcription: 'text',
  exampleDialog: 'bulb',
};

export function nudge(...els) {
  for (const el of els.flatMap((x) => (x && typeof x !== 'string' && x[Symbol.iterator] ? [...x] : [x]))) {
    if (!el?.classList) continue;
    el.classList.remove('nudge');
    void el.offsetWidth;
    el.classList.add('nudge');
    setTimeout(() => el.classList.remove('nudge'), 900);
  }
}


export const ttsRate = () => Number(localStorage.getItem('ttsRate') || 1);

// Plain text becomes tappable sentence by sentence: tap to highlight and hear it in Catalan, tap again to stop.
// Interactive elements are never wrapped; sentences that contain a field are left alone.
const BLOCKS = 'p, li, h1, h2, h3, h4, h5, h6, td, th, dt, dd, figcaption, blockquote, div, label, summary, small';
export const IGNORE = '.in-english, .pick-text, .translation, script, style, svg, .ico, .sent, [hidden], .intro-bar, .rt-head, .stat, .tg-head, .casino-bank, .attempts, .zone.tappable, .ws-grid, .tg-grid, .mem-grid, .layer-stage';
const FIELD = 'input, select, textarea, .slot, .chip-home, .chip, .gap, button:not(.word), [role="button"], .option, .check, .pair, .clickable';
let sentenceCount = 0;
const DOUBLE_TAP_MS = 320;
let lastTap = { sid: null, at: 0 };

export function makeSentencesTappable(root) {
  const groups = [];
  const byBlock = new Map();
  const group = (node) => {
    let block = (node.nodeType === 1 ? node : node.parentElement).closest(BLOCKS);
    if (!block || !root.contains(block)) block = root;
    let g = byBlock.get(block);
    if (!g) { g = { parts: [], text: '', marks: [], breaks: new Set() }; byBlock.set(block, g); groups.push(g); }
    return g;
  };
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT, {
    acceptNode: (n) => {
      if (n.nodeType === 3) return NodeFilter.FILTER_ACCEPT;
      if (n.matches(IGNORE)) return NodeFilter.FILTER_REJECT;
      if (n.matches(FIELD) || n.tagName === 'BR') return NodeFilter.FILTER_ACCEPT;
      return NodeFilter.FILTER_SKIP;
    },
  });
  for (let n; (n = walker.nextNode());) {
    const g = group(n);
    if (n.nodeType === 1) {
      if (n.tagName === 'BR') g.breaks.add(g.text.length);
      else { g.marks.push(g.text.length); walker.currentNode = lastDescendant(n); }
      continue;
    }
    if (!n.data) continue;
    g.parts.push({ node: n, start: g.text.length, wrap: !n.parentElement.closest('.word') });
    g.text += n.data;
  }
  for (const g of groups) {
    const cuts = [];
    let start = 0;
    for (let k = 0; k <= g.text.length; k++) {
      const hard = k === g.text.length || g.breaks.has(k);
      const next = g.text.slice(k).trimStart()[0] || '';
      const soft = /[.!?…]/.test(g.text[k - 1] || '') && /\s/.test(g.text[k] || '') && next && !/[.…\p{Ll}]/u.test(next);
      if (!hard && !soft) continue;
      const piece = g.text.slice(start, k);
      if (!hard && piece.trim().length < 12) continue;
      const lead = piece.length - piece.trimStart().length;
      const s0 = start + lead;
      const e0 = start + piece.trimEnd().length;
      const hasField = g.marks.some((m) => m > s0 && m < e0) || (g.marks.some((m) => m === s0 || m === e0) && false);
      const words = piece.match(/\p{L}+/gu) || [];
      if (!hasField && words.join('').length >= 2 && e0 > s0) cuts.push([s0, e0, piece.replace(/\s+/g, ' ').trim()]);
      start = k;
    }
    for (const [s0, e0, text] of cuts.reverse()) {
      const id = `s${++sentenceCount}`;
      const say = /[.!?…:;]$/.test(text) ? text : `${text}.`;
      for (const part of [...g.parts].reverse()) {
        const a = Math.max(s0, part.start) - part.start;
        const b = Math.min(e0, part.start + part.node.data.length) - part.start;
        if (b <= a || !part.wrap) continue;
        let node = part.node;
        if (b < node.data.length) node.splitText(b);
        if (a > 0) node = node.splitText(a);
        const span = document.createElement('span');
        span.className = 'sent';
        span.dataset.sid = id;
        span.dataset.say = say;
        node.replaceWith(span);
        span.append(node);
      }
    }
  }
  if (!root.dataset.sentences) {
    root.dataset.sentences = '1';
    root.addEventListener('click', (e) => {
      // Text added later (a zone filled on tap) gets its own listener inside the page's: one tap is
      // handled once, or it would count as a double tap.
      if (e.sentenceHandled) return;
      e.sentenceHandled = true;
      const span = e.target instanceof Element ? e.target.closest('.sent') : null;
      if (!span || e.target.closest('.word')) return;
      const all = root.querySelectorAll(`.sent[data-sid="${span.dataset.sid}"]`);
      // A double tap defines the tapped word (and cancels the reading the first tap started); a single
      // tap reads the sentence aloud.
      const now = performance.now();
      const double = lastTap.sid === span.dataset.sid && now - lastTap.at < DOUBLE_TAP_MS;
      lastTap = double ? { sid: null, at: 0 } : { sid: span.dataset.sid, at: now };
      if (double) {
        stopAudio();
        const word = wordRangeAt(e.clientX, e.clientY);
        if (word) showDefinition(word);
        return;
      }
      if (e.target.closest('.def-word')) { hideDefinition(); return; }
      if (span.classList.contains('on')) { stopAudio(); return; }
      all.forEach((x) => x.classList.add('on'));
      playAudio(`/api/tts?q=${encodeURIComponent(span.dataset.say)}`, all[0], ttsRate(), () => all.forEach((x) => x.classList.remove('on')));
    });
  }
}

function lastDescendant(el) {
  while (el.lastChild) el = el.lastChild;
  return el;
}
