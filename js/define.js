// Double tap on a word: the word is highlighted and its definition from the Diccionari de la llengua
// catalana (DIEC2, through /api/define) shows in a popup below it, until something is tapped.

import { IGNORE, playAudio, stopAudio, ttsRate } from './ui.js';
import { define } from './parla.js';

const WORD = /[\p{L}\p{M}·]/u;
const cache = new Map();
let popup = null;
let mark = null;

// The word under a point, as a range inside its text node.
export function wordRangeAt(x, y) {
  const at = document.caretRangeFromPoint?.(x, y);
  const node = at?.startContainer;
  if (!node || node.nodeType !== Node.TEXT_NODE) return null;
  const t = node.textContent;
  let a = at.startOffset;
  let b = at.startOffset;
  while (a > 0 && WORD.test(t[a - 1])) a--;
  while (b < t.length && WORD.test(t[b])) b++;
  if (b - a < 2) return null;
  const r = document.createRange();
  r.setStart(node, a);
  r.setEnd(node, b);
  return r;
}

export function hideDefinition() {
  popup?.remove();
  popup = null;
  if (mark) {
    const parent = mark.parentNode;
    mark.replaceWith(...mark.childNodes);
    parent?.normalize();
    mark = null;
  }
}

function place() {
  if (!popup || !mark) return;
  const r = mark.getBoundingClientRect();
  const margin = 8;
  popup.style.left = '0px';
  const w = popup.offsetWidth;
  const h = popup.offsetHeight;
  const left = Math.min(Math.max(margin, r.left - 6), window.innerWidth - w - margin);
  let top = r.bottom + 8;
  if (top + h > window.innerHeight - margin) top = Math.max(margin, r.top - h - 8);
  popup.style.left = `${left}px`;
  popup.style.top = `${top}px`;
}

export async function showDefinition(range) {
  hideDefinition();
  const word = range.toString();
  mark = document.createElement('mark');
  mark.className = 'def-word';
  range.surroundContents(mark);
  const out = document.createElement('div');
  out.className = 'def-pop';
  out.setAttribute('popover', 'manual');
  out.innerHTML = '<span class="spinner"></span>';
  popup = out;
  document.body.append(out);
  out.showPopover?.();
  place();
  try {
    const key = word.toLowerCase();
    if (!cache.has(key)) cache.set(key, define(key));
    const d = await cache.get(key);
    if (popup !== out) return;
    out.innerHTML = d.entries.length ? d.entries.map((e) => `<div class="def-entry">${e.html}</div>`).join('') : '—';
  } catch {
    cache.delete(word.toLowerCase());
    if (popup !== out) return;
    out.textContent = '—';
  }
  place();
}

function sayWord(range) {
  const mark = document.createElement('mark');
  mark.className = 'say-word';
  range.surroundContents(mark);
  const unmark = () => {
    const parent = mark.parentNode;
    if (!parent) return;
    mark.replaceWith(...mark.childNodes);
    parent.normalize();
  };
  playAudio(`/api/tts?q=${encodeURIComponent(mark.textContent)}`, mark, ttsRate(), unmark);
}

export function initDefine() {
  // Tapping anything but the highlighted word or the popup closes it; taps on the word itself are
  // handled where sentences are read aloud.
  document.addEventListener('click', (e) => {
    if (popup && !e.target.closest?.('.def-word, .def-pop')) hideDefinition();
  }, { capture: true });
  // Text outside the sentences read aloud (a sentence broken by an answer field, a label, a table
  // cell...): its words can be double tapped too. Controls keep their own taps.
  const SKIP = '.sent, .def-pop, .in-english, button, a, input, select, textarea, .chip, .slot, .option, .check, .pair, .clickable, .zone.tappable, .gap';
  // A single tap there reads the tapped word aloud instead of a sentence (tap it again to stop).
  let last = null;
  document.addEventListener('click', (e) => {
    if (e.target.closest?.('.def-word')) { hideDefinition(); last = null; return; }
    if (!e.target.closest?.('#view, #sheet, .tap-pop') || e.target.closest(SKIP)) { last = null; return; }
    const now = performance.now();
    if (last && now - last.at < 320 && Math.hypot(e.clientX - last.x, e.clientY - last.y) < 24) {
      last = null;
      stopAudio();
      const word = wordRangeAt(e.clientX, e.clientY);
      if (word && !word.startContainer.parentElement.closest(SKIP)) showDefinition(word);
      return;
    }
    last = { at: now, x: e.clientX, y: e.clientY };
    if (e.target.closest('.say-word')) { stopAudio(); return; }
    const word = wordRangeAt(e.clientX, e.clientY);
    if (word && !word.startContainer.parentElement.closest(`${SKIP}, ${IGNORE}`)) sayWord(word);
  });
  document.addEventListener('scroll', place, { capture: true, passive: true });
  window.addEventListener('hashchange', hideDefinition);
}
