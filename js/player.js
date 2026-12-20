import { h, asset, htmlFragment, openSheet, showTapPopup, playAudio, stopAudio, setTtsRate, ttsRate, makeSentencesTappable, ICONS, icon, nudge } from './ui.js';
import { Recorder } from './record.js';
import { extUrl, submit } from './parla.js';
import { normalizeLayout, classifyLayout } from './layout.js';
import { timeGame, memoryGame, casinoGame, radioWizard, wordSearch, dialogGame } from './games.js';

const extCache = new Map();
const ext = (p) => {
  if (!extCache.has(p)) {
    const req = fetch(extUrl(p)).then((r) => (r.ok ? r.json() : null));
    extCache.set(p, req);
    req.catch(() => extCache.delete(p));
  }
  return extCache.get(p);
};

// Warm the files an exercise needs, so opening it later is instant.
export function prefetchActivity(path) {
  return Promise.all([
    ext(`${path}/config/activity.json`),
    ext(`${path}/config/transcriptions_ca.json`),
    ext('config/transcriptions_ca.json'),
    localStorage.getItem('english') === '1' ? ext(`${path}/config/transcriptions_en.json`) : null,
  ]).catch(() => {});
}

const norm = (s) => String(s ?? '')
  .normalize('NFC')
  .replace(/[’‘´`]/g, "'")
  .replace(/[“”«»]/g, '"')
  .replace(/\s+/g, ' ')
  .trim();

// Typed answers count whatever their capitalisation and accents (grave, acute, diaeresis; not ç or l·l).
const loose = (s) => norm(s).toLocaleLowerCase('ca').normalize('NFD').replace(/[\u0300\u0301\u0308]/g, '').normalize('NFC');
const same = (a, b) => loose(a) === loose(b);

const imgSrc = (o) => (typeof o === 'string' ? o : o?.src || (typeof o?.image === 'string' ? o.image : o?.image?.src));
const img = (o, attrs = {}) => {
  const src = imgSrc(o);
  if (!src) return null;
  const el = h('img', { src: asset(src), alt: o?.alt || '', loading: 'lazy', ...attrs });
  el.addEventListener('load', () => { if (!el.naturalWidth) el.classList.add('no-size'); }, { once: true });
  return el;
};
// Parla.cat's marker for an answer that must stay empty: no text, no option chosen, no arrow.
const NO_SOLUTION = 'nosolution';
// Content with these can't go in a popup: it is part of the exercise.
const INTERACTIVE = /<custom-(input|select|drag|drop|checkbox|clickable|radiogroup|textarea|render-zone|sequencial|layer|related)/i;
// What was last tapped, for placing text that appears because of it.
let lastTap = { el: null, at: 0 };
document.addEventListener('click', (e) => {
  lastTap = { el: e.target.closest?.('button, .clickable, .option, .zone, .layer, [role="button"]') || e.target, at: performance.now() };
}, { capture: true });
const svgEl = (tag, attrs = {}) => {
  const el = document.createElementNS('http://www.w3.org/2000/svg', tag);
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
  return el;
};
const PAIR_COLORS = ['#e76f51', '#2a9d8f', '#d4a017', '#8e7dbe', '#f4a261', '#457b9d', '#d62828', '#6a994e', '#bc6c25', '#3a86ff'];
const closeSheet = () => document.getElementById('sheet').close();

// Linked words reach the page through many paths (pairs, zones, popups, translations); wherever one
// lands as raw markup, it becomes the tappable word of the current exercise.
let activePlayer = null;
new MutationObserver((records) => {
  if (!activePlayer) return;
  for (const r of records) {
    for (const n of r.addedNodes) {
      if (n.nodeType !== 1) continue;
      const links = n.matches('custom-link') ? [n] : n.querySelectorAll('custom-link');
      for (const el of links) el.replaceWith(activePlayer.link(el.id, el));
    }
  }
}).observe(document.body, { childList: true, subtree: true });

export class Player {
  constructor(opts) {
    Object.assign(this, opts);
    activePlayer = this;
    this.controls = [];
    this.groups = new Map();
    this.buttons = [];
    this.zones = [];
    this.related = new Map();
    this.unsupported = new Set();
    this.selected = null;
    this.pairing = null;
    this.attempt = 0;
    this.done = false;
    this.pageIndex = 0;
    this.startedAt = Date.now();
  }

  destroy() {
    document.documentElement.style.removeProperty('--tint');
    delete this.root.dataset.ex;
    document.body.classList.remove('paged');
    stopAudio();
    this.recorder?.close();
  }

  async start() {
    const base = this.path;
    this.root.dataset.ex = base;
    const [config, texts, common] = await Promise.all([
      ext(`${base}/config/activity.json`),
      ext(`${base}/config/transcriptions_ca.json`),
      ext('config/transcriptions_ca.json'),
    ]);
    this.common = common || {};
    if (!config) throw new Error(`Activity ${base} not found`);
    this.config = config;
    this.texts = texts || {};
    this.score = config.scoreConfig || {};
    this.maxAttempts = this.score.maxAttempts > 0 ? this.score.maxAttempts : Infinity;
    this.zoneTriggers = new Set();
    const walk = (o) => {
      if (Array.isArray(o)) return o.forEach(walk);
      if (!o || typeof o !== 'object') return;
      for (const k of ['htmlContentMap', 'sequentialContentConfigMap', 'audioMap', 'sequentialActionConfigMap']) if (o[k]) Object.keys(o[k]).forEach((x) => this.zoneTriggers.add(x));
      Object.values(o).forEach(walk);
    };
    walk(config.pageConfigList);
    this.lang = localStorage.getItem('english') === '1';
    this.render();
    if (this.lang) this.applyEnglish();
  }

  // ---------- shell ----------

  render() {
    const cfg = this.config;
    // Pages that share the same instructions show them once, above the pages.
    const headKey = (p) => JSON.stringify([this.texts.pageTextMap?.[p.id]?.title, this.texts.pageTextMap?.[p.id]?.subtitle]);
    const shared = cfg.pageConfigList.length > 1 && new Set(cfg.pageConfigList.map(headKey)).size === 1;
    const sharedHead = shared ? this.pageHead(cfg.pageConfigList[0]) : null;
    sharedHead?.classList.add('shared');
    const pages = cfg.pageConfigList.map((p, i) => this.renderPage(p, i, shared));
    this.pages = pages;
    const intro = this.texts.initialAssistantText;
    const color = cfg.layoutConfig?.introColor;
    if (color) document.documentElement.style.setProperty('--accent', color);
    this.root.replaceChildren(
      ...(this.unsupported.size ? [h('a', { class: 'notice', href: this.original, target: '_blank', rel: 'noopener', 'aria-label': 'Parla.cat' }, icon('warn'), icon('external'))] : []),
      ...(intro ? [h('div', { class: 'tip' },
        h('img', { class: 'tip-icon', src: asset('assets/img/menu-bar/btn_assistant.svg'), alt: '' }),
        h('div', { class: 'tip-body' },
          h('div', { html: intro, 'data-tr': 'top|initialAssistantText' }),
          cfg.initialAssistantConfig?.audio ? h('div', { class: 'tip-audio' }, this.audioBtn(cfg.initialAssistantConfig.audio)) : null))] : []),
      sharedHead,
      ...pages,
    );
    makeSentencesTappable(this.root);
    this.renderTools();
    this.showPage(0, false);
    if (!this.controls.length && !this.score.isScoring) this.recordResult();
    this.refresh();
  }

  introBar() {
    const TYPES = {
      hasListenIcon: ['btn_listen', 'listen'], hasReadIcon: ['btn_read', 'read'], hasWriteIcon: ['btn_write', 'write'],
      hasSpeakIcon: ['btn_speak', 'speak'], hasLexicIcon: ['btn_lexicon', 'lexicon'], hasMorphologyIcon: ['btn_morphology', 'morphology'],
      hasSyntaxIcon: ['btn_syntax', 'syntax'], hasPhoneticsIcon: ['btn_phonectics', 'phonectics'], hasOrthographyIcon: ['btn_orthography', 'orthography'],
      hasSocioCulturalIcon: ['btn_sociocultural', 'socioCultural'], hasTutorIcon: ['btn_corrected', 'corrected'],
    };
    const c = this.common;
    const badges = (this.config.typologyList || []).filter((t) => TYPES[t]).map((t) => {
      const [file, key] = TYPES[t];
      return h('span', { class: 'type-badge' }, h('img', { src: asset(`assets/img/intro/${file}.svg`), alt: '' }), c[key] || null);
    });
    const sc = this.config.scoreConfig || {};
    const attempts = { 1: 'attempts1', 2: 'attempts2', 3: 'attempts3' }[sc.maxAttempts];
    let score = null;
    if (sc.isScoring) score = ['scores_watch_out', `${c.scores || ''}${c[attempts] || ''}`];
    else if (sc.maxAttempts === -1) score = ['infinite', c.unlimited || ''];
    else if (attempts) score = [null, `${c.notScores || ''}${c[attempts] || ''}`];
    if (!badges.length && !score) return null;
    return h('div', { class: 'intro-bar' }, ...badges,
      score ? h('span', { class: `score-badge ${sc.isScoring ? 'scoring' : ''}` }, score[0] ? h('img', { src: asset(`assets/img/intro/${score[0]}.svg`), alt: '' }) : null, score[1].trim()) : null);
  }

  renderTools() {
    const t = [];
    if (this.controls.length) t.push(h('button', { class: 'icon-btn', 'aria-label': 'Esborra', onclick: () => this.clearAnswers() }, icon('eraser')));
    const rateLabel = h('span', {}, `${ttsRate()}×`);
    const speed = h('button', { class: 'icon-btn speed-btn', 'aria-label': 'Velocitat' }, icon('speed'), rateLabel);
    speed.addEventListener('click', () => {
      const next = ttsRate() === 1 ? 0.75 : 1;
      localStorage.setItem('ttsRate', String(next));
      rateLabel.textContent = `${next}×`;
      setTtsRate(next);
    });
    t.push(speed);
    // English: Parla.cat's own English version of the texts it translates, in place of the Catalan.
    t.push(h('button', { class: `icon-btn ${this.lang ? 'active' : ''}`, 'aria-label': 'English', 'aria-pressed': String(!!this.lang), onclick: () => {
      this.lang = !this.lang;
      localStorage.setItem('english', this.lang ? '1' : '');
      this.renderTools();
      this.applyEnglish();
    } }, icon('globe')));
    t.push(h('a', { class: 'icon-btn', href: this.original, target: '_blank', rel: 'noopener', 'aria-label': 'Obre a Parla.cat' }, icon('external')));
    this.tools.replaceChildren(...t);
  }

  // Black buttons only mean checking towards the first grade, which Parla.cat keeps.
  firstGrading() {
    return !!this.score.isScoring && !this.done && !this.record?.recorded;
  }

  hasCheck() {
    return this.controls.length > 0 && (this.score.isScoring || this.config.menuBtnConfigStateMap?.verifyAllBtn === 'enabled');
  }

  renderBottom() {
    const n = this.pages.length;
    const prevPage = this.pageIndex > 0;
    const nextPage = this.pageIndex < n - 1;
    const go = (hash) => { if (hash) location.hash = hash; };
    // Once the exercise is graded (now, or on Parla.cat before), the check turns white with a green tick.
    const graded = this.done || !!this.record?.recorded;
    const check = this.hasCheck() ? h('button', { class: `btn act ${graded ? 'graded' : this.firstGrading() ? 'primary' : ''}`, 'aria-label': 'Comprova', onclick: () => this.checkAll() }, icon('check')) : null;
    const grammar = this.texts.grammarHtmlContent ? h('button', { class: 'btn act', 'aria-label': 'Gramàtica', onclick: () => this.showGrammar() }, icon('book')) : null;
    const pager = n > 1 ? h('div', { class: 'pager' },
      h('button', { class: 'btn', 'aria-label': 'Pàgina anterior', disabled: !prevPage, onclick: () => this.showPage(this.pageIndex - 1) }, icon('back')),
      h('span', { class: 'page-no' }, `${this.pageIndex + 1} / ${n}`),
      h('button', { class: 'btn', 'aria-label': 'Pàgina següent', disabled: !nextPage, onclick: () => this.showPage(this.pageIndex + 1) }, icon('next'))) : null;
    this.bottom.replaceChildren(...[
      pager,
      h('div', { class: 'bar' },
        h('button', { class: 'btn nav', 'aria-label': 'Anterior', disabled: !this.prev, onclick: () => go(this.prev) }, icon('back')),
        h('div', { class: 'mid' }, grammar, check),
        h('button', { class: 'btn nav', 'aria-label': 'Següent', disabled: !this.next, onclick: () => this.leaveForward() }, icon('next'))),
    ].filter(Boolean));
    document.body.classList.toggle('paged', n > 1);
    this.bottom.hidden = false;
    this.renderTools();
  }

  // Moving on from a scored exercise whose first attempt hasn't reached Parla.cat (it grades the first
  // attempt) asks first: check it now, or move on anyway.
  leaveForward() {
    const unsent = this.record && this.score.isScoring && this.controls.length && !this.record.recorded && !['ok', 'pending'].includes(this.recording);
    if (!unsent) { location.hash = this.next; return; }
    // The one place with text of the app's own (the user asked for it): in English, not invented Catalan.
    openSheet(h('div', { class: 'skip-warn' },
      icon('warn'),
      h('p', { class: 'skip-title' }, "This exercise hasn't been checked yet"),
      h('p', { class: 'skip-text' }, 'Parla.cat only grades your first attempt. If you move on now, it stays without a grade until you come back and check it.'),
      h('div', { class: 'actions' },
        h('button', { class: 'btn primary', onclick: () => { closeSheet(); this.checkAll(); } }, 'Check now'),
        h('button', { class: 'btn', onclick: () => { closeSheet(); location.hash = this.next; } }, 'Skip'))));
  }

  // Clears the answers. Practice exercises start over completely; in scored ones answers already
  // checked and locked stay, so used attempts and the recorded result can't be undone.
  clearAnswers() {
    const full = !this.score.isScoring;
    for (const c of this.controls) {
      if (c.locked && !full) continue;
      if (c.locked) {
        c.locked = false;
        c.lock(false);
        c.el.querySelectorAll?.('.chip.fixed').forEach((x) => x.classList.remove('fixed', 'ok'));
      }
      c.reset();
      if (full) delete c.triesLeft;
      this.mark(c, null);
      this.updateRelated(c);
    }
    if (full) {
      for (const g of this.groups.values()) g.verified = false;
      this.done = false;
      this.result = null;
      this.attempt = 0;
      this.root.classList.remove('solved');
      this.root.querySelectorAll('.option.right').forEach((o) => o.classList.remove('right'));
    }
    this.pick(null);
    this.target(null);
    this.pairing?.classList.remove('picked');
    this.pairing = null;
    this.renderBottom();
    this.refresh();
  }

  // Changing page keeps the instructions above out of the way: the view starts at the page's content.
  showPage(i, scroll = true) {
    this.pageIndex = i;
    const tint = this.config.pageConfigList[i]?.color || this.config.layoutConfig?.introColor;
    if (tint) document.documentElement.style.setProperty('--tint', tint);
    else document.documentElement.style.removeProperty('--tint');
    this.pages.forEach((p, j) => { p.hidden = j !== i; });
    // Scrolled to the exercise itself: past the page's heading and an example box above it.
    const example = (c) => c.querySelector('.example') && !c.querySelector('.slot, .gap, .chip, .option, .check, .pair, input, select, textarea');
    const content = scroll && [...this.pages[i].children].find((c) => !c.matches('.page-head') && !example(c));
    const top = document.getElementById('top').getBoundingClientRect().bottom;
    window.scrollTo(0, content ? content.getBoundingClientRect().top + window.scrollY - top - 12 : 0);
    this.renderBottom();
  }

  // ---------- English ----------

  async loadEnglish() {
    this.english ||= (await ext(`${this.path}/config/transcriptions_en.json`)) || {};
    return this.english;
  }

  englishFor(t, key) {
    const [kind, a, b] = key.split('|');
    if (kind === 'page') return t.pageTextMap?.[a]?.[b];
    if (kind === 'widget') return b === 'title' ? t.widgetTextMap?.[a]?.htmlItemTitle || t.widgetTextMap?.[a]?.htmlContent : t.widgetTextMap?.[a]?.htmlContent;
    if (kind === 'example') return t.exampleDialogMap?.[a]?.htmlContent;
    return t[a];
  }

  // Swaps every marked text for its English version (or back). The Catalan nodes are kept aside, so
  // switching back restores them as they were.
  async applyEnglish() {
    const t = this.lang ? await this.loadEnglish() : null;
    for (const el of this.root.querySelectorAll('[data-tr]')) {
      const en = t && this.englishFor(t, el.dataset.tr);
      const keep = (n) => n.nodeType === 1 && n.matches('.widget-btns');
      if (en && !/<custom-/i.test(en)) {
        if (el.catalan) continue;
        el.catalan = [...el.childNodes].filter((n) => !keep(n));
        const frag = htmlFragment(en);
        normalizeLayout(frag);
        classifyLayout(frag, this.path);
        const anchor = [...el.childNodes].find(keep) || null;
        el.catalan.forEach((n) => n.remove());
        el.english = [...frag.childNodes];
        el.insertBefore(frag, anchor);
        el.classList.add('in-english');
      } else if (el.catalan) {
        const anchor = [...el.childNodes].find(keep) || null;
        el.english.forEach((n) => n.remove());
        el.catalan.forEach((n) => el.insertBefore(n, anchor));
        el.catalan = el.english = null;
        el.classList.remove('in-english');
      }
    }
  }

  showGrammar() {
    openSheet(this.linked((this.lang && this.english?.grammarHtmlContent) || this.texts.grammarHtmlContent || ''));
  }

  // ---------- pages & widgets ----------

  pageHead(page) {
    const texts = this.texts.pageTextMap?.[page.id] || {};
    return (texts.title || texts.subtitle) ? h('div', { class: 'page-head' },
      texts.title && h('h2', { html: texts.title, 'data-tr': `page|${page.id}|title` }),
      texts.subtitle && h('div', { class: 'subtitle', html: texts.subtitle, 'data-tr': `page|${page.id}|subtitle` }),
      this.introBar()) : this.introBar();
  }

  renderPage(page, index, sharedHead = false) {
    const head = sharedHead ? null : this.pageHead(page);
    return h('section', { class: `page page-${page.pageComponent || 'column'}`, 'data-page': index, style: page.color ? `--page:${page.color}` : null },
      head,
      page.backgroundImgConfig?.image ? h('div', { class: 'widget page-bg' }, img(page.backgroundImgConfig.image)) : null,
      ...(page.widgetConfigList || []).map((w) => this.renderWidget(w)));
  }

  renderWidget(cfg) {
    const kind = cfg.widgetComponent;
    const text = this.texts.widgetTextMap?.[cfg.id] || {};
    let body;
    switch (kind) {
      case 'html_wrapper':
      case 'sentence_widget':
        body = this.htmlWidget(cfg, text);
        break;
      case 'media_widget':
        body = this.mediaWidget(cfg, text);
        break;
      case 'radio_group':
      case 'radio_group_inline':
        body = this.radioGroup(cfg, cfg.id, text, kind === 'radio_group_inline');
        break;
      case 'radio_group_table':
        body = this.radioTable(cfg);
        break;
      case 'widget_wrapper':
        body = h('div', { class: `wrap wrap-${cfg.renderMode || 'column'}` }, ...(cfg.widgetConfigList || []).map((w) => this.renderWidget(w)));
        break;
      case 'btns_widget':
        body = h('div', { class: 'btns-widget' }, ...(cfg.btnsWidgetConfigList || []).map((b) => this.buttonsBlock(b.btnsConfigMap || {}, cfg.id)));
        break;
      case 'arrows_table':
      case 'arrows_table_auto':
        body = this.arrowsTable(cfg, kind === 'arrows_table_auto');
        break;
      case 'time_game': body = timeGame(cfg); break;
      case 'memory_game': body = memoryGame(cfg); break;
      case 'casino_game': body = casinoGame(cfg); break;
      case 'radiogroup_wizard': body = radioWizard(cfg, (x) => this.linked(x)); break;
      case 'word_search_widget': body = wordSearch(cfg); break;
      case 'dialog_widget': body = dialogGame(cfg, this); break;
      default:
        body = this.unsupportedEl(kind);
    }
    const el = h('div', { class: `widget w-${kind} ${cfg.classNames || ''}`, 'data-widget': cfg.id }, body);
    if (cfg.style) el.style.cssText = cfg.style;
    this.updateEmpty(el);
    return el;
  }

  updateEmpty(el) {
    for (let w = el?.closest?.('.widget') || el; w; w = w.parentElement?.closest('.widget')) {
      const empty = !w.textContent.replace(/\u00a0/g, ' ').trim() && !w.querySelector('img, video, audio, input, select, textarea, button, svg');
      w.classList.toggle('is-empty', empty);
      // Pictures or videos with nothing else beside them need no card around them.
      const bare = !empty && !w.textContent.replace(/\u00a0/g, ' ').trim() && !!w.querySelector('img, video')
        && !w.querySelector('audio, input, select, textarea, button, a, .zone, .chip, [role="button"]');
      w.classList.toggle('bare', bare);
    }
  }

  unsupportedEl(kind) {
    this.unsupported.add(kind);
    return h('a', { class: 'unsupported', href: this.original, target: '_blank', rel: 'noopener', 'aria-label': 'Parla.cat' }, icon('warn'), icon('external'));
  }

  innerConfig(widget, id) {
    return widget.innerWidgetConfigMap?.[id] || this.findInner(id);
  }

  findInner(id) {
    if (!this.innerIndex) {
      this.innerIndex = new Map();
      const walk = (o) => {
        if (Array.isArray(o)) o.forEach(walk);
        else if (o && typeof o === 'object') {
          if (o.innerWidgetConfigMap) for (const [k, v] of Object.entries(o.innerWidgetConfigMap)) this.innerIndex.set(k, v);
          Object.values(o).forEach(walk);
        }
      };
      walk(this.config.pageConfigList);
    }
    return this.innerIndex.get(id);
  }

  htmlWidget(cfg, text) {
    const frag = htmlFragment(text.htmlContent || '');
    normalizeLayout(frag);
    this.pickTexts = [];
    this.upgrade(frag, cfg);
    classifyLayout(frag, this.path);
    // Plain text blocks can show Parla.cat's English version; blocks with answer fields stay as they are.
    const textOnly = !/<custom-/i.test(text.htmlContent || '');
    const box = h('div', { class: 'html', 'data-tr': textOnly ? `widget|${cfg.id}` : null }, frag);
    for (const attach of this.pickTexts) attach(box);
    this.pickTexts = [];
    const btns = cfg.sentenceWidgetConfig?.btnsConfigMap;
    if (btns) box.append(h('div', { class: 'widget-btns' }, this.buttonsBlock(btns, cfg.id)));
    return box;
  }

  upgrade(root, widget) {
    const customs = [...root.querySelectorAll('*')].filter((el) => el.tagName.startsWith('CUSTOM-'));
    this.built ||= new Map();
    for (const el of customs) {
      const id = el.getAttribute('id');
      const tag = el.tagName.toLowerCase();
      // Content that reappears when a zone changes keeps its element (and the answer in it).
      const reusable = id && tag !== 'custom-render-zone' && tag !== 'custom-sequencial-render-zone' && tag !== 'custom-chrono';
      const previous = reusable ? this.built.get(id) : null;
      if (previous) { el.replaceWith(previous); continue; }
      const cfg = this.innerConfig(widget, id) || {};
      const built = this.inner(tag, cfg, id, widget, el);
      if (built && reusable && built instanceof Element) this.built.set(id, built);
      if (built) {
        const style = el.getAttribute('style');
        if (style && built instanceof Element && !built.classList.contains('chip-home')) built.style.cssText += ';' + style;
        el.replaceWith(built);
        // Parts can carry more parts in their own content (a zone inside an answer option).
        if (built instanceof Element && [...built.querySelectorAll('*')].some((x) => x.tagName.startsWith('CUSTOM-'))) this.upgrade(built, widget);
      } else {
        el.remove();
      }
    }
    this.attachAudioToChips(root);
  }

  // A listen button that sits right next to a draggable word travels with it.
  attachAudioToChips(root) {
    for (const home of root.querySelectorAll('.chip-home')) {
      const parent = home.parentElement;
      if (!parent) continue;
      const siblings = [...parent.children];
      const btns = siblings.filter((s) => s.classList.contains('btns'));
      if (siblings.length !== 2 || btns.length !== 1) continue;
      const listen = btns[0].querySelectorAll('button');
      if (listen.length !== 1 || !listen[0].dataset.audio) continue;
      this.chipAudio(home.firstElementChild, listen[0].dataset.audio);
      btns[0].remove();
    }
  }

  chipAudio(chip, src) {
    if (!chip || chip.querySelector('.chip-audio')) return;
    const a = h('span', { class: 'chip-audio', role: 'button', 'aria-label': 'Escolta' }, icon('speaker'));
    a.addEventListener('click', (e) => {
      e.stopPropagation();
      playAudio(src, a);
    });
    chip.prepend(a);
  }

  inner(tag, cfg, id, widget, el) {
    const group = widget.id;
    switch (tag) {
      case 'custom-input': return this.input(cfg, id, group);
      case 'custom-select': return this.select(cfg, id, group);
      case 'custom-drag': return this.drag(cfg, id);
      case 'custom-drop':
      case 'custom-drop-group': return this.drop(cfg, id, group);
      case 'custom-btns': return this.buttonsBlock(cfg.btnsConfigMap || {}, group, cfg.relatedWidgetStateIdList, id);
      case 'custom-checkbox': return this.checkbox(cfg, id, group);
      case 'custom-clickable': return this.clickable(cfg, id);
      case 'custom-render-zone':
      case 'custom-sequencial-render-zone': return this.zone(cfg, id);
      case 'custom-related-zone': return this.relatedZone(cfg, id);
      case 'custom-link': return this.link(id, el);
      case 'custom-layer-wrapper': return this.layerMap(cfg, id);
      case 'custom-radiogroup-wrapper': return this.radioGroup(cfg, id, this.texts.widgetTextMap?.[id] || {}, false, group, false, el.getAttribute('auto') === 'true');
      case 'custom-btn-transcription': return this.textButton(null, () => this.showTranscription(id));
      case 'custom-btn-audio':
      case 'custom-audio-control': {
        const src = cfg.audio || el.getAttribute('src') || el.getAttribute('audio');
        if (!src) return null;
        const b = this.audioBtn(src);
        // Parla.cat plays these itself when they appear; the button stays to listen again.
        if (el.hasAttribute('disabled')) b.dataset.autoplay = '1';
        return b;
      }
      case 'custom-textarea': return h('textarea', { class: 'free', rows: 4, });
      case 'custom-tooltip': {
        const tip = el.getAttribute('tooltip');
        if (!tip) return h('span', { html: this.texts.widgetTextMap?.[id]?.htmlContent || cfg.htmlContent || el.innerHTML });
        const b = h('button', { class: el.innerHTML.trim() ? 'word' : 'icon-btn', type: 'button', 'aria-label': 'Adjunt', html: el.innerHTML.trim() || null }, el.innerHTML.trim() ? null : icon('external'));
        b.addEventListener('click', () => openSheet(tip));
        return b;
      }
      case 'custom-chrono': {
        const next = (cfg.timerConfigList || []).some((t) => t.actionId === 'nextPage');
        if (!next) return this.chrono(cfg);
        return h('div', { class: 'widget-btns' }, h('button', { class: 'btn round big', type: 'button', 'aria-label': 'Comença', onclick: () => this.showPage(Math.min(this.pageIndex + 1, this.pages.length - 1)) }, icon('play')));
      }
      case 'custom-action-handler':
        if (cfg.sequentialActionConfigMap) (this.actionSequences ||= []).push(cfg.sequentialActionConfigMap);
        return null;
      case 'custom-pick-list': return this.pickList(cfg, id, group);
      case 'custom-slider': return this.slider(cfg, id);
      default: return this.unsupportedEl(cfg.innerWidgetComponent || tag.replace('custom-', ''));
    }
  }

  mediaWidget(cfg) {
    const m = cfg.mediaWidgetConfig || {};
    const parts = [];
    if (m.titleHtmlContent) {
      const t = htmlFragment(m.titleHtmlContent);
      this.upgrade(t, cfg);
      parts.push(h('div', { class: 'media-title' }, t));
    }
    if (m.imageConfig) {
      const ic = m.imageConfig;
      const image = img(ic.image);
      const html = ic.htmlContent ? h('div', { class: 'media-text', html: ic.htmlContent }) : null;
      parts.push(h('figure', { class: 'media-image' }, ic.position === 'top' ? [html, image] : [image, html]));
    }
    if (m.videoConfig?.video) {
      const v = m.videoConfig;
      const video = h('video', { src: asset(v.video), controls: true, playsinline: true, preload: 'metadata' });
      video.muted = !!v.isMuted;
      for (const [lang, src] of Object.entries(v.transcriptionMap || {}).filter(([l]) => l === 'ca')) {
        video.append(h('track', { kind: 'subtitles', srclang: lang, label: 'Català', src: extUrl(src.replace(/^external\//, '')) }));
      }
      parts.push(video);
      if (v.transcriptionBtnConfig) parts.push(h('div', { class: 'widget-btns' }, this.textButton(null, () => this.showTranscription(v.transcriptionBtnConfig.transcriptionId))));
    }
    if (m.audioConfig?.audio) {
      const a = m.audioConfig;
      parts.push(h('div', { class: 'widget-btns' }, this.audioBtn(a.audio),
        a.transcriptionBtnConfig && this.textButton(null, () => this.showTranscription(a.transcriptionBtnConfig.transcriptionId))));
    }
    if (m.footerConfig?.htmlContent) parts.push(h('figcaption', { html: m.footerConfig.htmlContent }));
    const imageOnly = m.imageConfig && !m.imageConfig.htmlContent && !m.videoConfig && !m.audioConfig && !m.titleHtmlContent && !m.footerConfig;
    return h('div', { class: `media ${imageOnly ? 'image-only' : ''}` }, ...parts);
  }

  // ---------- controls ----------

  addControl(c) {
    c.marked = null;
    if (this.exampleControls) { this.exampleControls.push(c); return c; }
    if (c.optional) return c;
    this.controls.push(c);
    if (!this.groups.has(c.group)) this.groups.set(c.group, { verified: false, controls: [] });
    this.groups.get(c.group).controls.push(c);
    if (this.pages && this.controls.length === 1) queueMicrotask(() => this.renderBottom());
    return c;
  }

  changed(c) {
    if (c.marked && !c.locked) this.mark(c, null);
    this.refresh();
    if (this.chronoWaiting) { const go = this.chronoWaiting; this.chronoWaiting = null; go(); }
  }

  // A timed sequence: each step shows content, counts down, then fires its action. When the sequence is
  // action-controlled, the next step waits for an answer.
  chrono(cfg) {
    const steps = cfg.timerConfigList || [];
    const clock = h('span', { class: 'chrono-clock' });
    const start = h('button', { class: 'btn round big', type: 'button', 'aria-label': 'Comença' }, icon('play'));
    const box = h('div', { class: 'chrono' }, start, clock);
    if (cfg.isHidden) box.hidden = false;
    let timer = null;
    const run = (i) => {
      this.emit(`chronoInitialized_${i}`);
      if (i >= steps.length) { clock.textContent = ''; this.emit('chronoEnded'); return; }
      let left = steps[i].seconds || 0;
      clock.textContent = String(left);
      clearInterval(timer);
      timer = setInterval(() => {
        left -= 1;
        clock.textContent = String(Math.max(left, 0));
        if (left > 0) return;
        clearInterval(timer);
        this.emit(steps[i].actionId);
        if (cfg.isActionControlled) this.chronoWaiting = () => run(i + 1);
        else run(i + 1);
      }, 1000);
    };
    start.addEventListener('click', () => { start.hidden = true; this.chronoActive = true; run(0); });
    return box;
  }

  mark(c, state) {
    c.marked = state;
    if (c.reveal && (state === 'ok' || state === 'bad')) c.reveal.hidden = false;
    c.el.classList.toggle('ok', state === 'ok');
    c.el.classList.toggle('bad', state === 'bad');
    c.el.classList.toggle('missing', state === 'empty');
    c.onMark?.(state);
  }

  // Pick list: words or phrases picked from the exercise text. On a phone, tapping replaces mouse
  // selection: tap a word, or a first and a last word for a phrase, then add it to the list.
  pickList(cfg, id, group) {
    const sol = cfg.solutionList || [];
    const strip = new Set(cfg.toDeleteCharList || []);
    let picked = [];
    let words = [];
    let from = null;
    let to = null;
    const list = h('div', { class: 'pick-items' });
    const count = h('span', { class: 'pick-count' });
    const add = h('button', { class: 'btn round', type: 'button', 'aria-label': 'Inclou', disabled: true }, icon('plus'));
    const el = h('div', { class: 'pick-list' }, h('div', { class: 'pick-head' }, add, count), list);
    const span = () => {
      if (from == null) return [];
      const [a, b] = [Math.min(from, to), Math.max(from, to)];
      return words.slice(a, b + 1);
    };
    const phrase = () => {
      const sel = span();
      if (!sel.length) return '';
      const r = document.createRange();
      r.setStartBefore(sel[0]);
      r.setEndAfter(sel[sel.length - 1]);
      let text = r.toString().replace(/\s+/g, ' ').trim();
      if (strip.has(text.slice(-1))) text = text.slice(0, -1);
      return text;
    };
    const paint = () => {
      const sel = new Set(span());
      for (const w of words) w.classList.toggle('on', sel.has(w));
      const text = phrase();
      add.disabled = c.locked || !text || picked.some((p) => p.word === text);
      count.textContent = String(picked.length);
      list.replaceChildren(...picked.map((p) => {
        const chip = h('button', { class: `chip pick ${p.state || ''}`, type: 'button' }, p.word);
        chip.addEventListener('click', () => {
          if (c.locked || p.state === 'ok') return;
          picked = picked.filter((x) => x !== p);
          paint();
          this.changed(c);
        });
        return chip;
      }));
    };
    add.addEventListener('click', () => {
      const text = phrase();
      if (!text || picked.some((p) => p.word === text)) return;
      picked.push({ word: text });
      from = to = null;
      paint();
      this.changed(c);
    });
    const tap = (w) => {
      if (c.locked) return;
      const i = words.indexOf(w);
      const block = (x) => x.closest('p, li, td, div');
      if (from == null || block(words[from]) !== block(w)) { from = to = i; }
      else if (from === to && i === from) { from = to = null; }
      else to = i;
      paint();
    };
    // The text of the same widget becomes tappable words once the widget is assembled.
    (this.pickTexts ||= []).push((root) => {
      root.classList.add('pick-text');
      const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
        acceptNode: (n) => (n.parentElement.closest('.pick-list, button, .word, input, select, .translation, script, style') ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT),
      });
      const nodes = [];
      while (walker.nextNode()) nodes.push(walker.currentNode);
      for (const node of nodes) {
        const parts = node.textContent.split(/([\p{L}\p{M}\p{N}·]+)/u);
        if (parts.length < 2) continue;
        node.replaceWith(...parts.filter(Boolean).map((part) => {
          if (!/^[\p{L}\p{M}\p{N}·]+$/u.test(part)) return part;
          const w = h('span', { class: 'pw' }, part);
          w.addEventListener('click', () => tap(w));
          return w;
        }));
      }
      words = [...root.querySelectorAll('.pw')];
    });
    const c = this.addControl({
      id, group, el,
      empty: () => !picked.length,
      correct: () => picked.length > 0 && picked.every((p) => sol.includes(p.word)),
      response: () => picked.map((p) => p.word).join('|'),
      solution: () => sol.join('|'),
      lock: (v) => { add.disabled = v || add.disabled; },
      reset: () => { picked = []; from = to = null; paint(); },
      solve: () => {
        const seen = new Set();
        picked = sol.filter((w) => !seen.has(w.toLowerCase()) && seen.add(w.toLowerCase())).map((word) => ({ word, state: 'ok' }));
        paint();
      },
    });
    c.onMark = (state) => {
      if (state !== 'ok' && state !== 'bad') return;
      for (const p of picked) p.state = sol.includes(p.word) ? 'ok' : 'bad';
      paint();
    };
    paint();
    return el;
  }

  // Slider: each step shows its own content in the zones that listen to it.
  slider(cfg, id) {
    const legends = cfg.legendList || [];
    const input = h('input', { type: 'range', min: 0, max: Math.max(legends.length - 1, 1), step: 1, value: cfg.initialValue || 0, 'aria-label': legends.join(' / ') });
    input.addEventListener('input', () => this.emit(`${id}_${input.value}`));
    return h('div', { class: 'slider' }, input, h('div', { class: 'slider-legend' }, ...legends.map((l) => h('span', {}, l))));
  }

  input(cfg, id, group) {
    const el = h('input', {
      class: 'gap', type: 'text', autocapitalize: 'off', autocorrect: 'off', autocomplete: 'off', spellcheck: 'false',
      enterkeyhint: 'next', style: cfg.width ? `--w:${cfg.width}` : '',
    });
    const sol = cfg.solutionList || [];
    if (!sol.length) return el;
    const none = sol.includes(NO_SOLUTION);
    const c = this.addControl({
      id, group, el,
      empty: () => !none && !norm(el.value),
      correct: () => (none ? !norm(el.value) : sol.some((s) => same(s, el.value))),
      response: () => norm(el.value),
      solution: () => (none ? '' : sol[0] ?? ''),
      lock: (v) => { el.readOnly = v; },
      reset: () => { el.value = ''; },
      solve: () => { el.value = none ? '' : sol[0] ?? ''; },
      // A right answer takes the solution's own capitals and accents.
      onMark: (state) => {
        const match = state === 'ok' && !none && sol.find((s) => same(s, el.value));
        if (match) el.value = match;
      },
    });
    el.addEventListener('input', () => this.changed(c));
    el.addEventListener('keydown', (e) => {
      if (e.key !== 'Enter') return;
      const inputs = [...this.root.querySelectorAll('input.gap:not([readonly])')].filter((x) => x.offsetParent);
      const next = inputs[inputs.indexOf(el) + 1];
      if (next) next.focus();
      else el.blur();
    });
    return el;
  }

  select(cfg, id, group) {
    const el = h('select', { class: 'gap', style: cfg.width ? `--w:${cfg.width}` : '' },
      h('option', { value: '' }, '…'),
      ...(cfg.optionList || []).map((o) => h('option', { value: o.value }, o.label)));
    const sol = cfg.solutionList || [];
    if (!sol.length) {
      el.disabled = true;
      el.firstChild.textContent = '—';
      return el;
    }
    const c = this.addControl({
      id, group, el,
      empty: () => !sol.includes(NO_SOLUTION) && !el.value,
      correct: () => (sol.includes(NO_SOLUTION) ? !el.value : sol.includes(el.value)),
      response: () => el.value,
      solution: () => sol[0] ?? '',
      lock: (v) => { el.disabled = v; },
      reset: () => { el.value = ''; },
      solve: () => { el.value = sol[0] ?? ''; },
    });
    el.addEventListener('change', () => { this.changed(c); if (el.value) this.emit(`${id}_${el.value}`); });
    return el;
  }

  checkbox(cfg, id, group) {
    const el = h('button', { class: 'check', type: 'button', 'aria-pressed': 'false' },
      h('span', { class: 'box' }, icon('check')), cfg.image ? img(cfg.image) : null, cfg.htmlContent ? h('span', { html: cfg.htmlContent }) : null);
    const want = cfg.solution === 'checked';
    const on = () => el.getAttribute('aria-pressed') === 'true';
    const set = (v) => el.setAttribute('aria-pressed', String(v));
    const c = this.addControl({
      id, group, el,
      empty: () => false,
      correct: () => on() === want,
      response: () => (on() ? 'checked' : ''),
      solution: () => (want ? 'checked' : ''),
      lock: (v) => { el.disabled = v; },
      reset: () => set(false),
      solve: () => set(want),
    });
    el.addEventListener('click', () => { set(!on()); this.changed(c); });
    if (cfg.btnsConfigMap) return h('span', { class: 'check-wrap' }, el, this.buttonsBlock(cfg.btnsConfigMap, group, [id]));
    return el;
  }

  radioGroup(cfg, id, text, inline, group = id, compact = false, auto = false) {
    const rc = cfg.radioGroupConfig || {};
    let value = '';
    const options = (rc.optionConfigList || []).map((o) => {
      const label = (o.htmlContent || '').trim();
      const b = h('button', { class: `option ${compact ? 'dot' : ''}`, type: 'button', 'data-value': o.value, 'aria-label': compact ? `Opció ${o.value}` : null },
        compact ? h('span', { class: 'dot-mark' }) : h('span', { class: 'radio-mark' }),
        (o.image || o.radioImageConfig?.image) ? img(o.image || o.radioImageConfig.image, { style: o.radioImageConfig?.style || '' }) : null,
        !compact && label ? h('span', { class: 'option-text', html: label }) : null);
      // Pictures whose author asked for at least 14em hold details to look at: one per row, full width.
      const [, minW, unit] = /min-width:\s*([\d.]+)(em|px)/.exec(o.radioImageConfig?.style || '') || [];
      if (minW && (unit === 'em' ? minW * 16 : +minW) >= 224) b.classList.add('big');
      b.addEventListener('click', () => {
        if (c.locked) return;
        value = o.value;
        options.forEach((x) => x.classList.toggle('selected', x === b));
        this.changed(c);
        this.emit(`${id}_${o.value}`);
        if (o.id) this.emit(`${id}_${o.id}`);
        // Checked on the spot: a right choice stays, a wrong one shakes and clears.
        if (auto) {
          if (c.correct()) {
            this.mark(c, 'ok');
            c.locked = true;
            this.emit(`${id}_verified_correct`);
          } else {
            b.classList.add('bad');
            this.emit(`${id}_verified_incorrect`);
            setTimeout(() => { value = ''; b.classList.remove('selected', 'bad'); this.changed(c); }, 700);
          }
          this.checkDone();
        }
      });
      return b;
    });
    const el = h('div', { class: `radio ${inline ? 'inline' : ''} ${rc.contentType === 'image' ? 'images' : ''} ${compact ? 'compact' : ''}` }, ...options);
    const sol = cfg.solution;
    const c = this.addControl({
      id, group, el,
      empty: () => sol !== NO_SOLUTION && value === '',
      correct: () => (sol === NO_SOLUTION ? value === '' : value === sol),
      response: () => value,
      solution: () => (sol === NO_SOLUTION ? '' : sol ?? ''),
      lock: (v) => { options.forEach((o) => { o.disabled = v; }); },
      reset: () => { value = ''; options.forEach((o) => o.classList.remove('selected', 'right')); },
      solve: () => options.forEach((o) => o.classList.toggle('right', o.dataset.value === sol)),
    });
    if (compact) return el;
    const reveal = img(rc.imageLeft, { class: 'radio-image', hidden: inline && rc.contentType === 'image' });
    if (reveal?.hidden) c.reveal = reveal;
    const title = text.htmlItemTitle || text.htmlContent;
    return h('div', { class: 'radio-group' },
      title && h('div', { class: 'item-title', html: title, 'data-tr': `widget|${id}|title` }),
      img(rc.imageTop, { class: 'radio-image' }),
      h('div', { class: rc.imageLeft ? 'radio-row' : '' }, reveal, el),
      rc.footerConfig?.defaultHtmlContent && h('div', { class: 'radio-footer', html: rc.footerConfig.defaultHtmlContent }),
      rc.btnsConfigMap && h('div', { class: 'widget-btns' }, this.buttonsBlock(rc.btnsConfigMap, group, [id])));
  }

  radioTable(cfg) {
    const headers = cfg.radioGroupTableConfig?.headerConfig?.headerRowList || [];
    const rows = Object.values(cfg.innerWidgetConfigMap || {}).filter((r) => r.innerWidgetComponent === 'radio_group');
    const headCells = (headers[0]?.headerCellList || []).slice(1);
    return h('div', { class: 'rtable' },
      headCells.length ? h('div', { class: 'rt-head' }, h('span', { class: 'rt-text' }),
        h('div', { class: 'rt-cols' }, ...headCells.map((c) => h('span', { html: c.htmlContent || '' })))) : null,
      ...rows.map((r) => h('div', { class: 'rt-row' },
        h('div', { class: 'rt-text', html: r.radioGroupConfig?.specificTableConfig?.leftColumnText || '' }),
        h('div', { class: 'rt-cols' }, this.radioGroup(r, r.id, {}, true, cfg.id, true)))));
  }

  // ---------- drag & drop (tap to pick, tap to place) ----------

  drag(cfg, id) {
    const content = cfg.content || {};
    const type = cfg.contentType || 'text';
    const isImage = /image/i.test(type) && !/ToText/.test(type);
    const body = isImage
      ? img(content.image || content)
      : h('span', { class: 'chip-text', html: content.htmlContent ?? content.text ?? '' });
    const extra = (cfg.classNames || '').split(/\s+/).filter((c) => c && !c.startsWith('rot-')).join(' ');
    const chip = h('button', { class: `chip ${isImage ? 'chip-img' : ''} ${extra}`, type: 'button', 'data-drag': id,
      style: isImage && cfg.width ? `--w:${cfg.width}` : '' }, body);
    chip.related = content.relatedData;
    const home = h('span', { class: 'chip-home' }, chip);
    chip.home = home;
    chip.addEventListener('click', (e) => {
      e.stopPropagation();
      this.tapChip(chip);
    });
    if (cfg.btnConfig?.audio) this.chipAudio(chip, cfg.btnConfig.audio);
    return home;
  }

  chipById(id) {
    return this.root.querySelector(`[data-drag="${CSS.escape(id)}"]`);
  }

  pick(chip) {
    this.selected?.classList.remove('picked');
    this.selected = chip;
    chip?.classList.add('picked');
    this.root.classList.toggle('picking', !!chip);
  }

  target(slot) {
    this.targetSlot?.classList.remove('targeted');
    this.targetSlot = slot;
    slot?.classList.add('targeted');
  }

  tapChip(chip) {
    const slot = chip.closest('.slot');
    if (slot && this.selected && this.selected !== chip) return this.place(this.selected, slot);
    if (slot?.control?.locked || chip.classList.contains('fixed')) return;
    if (this.targetSlot && slot !== this.targetSlot) {
      const target = this.targetSlot;
      this.target(null);
      target.scrollIntoView({ block: 'center', behavior: 'smooth' });
      return this.place(chip, target);
    }
    if (this.selected === chip) return this.pick(null);
    if (slot && this.selected) return this.place(this.selected, slot);
    if (slot) {
      this.goHome(chip);
      this.changed(slot.control);
      this.updateRelated(slot.control);
      return;
    }
    this.pick(chip);
  }

  goHome(chip) {
    if (!chip) return;
    chip.home.querySelector(':scope > .ghost')?.remove();
    chip.home.append(chip);
    chip.home.classList.remove('vacant');
    chip.home.style.removeProperty('width');
    chip.home.style.removeProperty('height');
    chip.classList.remove('ok', 'bad');
  }

  // A chip leaving its place leaves a greyed copy behind at the same size, so nothing around it moves.
  leaveHome(chip) {
    if (chip.parentElement !== chip.home) return;
    const box = chip.getBoundingClientRect();
    chip.home.style.width = `${Math.ceil(box.width)}px`;
    chip.home.style.height = `${Math.ceil(box.height)}px`;
    chip.home.classList.add('vacant');
    const ghost = chip.cloneNode(true);
    ghost.classList.remove('picked', 'ok', 'bad');
    ghost.classList.add('ghost');
    ghost.removeAttribute('data-drag');
    ghost.inert = true;
    ghost.setAttribute('aria-hidden', 'true');
    chip.home.append(ghost);
  }

  place(chip, slot) {
    this.pick(null);
    this.target(null);
    const c = slot.control;
    if (c.locked) return;
    const from = chip.closest('.slot');
    const items = slot.querySelector('.slot-items');
    if (from === slot) return;
    if (items.children.length >= c.capacity) {
      const out = [...items.children].reverse().find((x) => !x.classList.contains('fixed'));
      if (!out) return;
      this.goHome(out);
    }
    this.leaveHome(chip);
    items.append(chip);
    if (from?.control) { this.changed(from.control); this.updateRelated(from.control); }
    this.changed(c);
    if (c.auto) {
      const ok = c.solutionList.includes(chip.dataset.drag);
      if (ok) {
        chip.classList.add('ok', 'fixed');
        if (c.listen) playAudio(c.listen);
        if (!c.isGroup || items.children.length >= c.solutionList.length) {
          this.mark(c, 'ok');
          c.locked = true;
          this.emit(`${c.id}_verified_correct`);
        }
      } else {
        chip.classList.add('bad');
        this.emit(`${c.id}_verified_incorrect`);
        setTimeout(() => { this.goHome(chip); this.changed(c); this.updateRelated(c); }, 700);
      }
      this.checkDone();
    }
    this.updateRelated(c);
  }

  drop(cfg, id, group) {
    const kind = cfg.innerWidgetComponent || 'drop';
    const isGroup = kind.startsWith('drop_group');
    const sol = cfg.solutionList || [];
    const items = h('span', { class: 'slot-items' });
    const slot = h('span', {
      class: `slot ${isGroup ? 'group' : ''} ${parseFloat(cfg.width) >= 12 ? 'wide' : ''} ${cfg.hasToCapitalizeContent ? 'cap' : ''}`,
      style: `${cfg.width ? `--w:${cfg.width};` : ''}${cfg.defaultColor ? `--slot:${cfg.defaultColor};` : ''}`,
    }, cfg.image ? img(cfg.image, { class: 'slot-image' }) : null, cfg.bgImage ? img(cfg.bgImage, { class: 'slot-image' }) : null, items);
    slot.addEventListener('click', () => {
      if (this.selected) return this.place(this.selected, slot);
      if (slot.control.locked) return;
      this.target(this.targetSlot === slot ? null : slot);
      if (this.targetSlot) nudge(this.root.querySelectorAll('.chip-home > .chip:not(.ghost)'));
    });
    const chips = () => [...items.children];
    const c = this.addControl({
      id, group, el: slot,
      auto: kind.endsWith('_auto') && sol.length > 0,
      optional: !sol.length,
      isGroup,
      capacity: isGroup ? Math.max(sol.length, (cfg.columns || 1) * (cfg.itemsPerColumn || 1)) : 1,
      solutionList: sol,
      relatedZoneId: cfg.relatedZoneId,
      chips,
      listen: cfg.btnsConfigMap?.listen?.audio,
      empty: () => chips().length === 0,
      correct: () => {
        const ids = chips().map((x) => x.dataset.drag);
        return isGroup ? ids.length === sol.length && ids.every((x) => sol.includes(x)) : ids.length === 1 && sol.includes(ids[0]);
      },
      response: () => chips().map((x) => x.dataset.drag).sort().join(':'),
      solution: () => (isGroup ? [...sol].sort().join(':') : sol[0] ?? ''),
      lock: () => {},
      reset: () => { chips().filter((x) => !x.classList.contains('fixed')).forEach((x) => this.goHome(x)); },
      solve: () => {
        chips().forEach((x) => this.goHome(x));
        for (const s of isGroup ? sol : sol.slice(0, 1)) {
          const chip = this.chipById(s);
          if (chip) { this.leaveHome(chip); items.append(chip); }
        }
        this.updateRelated(c);
      },
    });
    slot.control = c;
    return slot;
  }

  layerMap(cfg, id) {
    const base = cfg.baseLayer || {};
    const W = base.width || 650;
    const stage = h('div', { class: 'layer-stage' }, h('img', { class: 'layer-base', src: asset(base.svgPath), alt: '' }));
    const tip = h('div', { class: 'layer-tip', hidden: true });
    const chips = h('div', { class: 'layer-chips' });
    let current = null;
    const select = (layer, el, chip) => {
      current?.el.classList.remove('on');
      current?.chip.classList.remove('selected');
      current = { el, chip };
      el.classList.add('on');
      chip.classList.add('selected');
      tip.hidden = false;
      tip.innerHTML = layer.tooltipConfig?.htmlContent || layer.id;
      this.emit(`${id}_${layer.id}_click`);
    };
    for (const layer of cfg.layerList || []) {
      const el = h('img', { class: 'layer', src: asset(layer.svgPath), alt: '',
        style: `left:calc(var(--s) * ${layer.left}px);top:calc(var(--s) * ${layer.top}px);width:calc(var(--s) * ${layer.width}px)` });
      const name = (layer.tooltipConfig?.htmlContent || layer.id).replace(/<[^>]+>/g, '').split(' (')[0];
      const chip = h('button', { class: 'chip', type: 'button' }, name);
      el.addEventListener('click', () => select(layer, el, chip));
      chip.addEventListener('click', () => select(layer, el, chip));
      stage.append(el);
      chips.append(chip);
    }
    new ResizeObserver(() => stage.style.setProperty('--s', stage.clientWidth / W)).observe(stage);
    return h('div', { class: 'layer-map' }, stage, tip, chips);
  }

  relatedZone(cfg, id) {
    // The picture of the last answer placed is drawn over the background, as in Parla.cat.
    const stage = h('div', { class: 'related-stage' });
    const bg = imgSrc(cfg.bgImage);
    if (bg) {
      stage.style.backgroundImage = `url("${asset(bg)}")`;
      stage.classList.add('has-bg');
    }
    const text = h('div', { class: 'related-text', style: cfg.htmlBlockConfig?.style || '' });
    const box = h('div', { class: 'related' }, stage, text);
    this.related.set(id, { stage, text });
    return box;
  }

  updateRelated(c) {
    const zone = c.relatedZoneId && this.related.get(c.relatedZoneId);
    if (!zone) return;
    const last = c.chips().filter((chip) => !chip.classList.contains('bad')).at(-1)?.related;
    const pic = img(last?.image, { class: 'related-pic', loading: 'eager' });
    zone.stage.replaceChildren(...(pic ? [pic] : []));
    zone.stage.classList.toggle('filled', !!pic);
    // Text that would push the layout around (no picture, not laid over one) shows in a popup instead.
    const inline = zone.stage.classList.contains('has-bg') || this.overlaid(zone.text);
    zone.text.innerHTML = inline ? last?.htmlContent || '' : '';
    if (!inline && last && last !== zone.last && last.htmlContent) showTapPopup(c.el, htmlFragment(last.htmlContent));
    zone.last = last;
  }

  overlaid(el) {
    for (let e = el.parentElement; e && !e.classList.contains('widget'); e = e.parentElement) {
      if (getComputedStyle(e).position === 'absolute') return true;
    }
    return false;
  }

  // ---------- matching (arrows) ----------

  arrowsTable(cfg, auto) {
    const rows = Object.values(cfg.innerWidgetConfigMap || {}).filter((r) => r.innerWidgetComponent === 'arrow_target');
    const pairs = new Map();
    const origins = new Map();
    const targets = new Map();
    const cell = (part, role) => h('button', { class: `pair ${role} ${!(part.htmlContent || '').trim() && !part.image ? 'pair-dot' : ''}`, type: 'button', 'data-id': part.id },
      part.image ? img(part.image) : null, h('span', { html: part.htmlContent || '' }));
    const left = h('div', { class: 'pairs-col' });
    const right = h('div', { class: 'pairs-col' });
    const paint = () => {
      for (const b of [...origins.values(), ...[...targets.values()].map((t) => t.btn)]) {
        b.style.removeProperty('--pair');
        b.classList.remove('paired');
      }
      for (const o of origins.values()) {
        const blank = o.querySelector('input');
        if (blank) blank.value = '';
      }
      for (const [targetId, originId] of pairs) {
        const blank = origins.get(originId)?.querySelector('input');
        if (blank) blank.value = targets.get(targetId).btn.textContent.trim();
      }
      let i = 0;
      for (const [targetId, originId] of pairs) {
        const color = PAIR_COLORS[i % PAIR_COLORS.length];
        i++;
        for (const b of [origins.get(originId), targets.get(targetId).btn]) {
          b.style.setProperty('--pair', color);
          b.classList.add('paired');
        }
      }
      drawArrows();
    };
    // Each pair is an arrow from the left item to the right one, drawn over the lane between the columns.
    const arrows = svgEl('svg', { class: 'pairs-arrows', 'aria-hidden': 'true' });
    let grid = null;
    const drawArrows = () => {
      const box = grid?.getBoundingClientRect();
      if (!box?.width) return;
      arrows.replaceChildren();
      for (const [targetId, originId] of pairs) {
        const from = origins.get(originId)?.getBoundingClientRect();
        const to = targets.get(targetId)?.btn.getBoundingClientRect();
        if (!from?.width || !to?.width) continue;
        const color = origins.get(originId).style.getPropertyValue('--pair');
        const x1 = from.right - box.left, y1 = from.top + from.height / 2 - box.top;
        const x2 = to.left - box.left, y2 = to.top + to.height / 2 - box.top;
        const angle = Math.atan2(y2 - y1, x2 - x1), head = 9;
        const wing = (d) => `${x2 - head * Math.cos(angle + d)},${y2 - head * Math.sin(angle + d)}`;
        arrows.append(
          svgEl('circle', { cx: x1, cy: y1, r: 4, fill: color }),
          svgEl('line', { x1, y1, x2: x2 - 4 * Math.cos(angle), y2: y2 - 4 * Math.sin(angle), stroke: color, 'stroke-width': 2.5, 'stroke-linecap': 'round' }),
          svgEl('polygon', { points: `${x2},${y2} ${wing(0.45)} ${wing(-0.45)}`, fill: color }));
      }
    };
    const prevRows = this.lastArrowRows || [];
    this.lastArrowRows = rows;
    rows.forEach((row, idx) => {
      const rc = row.rowContent || {};
      const borrowed = !(rc.origin?.htmlContent || '').trim() && !rc.origin?.image && !rc.originText
        ? prevRows[idx]?.rowContent?.target?.htmlContent : null;
      const o = cell(borrowed ? { ...rc.origin, htmlContent: borrowed } : rc.origin || {}, 'origin');
      origins.set(rc.origin?.id, o);
      const used = rows.some((r) => (r.solutionList || []).some((x) => x.split(':')[0] === rc.origin?.id));
      const filler = !borrowed && !(rc.origin?.htmlContent || '').trim() && !rc.origin?.image && !rc.originText
        && !Object.keys(rc.origin?.btnsConfigMap || {}).length && !used;
      left.append(h('div', { class: 'pair-cell', hidden: filler }, rc.originImage && img(rc.originImage), rc.originText && h('span', { class: 'pair-text', html: rc.originText.htmlContent || '' }),
        rc.origin?.btnsConfigMap && Object.keys(rc.origin.btnsConfigMap).length ? this.buttonsBlock(rc.origin.btnsConfigMap, cfg.id) : null, o,
        rc.originBtns?.btnsConfigMap && this.buttonsBlock(rc.originBtns.btnsConfigMap, cfg.id)));
      const t = cell(rc.target || {}, 'target');
      const sol = (row.solutionList || []).map((s) => s.split(':')[0]);
      const c = this.addControl({
        id: row.id, group: cfg.id, el: t,
        empty: () => !sol.includes(NO_SOLUTION) && !pairs.has(row.id),
        correct: () => (sol.includes(NO_SOLUTION) ? !pairs.has(row.id) : sol.includes(pairs.get(row.id))),
        response: () => (pairs.has(row.id) ? `${pairs.get(row.id)}:${row.id}` : ''),
        solution: () => (sol.includes(NO_SOLUTION) ? '' : (row.solutionList || [])[0] || ''),
        lock: () => {},
        reset: () => { pairs.delete(row.id); paint(); },
        solve: () => {
          if (sol.includes(NO_SOLUTION)) { pairs.delete(row.id); paint(); return; }
          for (const [k, v] of pairs) if (v === sol[0]) pairs.delete(k);
          pairs.set(row.id, sol[0]);
          paint();
        },
      });
      targets.set(row.id, { btn: t, control: c });
      right.append(h('div', { class: 'pair-cell' }, t,
        rc.target?.btnsConfigMap && Object.keys(rc.target.btnsConfigMap).length ? this.buttonsBlock(rc.target.btnsConfigMap, cfg.id) : null, rc.targetText && h('span', { class: 'pair-text', html: rc.targetText.htmlContent || '' }),
        rc.targetImage && img(rc.targetImage), rc.targetBtns?.btnsConfigMap && this.buttonsBlock(rc.targetBtns.btnsConfigMap, cfg.id)));
      t.addEventListener('click', () => {
        if (c.locked) return;
        if (!this.pairing) {
          if (pairs.has(row.id)) { pairs.delete(row.id); paint(); this.changed(c); }
          else nudge([...origins.values()]);
          return;
        }
        const originId = this.pairing.dataset.id;
        this.pairing.classList.remove('picked');
        this.pairing = null;
        for (const [k, v] of pairs) if (v === originId && !targets.get(k).control.locked) pairs.delete(k);
        pairs.set(row.id, originId);
        paint();
        this.changed(c);
        if (auto) {
          if (c.correct()) { this.mark(c, 'ok'); c.locked = true; this.emit(`${row.id}_verified_correct`); }
          else { t.classList.add('bad'); setTimeout(() => { t.classList.remove('bad'); pairs.delete(row.id); paint(); }, 700); }
          this.checkDone();
        }
      });
    });
    for (const o of origins.values()) {
      o.addEventListener('click', () => {
        if ([...pairs.entries()].some(([k, v]) => v === o.dataset.id && targets.get(k).control.locked)) return;
        this.pairing?.classList.remove('picked');
        this.pairing = this.pairing === o ? null : o;
        this.pairing?.classList.add('picked');
      });
    }
    const tc = cfg.arrowsTableConfig || {};
    // A box's sound buttons (not a dot's) go inside it at the bottom, leaving the text the width.
    for (const cellEl of [...left.children, ...right.children]) {
      const box = cellEl.querySelector(':scope > .pair:not(.pair-dot)');
      const btns = cellEl.querySelectorAll(':scope > .btns');
      if (!box || !btns.length) continue;
      cellEl.classList.add('stacked');
      const wrap = h('div', { class: 'pair-box' });
      box.replaceWith(wrap);
      wrap.append(box, h('div', { class: 'pair-box-btns' }, ...btns));
    }
    const side = (col) => col.querySelector(':scope > .pair-cell:not(.stacked) > .btns');
    const audioRight = side(right) ? `audio-right ${side(left) ? 'audio-both' : ''}` : '';
    // A tall picture whose scenes line up with dot-only rows becomes a column beside those rows.
    const strip = tc.imageLeft && !tc.imageRight && [...origins.values()].every((o) => o.classList.contains('pair-dot'));
    const lane = h('div', { class: 'pairs-lane' });
    grid = strip
      ? h('div', { class: `pairs-grid with-strip ${audioRight}` }, h('div', { class: 'pairs-strip' }, img(tc.imageLeft)), left, lane, right, arrows)
      : h('div', { class: `pairs-grid ${audioRight}` }, left, lane, right, arrows);
    // Redraw when the layout moves: first display, page changes, rotation, images loading.
    let queued = false;
    const redraw = () => { if (!queued) { queued = true; requestAnimationFrame(() => { queued = false; drawArrows(); }); } };
    const observer = new ResizeObserver(redraw);
    for (const el of [grid, left, right]) observer.observe(el);
    const pics = !strip && (tc.imageLeft || tc.imageRight) ? h('div', { class: 'pairs-pics' }, img(tc.imageLeft) || h('span'), img(tc.imageRight) || h('span')) : null;
    return h('div', { class: 'pairs' }, pics, h('div', { class: 'pairs-scroll' }, grid));
  }

  // ---------- buttons, audio, zones, links ----------

  audioBtn(src, label) {
    const b = h('button', { class: `btn small audio ${label ? '' : 'round'}`, type: 'button', 'data-audio': src, 'aria-label': 'Escolta' }, icon('speaker'), label || null);
    b.addEventListener('click', () => playAudio(src, b));
    return b;
  }

  textButton(label, onclick) {
    return h('button', { class: 'btn small round', type: 'button', 'aria-label': 'Transcripció', onclick }, icon('text'));
  }

  showTranscription(trId) {
    const from = (x) => x?.mediaTranscriptionMap?.[trId] || x?.textDialogMap?.[trId] || x?.chatDialogMap?.[trId];
    const t = (this.lang && from(this.english)) || from(this.texts);
    openSheet(this.linked(t?.htmlTranscription || t?.htmlContent || (typeof t === 'string' ? t : '<p>—</p>')));
  }

  buttonsBlock(map, group, related, blockId) {
    const box = h('span', { class: 'btns' });
    for (const [name, conf] of Object.entries(map)) {
      if (name === 'uploadRecord') continue;
      if (name === 'exampleDialog') {
        box.classList.add('has-example');
        box.append(this.example(conf));
        continue;
      }
      const isVerify = name === 'verify' || name === 'verifySome';
      const label = null;
      const b = h('button', {
        class: `btn small b-${name} ${label ? '' : 'round'}`, type: 'button',
        'data-audio': name === 'listen' || name === 'listenBefore' ? conf.audio : null,
        'aria-label': name,
      }, icon(ICONS[name] || 'info'), label);
      const entry = { b, conf, group, related, name };
      b.addEventListener('click', () => {
        if (b.classList.contains('locked')) return this.nudgeLocked(entry);
        if (blockId && blockId !== group) this.emit(`${blockId}_${name}`);
        this.press(name, conf, group, related, b);
      });
      this.buttons.push(entry);
      box.append(b);
    }
    return box;
  }

  // The worked example, shown in place instead of behind a button. Answer fields in it are only
  // illustrations: they show their answer, locked, and don't count towards the score.
  // Parla.cat's player opens the example named by exampleDialogId from the texts file; an htmlContent
  // left on the button is an unused (often stale) copy, kept only as a fallback.
  exampleHtml(conf) {
    const fromTexts = this.texts.exampleDialogMap?.[conf.exampleDialogId]?.htmlContent;
    return { html: fromTexts || conf.htmlContent || '', fromTexts: !!fromTexts };
  }

  example(conf) {
    const { html, fromTexts } = this.exampleHtml(conf);
    const frag = this.linked(html);
    // Read-only answer boxes in the example are just text.
    for (const input of frag.querySelectorAll('input[disabled]')) input.replaceWith(h('span', { class: 'ex-answer' }, input.value));
    // Some examples are a copy of Parla.cat's rendered page: its toolbar buttons are dead, its choices only shown.
    for (const b of frag.querySelectorAll('button')) b.remove();
    for (const input of frag.querySelectorAll('input[type="radio"], input[type="checkbox"]')) input.disabled = true;
    normalizeLayout(frag);
    const built = this.built;
    this.built = new Map();
    this.exampleControls = [];
    this.upgrade(frag, { id: `example|${conf.exampleDialogId || ''}` });
    classifyLayout(frag);
    for (const c of this.exampleControls) { c.solve(); c.lock(true); }
    this.exampleControls = null;
    this.built = built;
    const textOnly = fromTexts && !/<custom-/i.test(html);
    return h('div', { class: 'example' }, icon('bulb'),
      h('div', { class: 'example-body html', 'data-tr': textOnly && conf.exampleDialogId ? `example|${conf.exampleDialogId}` : null }, frag));
  }

  nudgeLocked(entry) {
    const list = this.groupControls(entry.group, entry.related);
    const todo = list.filter((c) => !c.locked);
    const verify = this.buttons.filter((x) => x.group === entry.group && (x.name === 'verify' || x.name === 'verifySome')).map((x) => x.b);
    nudge(entry.b, todo.filter((c) => c.empty()).map((c) => c.el).length ? todo.filter((c) => c.empty()).map((c) => c.el) : verify.length ? verify : todo.map((c) => c.el));
  }

  press(name, conf, group, related, b) {
    this.emit(`${group}_${name}`);
    switch (name) {
      case 'listen':
      case 'listenBefore':
        if (conf.audio) playAudio(conf.audio, b);
        break;
      case 'verify':
      case 'verifySome':
        this.verifyQuestion(group, related);
        break;
      case 'transcription':
        this.showTranscription(conf.transcriptionId);
        break;
      case 'exampleDialog':
        openSheet(this.linked(this.exampleHtml(conf).html));
        break;
      case 'record':
        stopAudio();
        (this.recorder ||= new Recorder()).open(conf);
        break;
    }
  }

  groupControls(group, related) {
    if (related?.length) {
      const set = new Set(related);
      const list = this.controls.filter((c) => set.has(c.id));
      if (list.length) return list;
    }
    return this.groups.get(group)?.controls || [];
  }

  zone(cfg, id) {
    const zoneId = cfg.id || id;
    const box = h('div', { class: 'zone' });
    const contents = cfg.htmlContentMap || {};
    const seqs = cfg.sequentialContentConfigMap || {};
    const audios = cfg.audioMap || {};
    let run = 0;
    const show = (html) => {
      const f = htmlFragment(html);
      // Inside a picture, the zone's content is placed on it: keep its positions.
      const onPicture = !!box.closest('[style*="background-image"]');
      if (!onPicture) normalizeLayout(f);
      this.upgrade(f, { id: zoneId, innerWidgetConfigMap: cfg.innerWidgetConfigMap });
      classifyLayout(f);
      box.classList.toggle('on-picture', onPicture);
      box.replaceChildren(f);
      this.updateEmpty(box);
      if (box.isConnected) {
        makeSentencesTappable(box);
        // A spoken instruction that comes with the new content plays by itself, as on Parla.cat.
        const say = box.querySelector('[data-autoplay]');
        if (say) playAudio(say.dataset.audio, say);
      }
    };
    const initial = cfg.defaultValue ?? contents.default ?? (cfg.image ? `<img src="${imgSrc(cfg.image)}" alt="${cfg.image.alt || ''}">` : '');
    // Text arriving in a zone that starts empty, with nothing to answer in it, shows in a popup by what was tapped.
    // (An empty placeholder box counts as empty.)
    const blank = !initial || (!/<(img|custom-)/i.test(initial) && !htmlFragment(initial).textContent.trim());
    const popup = blank && !Object.keys(seqs).length && Object.keys(contents).some((k) => k !== 'default')
      && !Object.values(contents).some((v) => INTERACTIVE.test(v || ''));
    if (initial && !popup) show(initial);
    // A panel that only fills in when something else is tapped keeps its room from the start, so the
    // layout doesn't jump when its content arrives.
    else if (!popup && (Object.keys(contents).length || Object.keys(seqs).length)) box.classList.add('zone-pending');
    if (cfg.style) box.style.cssText = cfg.style;
    if (audios[zoneId] || contents[zoneId] || seqs[zoneId] || this.zoneTriggers?.has(zoneId)) {
      box.classList.add('tappable');
      box.addEventListener('click', () => this.emit(zoneId));
    }
    const wait = (sec) => new Promise((r) => setTimeout(r, (sec || 0) * 1000));
    const sequence = async (conf) => {
      const mine = ++run;
      const audio = (async () => {
        await wait(conf.initialAudioDelaySeconds);
        for (const a of conf.sequentialAudioList || []) {
          if (mine !== run) return;
          playAudio(a.audio);
          await wait(a.delaySeconds);
        }
      })();
      await wait(conf.initialHtmlDelaySeconds);
      for (const item of conf.sequentialHtmlList || []) {
        if (mine !== run) return;
        show(item.htmlContent || '');
        await wait(item.delaySeconds || 1);
      }
      await audio;
    };
    const reveal = () => {
      // A copy of the zone on a page that isn't shown doesn't count.
      if (!box.getClientRects().length) return;
      const r = box.getBoundingClientRect();
      const top = document.getElementById('top').getBoundingClientRect().bottom;
      const offscreen = r.top > window.innerHeight - 30 || r.bottom < top + 20;
      if (this.chronoActive || !offscreen || !box.textContent.trim() || document.getElementById('sheet').open) return;
      const f = htmlFragment(contents.__last);
      this.upgrade(f, { id: zoneId, innerWidgetConfigMap: cfg.innerWidgetConfigMap });
      classifyLayout(f);
      openSheet(h('div', { class: 'zone-sheet' }, f));
    };
    this.zones.push({
      handle: (key) => {
        if (contents[key] != null) {
          run++;
          contents.__last = contents[key];
          const inline = () => { show(contents[key]); reveal(); };
          // A copy of the zone on a page that isn't shown doesn't count.
          if (popup && htmlFragment(contents[key]).textContent.trim() && !box.closest('[hidden], [style*="background-image"]')) {
            this.popups?.push({ inline, build: () => {
              const f = htmlFragment(contents[key]);
              normalizeLayout(f);
              this.upgrade(f, { id: zoneId, innerWidgetConfigMap: cfg.innerWidgetConfigMap });
              classifyLayout(f);
              return f;
            } });
            if (!this.popups) inline();
          } else inline();
        }
        if (seqs[key]) sequence(seqs[key]);
        if (audios[key]) playAudio(audios[key]);
      },
    });
    return box;
  }

  emit(key) {
    const outer = this.popups;
    this.popups = [];
    for (const z of this.zones) z.handle(key);
    const popups = this.popups;
    this.popups = outer;
    // Only what one tap brings into one zone goes in a popup; anything else (several zones filled at
    // once, or by a timer) is shown in place.
    const anchor = performance.now() - lastTap.at < 1000 && lastTap.el?.isConnected && !lastTap.el.closest('[hidden]') ? lastTap.el : null;
    const sheet = document.getElementById('sheet');
    if (popups.length === 1 && !outer && sheet.open) {
      // The same tap opened a sheet (a picture, say): the text goes under it there.
      const body = sheet.querySelector('.sheet-body');
      body.append(h('div', { class: 'zone-sheet' }, popups[0].build()));
      makeSentencesTappable(body);
    } else if (popups.length === 1 && anchor && !outer) {
      const pop = showTapPopup(anchor, popups[0].build());
      const say = pop.querySelector('[data-autoplay]');
      if (say) playAudio(say.dataset.audio, say);
    } else popups.forEach((p) => p.inline());
    this.refresh();
    // Sequences of actions started by this one (e.g. show a "wrong" sign, then reset after a few seconds).
    for (const map of this.actionSequences || []) {
      const steps = map[key]?.sequentialActionList;
      if (!steps) continue;
      (async () => {
        for (const step of steps) {
          this.emit(step.actionId);
          await new Promise((r) => setTimeout(r, (step.delaySeconds || 0) * 1000));
        }
      })();
    }
  }

  clickable(cfg, id) {
    const el = h('button', { class: `clickable ${cfg.classNames || ''}`, type: 'button', html: cfg.htmlContent || '' });
    // Parla.cat draws its "next" buttons from a style class; with no content of their own they get the icon.
    if (/\bnext-btn\b/.test(cfg.classNames || '') && !(cfg.htmlContent || '').trim()) {
      el.className = 'btn round big';
      el.setAttribute('aria-label', 'Següent');
      el.replaceChildren(icon('next'));
    }
    if (cfg.style) el.style.cssText = cfg.style;
    el.addEventListener('click', () => {
      if (cfg.hasToShade) el.classList.toggle('shaded');
      if (cfg.dialogConfig?.htmlContent) openSheet(this.linked(cfg.dialogConfig.htmlContent));
      this.emit(id);
    });
    return el;
  }

  // Sheet content from the exercise files, with its linked words made tappable like on the page.
  linked(html) {
    const frag = htmlFragment(html);
    for (const el of frag.querySelectorAll('custom-link')) el.replaceWith(this.link(el.id, el));
    return frag;
  }

  link(id, el) {
    const conf = this.texts.linkConfigMap?.[id];
    const a = h('button', { class: 'word', type: 'button', html: el.getAttribute('text') || conf?.title || el.innerHTML || id });
    a.addEventListener('click', (e) => {
      if (!conf) return;
      // A word inside a matching box shows its definition without picking the box.
      if (a.closest('.pair')) e.stopPropagation();
      const card = h('div', { class: 'word-card' },
        img(conf.image),
        h('h3', { html: conf.title || '' }),
        conf.audio && this.audioBtn(conf.audio),
        conf.description && h('p', { html: conf.description }));
      // Inside a sheet (a transcript), the card pops up by the word so the sheet stays.
      if (a.closest('#sheet')) showTapPopup(a, card);
      else openSheet(card);
    });
    return a;
  }

  // ---------- state & checking ----------

  groupState(group, related) {
    const list = this.groupControls(group, related);
    if (!list.length) return { isSelected: true, isVerified: true, isDone: true, isCorrect: true };
    const g = this.groups.get(group);
    return {
      isSelected: list.every((c) => !c.empty()),
      isVerified: !!g?.verified || list.every((c) => c.locked) || this.done,
      isDone: list.every((c) => c.locked) || this.done,
      isCorrect: list.every((c) => c.locked && c.marked === 'ok'),
      isCorrectOrIsSolutionVisible: list.every((c) => c.locked && c.marked === 'ok') || this.root.classList.contains('solved'),
      isVerifiedOKOrIsDone: list.every((c) => c.locked && c.marked === 'ok') || this.done,
    };
  }

  refresh() {
    if (this.refreshing) return;
    this.refreshing = requestAnimationFrame(() => {
      this.refreshing = null;
      for (const entry of this.buttons) {
        const { b, conf, group, related, name } = entry;
        const cond = conf.enabledIf || (name === 'verify' || name === 'verifySome' ? 'isSelected' : 'enabled');
        entry.cond = cond;
        const state = this.groupState(group, related);
        b.classList.toggle('locked', cond !== 'enabled' && !state[cond]);
        // In graded exercises, a question's check stays black until that question has been checked.
        if (name === 'verify' || name === 'verifySome') b.classList.toggle('unchecked', this.firstGrading() && !state.isVerified);
      }
    });
  }

  verify(list) {
    const stats = { valid: 0, invalid: 0, empty: 0 };
    for (const c of list) {
      if (c.locked) { stats.valid += c.marked === 'ok' ? 1 : 0; stats.invalid += c.marked === 'bad' ? 1 : 0; continue; }
      if (c.empty()) { stats.empty++; this.mark(c, 'empty'); continue; }
      if (c.correct()) {
        stats.valid++;
        this.mark(c, 'ok');
        c.locked = true;
        c.lock(true);
        this.emit(`${c.id}_verified_correct`);
      } else {
        stats.invalid++;
        this.mark(c, 'bad');
        this.emit(`${c.id}_verified_incorrect`);
      }
    }
    for (const c of list) {
      const g = this.groups.get(c.group);
      if (g) g.verified = true;
    }
    this.checkDone();
    this.refresh();
    return stats;
  }

  // A question's own check button, as in Parla.cat's player: each question has as many tries as the
  // exercise has attempts; a wrong answer uses one, and when they run out the question is done with
  // that answer. Once every other question has been checked, checking this one checks the whole
  // exercise instead (an exercise attempt, the result, and recording the result when final).
  verifyQuestion(group, related) {
    const list = this.groupControls(group, related);
    const othersChecked = this.controls.filter((c) => !list.includes(c))
      .every((c) => c.locked || this.groups.get(c.group)?.verified);
    if (othersChecked && list.some((c) => !c.empty())) { this.checkAll(true, true); return; }
    this.verify(list);
    for (const c of list) {
      if (c.locked || c.marked !== 'bad') continue;
      c.triesLeft = (c.triesLeft ?? this.maxAttempts) - 1;
      if (c.triesLeft <= 0) { c.locked = true; c.lock(true); }
    }
    this.checkDone();
    this.refresh();
  }

  checkDone() {
    if (!this.done && this.controls.length && this.controls.every((c) => c.locked)) this.finish();
  }

  finish() {
    if (this.done) return;
    this.done = true;
    this.emit('isDone');
    this.renderBottom();
    this.recordResult();
  }

  // Sends the outcome to Parla.cat (enrolled courses only). Scored exercises send the score and answers
  // once, unless already recorded (Parla.cat grades the first attempt); practice ones are marked completed.
  recordResult() {
    const t = this.record;
    if (!t || this.recording) return;
    let body;
    if (this.score.isScoring && this.score.interactionType) {
      if (t.recorded || this.result?.noSubmit) return;
      const r = this.result || (() => {
        const st = this.stats();
        const total = st.valid + st.invalid + st.empty;
        return { score: total ? Math.round((100 * st.valid) / total) : 100,
          studentResponses: this.controls.map((c) => c.response()).join(','), correctResponses: this.controls.map((c) => c.solution()).join(',') };
      })();
      const now = new Date();
      const secs = Math.round((Date.now() - this.startedAt) / 1000);
      const hms = (n) => `${Math.floor(n / 3600)}:${Math.floor((n % 3600) / 60)}:${n % 60}`;
      body = { a: t.a, scoid: t.scoid, score: r.score, interaction: [
        ['id', this.config.id], ['objectives__0__id', this.config.id], ['time', `${now.getHours()}:${now.getMinutes()}:${now.getSeconds()}`],
        ['type', this.score.interactionType], ['correct_responses__0__pattern', r.correctResponses], ['weighting', '1'],
        ['student_response', r.studentResponses], ['result', String(r.score)], ['latency', hms(secs)]] };
    } else {
      const key = `completed:${t.a}`;
      if (localStorage.getItem(key)) return;
      body = { a: t.a, scoid: t.scoid };
      this.recordedKey = key;
    }
    this.recording = 'pending';
    this.showRecordState();
    submit(body)
      .then(() => {
        this.recording = 'ok';
        if (this.recordedKey) localStorage.setItem(this.recordedKey, '1');
        window.dispatchEvent(new CustomEvent('pc-recorded', { detail: { a: t.a } }));
      })
      .catch(() => { this.recording = 'failed'; })
      .finally(() => this.showRecordState());
  }

  // The assistant's closing message, under the same condition as on Parla.cat: share of wrong-or-empty
  // (or right) answers at or above its threshold, or at most a number of right answers.
  finalNote({ valid, invalid, empty }) {
    const total = valid + invalid + empty || 1;
    const fa = this.config.finalAssistantConfig;
    const text = (key) => (this.lang && this.english?.[key]) || this.texts[key];
    if (fa && this.texts.finalAssistantText) {
      const pct = Math.round((100 * (fa.triggerAccessor === 'correct' ? valid : invalid + empty)) / total);
      return pct >= (fa.triggerPercentage || 0) ? text('finalAssistantText') : null;
    }
    const mo = this.config.minOkResponsesAssistantConfig;
    if (mo && this.texts.minOkResponsesAssistantText) return valid <= mo.minOkResponses ? text('minOkResponsesAssistantText') : null;
    return null;
  }

  showRecordState() {
    const el = document.querySelector('#sheet .record-state');
    if (!el) return;
    el.className = `record-state ${this.recording || ''}`;
    el.replaceChildren(this.recording === 'pending' ? h('span', { class: 'spinner' }) : this.recording === 'ok' ? icon('cloudOk') : this.recording === 'failed' ? icon('cloudOff') : '');
  }

  stats() {
    const s = { valid: 0, invalid: 0, empty: 0 };
    for (const c of this.controls) {
      if (c.empty()) s.empty++;
      else if (c.correct()) s.valid++;
      else s.invalid++;
    }
    return s;
  }

  // quiet: checked by a question's own button; the result then only shows in the bottom check button.
  checkAll(confirmed = false, quiet = false) {
    if (this.done && this.result) return this.showResult();
    const missing = this.controls.filter((c) => !c.locked && c.empty()).length;
    const last = this.score.isScoring && this.attempt + 1 >= this.maxAttempts;
    const c = this.common;
    const open = this.controls.filter((x) => !x.locked);
    if (!confirmed && open.length && open.every((x) => x.empty())) {
      // Nothing answered: Parla.cat's own warning and choices.
      openSheet(h('div', { class: 'result' },
        h('p', { class: 'res-question' }, c.emptyActivityWarn),
        h('div', { class: 'actions res-actions' },
          h('button', { class: 'btn danger', onclick: () => {
            closeSheet();
            this.result = { score: 0, stats: this.stats(), final: true, noSubmit: true };
            for (const x of this.controls) { x.locked = true; x.lock(true); }
            this.finish();
            this.showSolution();
            this.renderBottom();
          } }, c.solutionAccess),
          h('button', { class: 'btn', onclick: closeSheet }, c.startActivity))));
      return;
    }
    if (!confirmed && (missing || last)) {
      openSheet(h('div', { class: 'result' },
        h('div', { class: 'res-table' },
          missing ? h('div', { class: 'res-row empty' }, h('span', {}, c.totalEmptyAnswers || ''), h('b', {}, String(missing))) : null,
          last ? h('div', { class: 'res-row warn' }, h('span', {}, c.lastAttempt || ''), icon('warn')) : null),
        h('div', { class: 'actions res-actions' },
          h('button', { class: 'btn', onclick: closeSheet }, c.close),
          h('button', { class: `btn ${this.firstGrading() ? 'primary' : ''}`, onclick: () => { closeSheet(); this.checkAll(true); } }, c.check))));
      return;
    }
    this.attempt++;
    const before = this.stats();
    this.verify(this.controls);
    const firstBad = this.controls.find((c) => c.marked === 'bad' || c.marked === 'empty');
    const page = firstBad ? Number(firstBad.el.closest('.page')?.dataset.page) : null;
    const total = before.valid + before.invalid + before.empty;
    const rating = total ? before.valid / total : 1;
    const final = rating === 1 || this.attempt >= this.maxAttempts;
    this.result = {
      score: Math.round(100 * rating),
      stats: before,
      final,
      studentResponses: this.controls.map((c) => c.response()).join(','),
      correctResponses: this.controls.map((c) => c.solution()).join(','),
    };
    if (final) {
      for (const c of this.controls) { c.locked = true; c.lock(true); }
      this.finish();
    }
    this.renderBottom();
    if (quiet) return;
    this.showResult(page);
  }

  showSolution() {
    for (const c of this.controls) { if (c.marked !== 'ok') c.solve(); if (c.reveal) c.reveal.hidden = false; }
    this.root.classList.add('solved');
    this.emit('isSolutionVisible');
  }

  // Mirrors Parla.cat's result dialog and its texts.
  showResult(page) {
    const r = this.result;
    const c = this.common;
    const left = this.maxAttempts - this.attempt;
    const row = (label, n, cls) => h('div', { class: `res-row ${cls}` }, h('span', {}, label || ''), h('b', {}, String(n)));
    const parts = [
      // Whether the result reached Parla.cat: a cloud just right of the score.
      h('div', { class: 'score-line' },
        h('div', { class: `score ${r.score === 100 ? 'perfect' : ''}` }, `${r.score}%`),
        this.record && this.score.isScoring ? h('div', { class: 'record-state' }) : null),
      h('div', { class: 'res-table' },
        row(c.totalCorrectAnswers, r.stats.valid, 'ok'),
        row(c.totalIncorrectAnswers, r.stats.invalid, 'bad'),
        row(c.totalEmptyAnswers, r.stats.empty, 'empty')),
    ];
    if (!r.final) {
      parts.push(h('p', { class: 'res-question' }, left > 1 ? c.solutionOrTryAgain : c.solutionOrLastAttempt));
      parts.push(h('div', { class: 'actions res-actions' },
        h('button', { class: 'btn', onclick: () => {
          closeSheet();
          for (const x of this.controls) { x.locked = true; x.lock(true); }
          this.result.final = true;
          this.finish();
          this.showSolution();
          this.renderBottom();
        } }, c.solutionAccess),
        h('button', { class: `btn ${this.firstGrading() ? 'primary' : ''}`, onclick: () => {
          closeSheet();
          if (this.score.isScoring) {
            for (const x of this.controls) if (!x.locked && x.marked === 'bad') { x.reset(); this.mark(x, null); }
          }
          if (page != null && page !== this.pageIndex) this.showPage(page);
          this.refresh();
        } }, left === 1 ? c.lastAttempt : c.newAttempt)));
    } else {
      const note = this.finalNote(r.stats);
      if (note) parts.push(h('div', { class: 'final-note', html: note }));
      const actions = [];
      if (r.score < 100 && !this.root.classList.contains('solved')) {
        actions.push(h('button', { class: 'btn', onclick: () => { closeSheet(); this.showSolution(); } }, c.displaySolution || c.solution));
      }
      if (this.next) actions.push(h('a', { class: 'btn', href: this.next, onclick: closeSheet }, c.next));
      parts.push(h('div', { class: 'actions res-actions' }, ...actions));
    }
    openSheet(h('div', { class: 'result' }, ...parts));
    this.showRecordState();
  }

}
