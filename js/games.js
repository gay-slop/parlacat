import { h, asset, htmlFragment, playAudio, stopAudio, icon, nudge } from './ui.js';

const shuffle = (list) => {
  const a = [...list];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
};
const imgSrc = (o) => (typeof o === 'string' ? o : o?.src);
const picture = (o) => (imgSrc(o) ? h('img', { src: asset(imgSrc(o)), alt: o?.alt || '' }) : null);
const html = (s) => h('div', { class: 'html' }, htmlFragment(s || ''));
const fmt = (s) => `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;

export function timeGame(cfg) {
  const c = cfg.timeGameConfig || {};
  const WORDS = ['zero', 'u', 'dos', 'tres', 'quatre', 'cinc', 'sis', 'set', 'vuit', 'nou', 'deu'];
  const sums = (c.itemList || []).some((it) => it.sumResult != null);
  const items = (c.itemList || []).map((it) => (it.sumResult != null ? { ...it, text: WORDS[it.sumResult] ?? String(it.sumResult) } : it));
  const question = h('div', { class: 'tg-question', hidden: !sums });
  const state = { running: false, hits: 0, misses: 0, left: c.timerSeconds || 90, queue: [], current: null, timer: null };
  const clock = h('span', { class: 'tg-clock' }, fmt(state.left));
  const hits = h('b', {}, '0');
  const misses = h('b', {}, '0');
  const start = h('button', { class: 'btn primary round big', type: 'button', 'aria-label': 'Comença' }, icon('play'));
  const again = h('button', { class: 'btn round big', type: 'button', hidden: true, 'aria-label': 'Torna a escoltar' }, icon('speaker'));
  const tiles = items.map((it) => {
    const b = h('button', { class: 'tg-tile', type: 'button', disabled: true }, it.image ? picture(it.image) : it.text || it.htmlContent || '');
    b.addEventListener('click', () => tap(it, b));
    return b;
  });
  const status = h('div', { class: 'tg-status' });
  const next = () => {
    state.current = state.queue.shift();
    if (!state.current) return finish();
    if (sums) {
      const n = state.current.sumResult;
      const a = Math.floor(Math.random() * (n + 1));
      question.textContent = `${WORDS[a]} + ${WORDS[n - a]} = ?`;
    } else {
      playAudio(state.current.audio, again);
    }
  };
  const tap = (it, b) => {
    if (!state.running) return;
    if (it.id === state.current.id) {
      state.hits++;
      b.classList.add('ok');
      b.disabled = true;
      next();
    } else {
      state.misses++;
      b.classList.add('bad');
      setTimeout(() => b.classList.remove('bad'), 500);
    }
    hits.textContent = state.hits;
    misses.textContent = state.misses;
  };
  const finish = () => {
    clearInterval(state.timer);
    state.running = false;
    tiles.forEach((t) => { t.disabled = true; });
    again.hidden = true;
    start.hidden = false;
    start.replaceChildren(icon('retry'));
    status.replaceChildren(h('span', { class: 'stat ok' }, icon('check'), `${state.hits}/${items.length}`), h('span', { class: 'stat bad' }, icon('wrong'), String(state.misses)));
  };
  start.addEventListener('click', () => {
    Object.assign(state, { running: true, hits: 0, misses: 0, left: c.timerSeconds || 90, queue: shuffle(items) });
    hits.textContent = '0';
    misses.textContent = '0';
    clock.textContent = fmt(state.left);
    tiles.forEach((t) => { t.disabled = false; t.classList.remove('ok', 'bad'); });
    start.hidden = true;
    again.hidden = sums;
    status.replaceChildren();
    clearInterval(state.timer);
    state.timer = setInterval(() => {
      state.left--;
      clock.textContent = fmt(state.left);
      if (state.left <= 0) finish();
    }, 1000);
    next();
  });
  again.addEventListener('click', () => state.current && playAudio(state.current.audio, again));
  return h('div', { class: 'game time-game' },
    h('div', { class: 'tg-head' }, h('span', { class: 'stat' }, icon('timer'), clock), h('span', { class: 'stat ok' }, icon('check'), hits), h('span', { class: 'stat bad' }, icon('wrong'), misses)),
    c.title && h('div', { class: 'item-title' }, c.title),
    question,
    h('div', { class: `tg-grid ${sums ? 'words' : ''}` }, ...tiles),
    status,
    h('div', { class: 'actions' }, start, again));
}

export function memoryGame(cfg) {
  const items = cfg.memoryGameWidgetConfig?.itemList || [];
  const board = h('div', { class: 'mem-grid' });
  const status = h('div', { class: 'tg-status' });
  let open = [];
  let found = 0;
  let tries = 0;
  const deal = () => {
    open = [];
    found = 0;
    tries = 0;
    status.replaceChildren();
    const cards = shuffle(items.flatMap((it) => [{ it, face: 'image' }, { it, face: 'text' }]));
    board.replaceChildren(...cards.map(({ it, face }) => {
      const card = h('button', { class: 'mem-card', type: 'button' },
        h('span', { class: 'mem-back' }, '?'),
        h('span', { class: 'mem-front' }, face === 'image' && it.image ? picture(it.image) : h('span', { html: it.htmlContent || '' })));
      card.addEventListener('click', () => {
        if (card.classList.contains('open') || open.length === 2) return;
        card.classList.add('open');
        open.push({ card, it });
        if (open.length < 2) return;
        tries++;
        const [a, b] = open;
        if (a.it.id === b.it.id) {
          a.card.classList.add('matched');
          b.card.classList.add('matched');
          if (a.it.audio) playAudio(a.it.audio);
          open = [];
          found++;
          if (found === items.length) status.replaceChildren(h('span', { class: 'stat ok' }, icon('check'), String(tries)));
        } else {
          setTimeout(() => { a.card.classList.remove('open'); b.card.classList.remove('open'); open = []; }, 900);
        }
      });
      return card;
    }));
  };
  const study = () => {
    status.replaceChildren();
    board.replaceChildren(...items.map((it) => {
      const tile = h('button', { class: 'mem-study', type: 'button' }, picture(it.image), h('span', { html: it.htmlContent || '' }));
      tile.addEventListener('click', () => it.audio && playAudio(it.audio, tile));
      return tile;
    }));
    board.classList.add('studying');
    action.replaceChildren(icon('play'));
    action.onclick = () => { board.classList.remove('studying'); deal(); action.replaceChildren(icon('eye')); action.onclick = study; };
  };
  const action = h('button', { class: 'btn primary round big', type: 'button', 'aria-label': 'Comença' });
  study();
  return h('div', { class: 'game memory-game' }, status, board, h('div', { class: 'actions' }, action));
}

export function casinoGame(cfg) {
  const qs = cfg.casinoGameConfig?.questionList || [];
  const BETS = [2, 4, 6, 8, 10];
  let i = 0;
  let points = 20;
  const box = h('div', { class: 'casino' });
  const bank = h('div', { class: 'casino-bank' });
  const showBank = () => bank.replaceChildren(h('b', {}, String(points)));
  const render = () => {
    showBank();
    if (i >= qs.length || points <= 0) {
      box.replaceChildren(h('div', { class: 'result' },
        h('div', { class: 'score' }, String(Math.max(points, 0))),
        h('div', { class: 'actions' }, h('button', { class: 'btn primary round big', type: 'button', 'aria-label': 'Torna a jugar', onclick: () => { i = 0; points = 20; render(); } }, icon('retry')))));
      return;
    }
    const q = qs[i];
    let bet = 0;
    let answer = null;
    const feedback = h('div', { class: 'casino-feedback' });
    const chips = BETS.map((v) => {
      const b = h('button', { class: 'casino-chip', type: 'button', disabled: v > points }, String(v));
      b.addEventListener('click', () => { bet = v; chips.forEach((x) => x.classList.toggle('selected', x === b)); });
      return b;
    });
    const answers = (q.answerList || []).map((a) => {
      const b = h('button', { class: 'option', type: 'button' }, h('span', { class: 'radio-mark' }), h('span', { html: a.htmlContent }));
      b.addEventListener('click', () => { answer = a; answers.forEach((x) => x.classList.toggle('selected', x === b)); });
      return b;
    });
    const play = h('button', { class: 'btn primary round big', type: 'button', 'aria-label': 'Juga' }, icon('play'));
    play.addEventListener('click', () => {
      if (!bet) return nudge(chips);
      if (!answer) return nudge(answers);
      const ok = answer.value === q.solution;
      points += ok ? bet : -bet;
      showBank();
      [...chips, ...answers, play].forEach((x) => { x.disabled = true; });
      answers.find((x) => x.classList.contains('selected')).parentElement.classList.add(ok ? 'ok' : 'bad');
      feedback.replaceChildren(
        h('div', { class: `stat ${ok ? 'ok' : 'bad'} casino-delta` }, icon(ok ? 'check' : 'wrong'), ok ? `+${bet}` : `−${bet}`),
        q.solutionHtmlContent && h('div', { class: 'final-note', html: q.solutionHtmlContent }),
        h('div', { class: 'actions' }, h('button', { class: 'btn primary round big', type: 'button', 'aria-label': 'Següent', onclick: () => { i++; render(); } }, icon('next'))));
    });
    box.replaceChildren(
      h('p', { class: 'muted' }, `${i + 1} / ${qs.length}`),
      h('div', { class: 'casino-q' }, htmlFragment(q.questionHtmlContent || '')),
      h('div', { class: 'radio' }, ...answers),
      h('div', { class: 'casino-chips' }, ...chips),
      h('div', { class: 'actions' }, play),
      feedback);
  };
  render();
  return h('div', { class: 'game' }, bank, box);
}

export function radioWizard(cfg, linked = htmlFragment) {
  const content = (x) => h('div', { class: 'html' }, linked(x || ''));
  const c = cfg.radioGroupWizardConfig || {};
  const items = c.itemList || [];
  let i = 0;
  const box = h('div', { class: 'wizard' });
  const render = () => {
    if (i >= items.length) {
      box.replaceChildren(content(c.finalLeftHtmlContent), content(c.finalHtmlContent),
        h('div', { class: 'actions' }, h('button', { class: 'btn round big', type: 'button', 'aria-label': 'Torna a començar', onclick: () => { i = 0; render(); } }, icon('retry'))));
      return;
    }
    const it = items[i];
    const options = (it.radioGroupConfig?.optionConfigList || []).map((o) => {
      const b = h('button', { class: 'option', type: 'button' }, h('span', { class: 'radio-mark' }), h('span', { html: o.htmlContent || '' }));
      b.addEventListener('click', () => {
        if (o.value === it.solution) {
          b.classList.add('selected');
          b.parentElement.classList.add('ok');
          setTimeout(() => { i++; render(); }, 600);
        } else {
          b.classList.add('selected');
          b.parentElement.classList.add('bad');
          setTimeout(() => { b.classList.remove('selected'); b.parentElement.classList.remove('bad'); }, 700);
        }
      });
      return b;
    });
    box.replaceChildren(h('p', { class: 'muted' }, `${i + 1} / ${items.length}`), content(it.leftHtmlContent), content(it.topHtmlContent), h('div', { class: 'radio' }, ...options));
  };
  render();
  return h('div', { class: 'game' }, box);
}

const LETTERS = 'abcdefghijklmnopqrstuvxyz';
export function wordSearch(cfg) {
  const c = cfg.wordSearchWidgetConfig || {};
  const rows = c.gridRows || 8;
  const cols = c.gridColumns || 8;
  const box = h('div', { class: 'wordsearch' });
  const build = () => {
    const words = shuffle(c.wordList || []).filter((w) => w.length <= Math.max(rows, cols)).slice(0, c.words || 6);
    const grid = Array.from({ length: rows }, () => Array(cols).fill(''));
    const placed = [];
    for (const word of words) {
      const letters = [...word.toLowerCase()];
      for (let attempt = 0; attempt < 200; attempt++) {
        const [dr, dc] = shuffle([[0, 1], [1, 0], [1, 1]])[0];
        const rowSpan = rows - dr * (letters.length - 1);
        const colSpan = cols - dc * (letters.length - 1);
        if (rowSpan <= 0 || colSpan <= 0) continue;
        const r0 = Math.floor(Math.random() * rowSpan);
        const c0 = Math.floor(Math.random() * colSpan);
        const cells = letters.map((_, k) => [r0 + dr * k, c0 + dc * k]);
        if (cells.every(([r, cc], k) => !grid[r][cc] || grid[r][cc] === letters[k])) {
          cells.forEach(([r, cc], k) => { grid[r][cc] = letters[k]; });
          placed.push({ word, cells });
          break;
        }
      }
    }
    const els = grid.map((row, r) => row.map((ch, cc) => {
      const b = h('button', { class: 'ws-cell', type: 'button' }, ch || LETTERS[Math.floor(Math.random() * LETTERS.length)]);
      b.dataset.pos = `${r},${cc}`;
      return b;
    }));
    const list = h('div', { class: 'ws-words' }, ...placed.map((p) => h('span', { 'data-word': p.word }, p.word)));
    let first = null;
    const key = (cells) => cells.map((x) => x.join(',')).join('|');
    for (const row of els) {
      for (const b of row) {
        b.addEventListener('click', () => {
          const [r, cc] = b.dataset.pos.split(',').map(Number);
          if (!first) { first = [r, cc]; b.classList.add('picked'); return; }
          const [r0, c0] = first;
          els[r0][c0].classList.remove('picked');
          first = null;
          const n = Math.max(Math.abs(r - r0), Math.abs(cc - c0));
          const dr = Math.sign(r - r0);
          const dc = Math.sign(cc - c0);
          if (n === 0 || (r !== r0 && cc !== c0 && Math.abs(r - r0) !== Math.abs(cc - c0))) return;
          const cells = Array.from({ length: n + 1 }, (_, k) => [r0 + dr * k, c0 + dc * k]);
          const hit = placed.find((p) => !p.found && (key(p.cells) === key(cells) || key(p.cells) === key([...cells].reverse())));
          if (hit) {
            hit.found = true;
            cells.forEach(([x, y]) => els[x][y].classList.add('found'));
            list.querySelector(`[data-word="${CSS.escape(hit.word)}"]`).classList.add('found');

          } else {
            nudge(cells.map(([x, y]) => els[x][y]));
          }
        });
      }
    }
    box.replaceChildren(
      list,
      h('div', { class: 'ws-grid', style: `grid-template-columns: repeat(${cols}, 1fr)` }, ...els.flat()),
      h('div', { class: 'actions' },
        h('button', { class: 'btn round big', type: 'button', 'aria-label': 'Solució', onclick: () => placed.forEach((p) => p.cells.forEach(([x, y]) => els[x][y].classList.add('solution'))) }, icon('eye')),
        h('button', { class: 'btn round big', type: 'button', 'aria-label': 'Nova', onclick: build }, icon('shuffle'))));
  };
  build();
  return h('div', { class: 'game' }, box);
}

export function dialogGame(cfg, player) {
  const c = cfg.dialogWidgetConfig || {};
  const turns = c.speakerDataList || [];
  const lines = turns.map((t, k) => {
    const play = h('button', { class: 'btn small round', type: 'button', 'aria-label': 'Escolta' }, icon('speaker'));
    play.addEventListener('click', () => playAudio(t.originalAudio, play));
    const row = h('div', { class: `dlg-turn ${t.type}` },
      play,
      h('div', { class: 'dlg-text' }, t.type === 'user'
        ? [t.name ? h('small', {}, t.name) : null, h('div', {}, t.text)]
        : h('div', { class: 'dlg-wave' }, '\u2026')),
      t.type === 'user' ? player.buttonsBlock({ record: { enabledIf: 'enabled', audio: t.originalAudio, textToRecord: t.text } }, cfg.id) : null);
    return row;
  });
  let step = -1;
  let audio = null;
  const go = h('button', { class: 'btn primary round big', type: 'button', 'aria-label': 'Comença' }, icon('play'));
  const advance = () => {
    lines.forEach((l) => l.classList.remove('current'));
    step++;
    if (step >= turns.length) {
      go.replaceChildren(icon('retry'));
      step = -1;
      return;
    }
    const t = turns[step];
    lines[step].classList.add('current');
    lines[step].scrollIntoView({ block: 'center', behavior: 'smooth' });
    if (t.type === 'auto') {
      stopAudio();
      audio?.pause();
      audio = new Audio(asset(t.originalAudio));
      audio.addEventListener('ended', advance, { once: true });
      audio.play().catch(() => {});
      go.replaceChildren(icon('speaker'));
    } else {
      go.replaceChildren(icon('next'));
    }
  };
  go.addEventListener('click', () => {
    if (step >= 0 && turns[step]?.type === 'auto') return;
    advance();
  });
  return h('div', { class: 'game dialog-game' },
    picture(c.image),
    h('div', { class: 'dlg-turns' }, ...lines),
    h('div', { class: 'actions' }, go),
    c.transcriptionHtmlContent ? h('details', { class: 'tip' }, h('summary', { 'aria-label': 'Transcripció' }, icon('text')), html(c.transcriptionHtmlContent)) : null);
}
