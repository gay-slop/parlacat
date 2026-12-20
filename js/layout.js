// Parla.cat's exercise HTML is authored for a desktop page. normalizeLayout() drops its layout
// declarations; classifyLayout() then recognises the few arrangements the exercises are built from
// and names them with l-* classes, so style.css can lay each one out for a phone.

const LAYOUT_PROPS = /^(width|min-width|max-width|height|min-height|max-height|margin.*|padding.*|position|top|left|right|bottom|transform|float|overflow.*|z-index|flex-basis|flex|white-space|grid-template-columns)$/;
const KEEP_ON_IMG = /^(width|height|max-width|max-height)$/;
const decls = (el) => el.getAttribute('style').split(';').map((d) => d.trim()).filter(Boolean);
const prop = (d) => d.split(':')[0].trim().toLowerCase();

// Gaps sized to spread items across a desktop row become holes once the row wraps on a phone.
const wideGap = (d) => {
  if (!/^(gap|row-gap|column-gap)$/.test(prop(d))) return false;
  const v = d.split(':')[1].trim();
  const n = parseFloat(v);
  return (/em$/.test(v) && n > 2) || (/px$/.test(v) && n > 32);
};

export function normalizeLayout(root) {
  for (const el of root.querySelectorAll('[style]')) {
    // A picture board keeps its geometry: the items on it are placed relative to the picture.
    if (el.closest('[style*="background-image"]')) continue;
    const isImg = el.tagName === 'IMG';
    const all = decls(el);
    // A box drawn at a fixed height around a zone that fills in later is a panel: it keeps room for its text.
    if (all.some((d) => prop(d) === 'height') && el.querySelector('custom-render-zone')) el.classList.add('l-panel');
    // An authored grid keeps its items in a grid, with as many columns as fit a phone;
    // a grid of nothing but draggable chips flows instead, as many to a line as fit.
    const chipsOnly = el.children.length && [...el.children].every((c) => c.tagName === 'CUSTOM-DRAG');
    if (all.some((d) => prop(d) === 'grid-template-columns')) el.classList.add(chipsOnly ? 'l-flow' : 'l-grid');
    // A fixed width around a picture with placed items is the size those items were drawn for.
    const width = all.find((d) => prop(d) === 'width')?.split(':')[1]?.trim() || '';
    if (/^\d+px$/.test(width) && parseFloat(width) >= 300 && el.querySelector('[style*="background-image"]')) el.dataset.designWidth = parseFloat(width);
    const kept = all.filter((d) => (isImg && KEEP_ON_IMG.test(prop(d))) || (!LAYOUT_PROPS.test(prop(d)) && !wideGap(d)))
      .filter((d) => !(el.classList.contains('l-flow') && prop(d) === 'display'));
    if (kept.length) el.setAttribute('style', kept.join(';'));
    else el.removeAttribute('style');
  }
}

const BLOCK_CHILD = ':scope > :is(p, ul, ol, div, table)';
const COLS = '.col, .col-auto, .col-12, .col-md-4, .col-md-8';

// One-off rearrangements for single exercises, keyed by exercise path; style-only fixes are at the end of style.css.
const FIXES = {
  // Bàsic 1, unit 3, activity 1.5, page 2: phrase formulas drawn with brackets made of rotated
  // borders ("( a / b / c ) + ( d / e / f ) + ending"), placed with pixel offsets. On a phone they
  // become a column: one card per bracket with its options one per line, a plus sign between cards.
  '11/31/05': (root) => {
    for (const row of root.querySelectorAll('div[style*="display:flex"], div[style*="display: flex"]')) {
      const kids = [...row.children];
      const bracket = (d) => !d.textContent.trim() && !d.children.length && /border/.test(d.getAttribute('style') || '');
      if (!kids.some(bracket)) continue;
      row.classList.add('formula');
      row.removeAttribute('style');
      for (const d of kids) {
        if (bracket(d)) { d.remove(); continue; }
        d.removeAttribute('style');
        if (d.textContent.trim() === '+' && !d.children.length) { d.className = 'formula-plus'; continue; }
        if (!d.querySelector('br')) { d.className = 'formula-end'; continue; }
        // Options separated by line breaks: one element per option.
        d.className = 'formula-group';
        const options = [[]];
        for (const n of [...d.childNodes]) {
          if (n.nodeName === 'BR') options.push([]);
          else options[options.length - 1].push(n);
        }
        d.replaceChildren(...options.filter((o) => o.some((n) => n.nodeType === 1 || n.textContent.trim()))
          .map((o) => { const line = document.createElement('div'); line.className = 'formula-option'; line.append(...o); return line; }));
      }
    }
  },
  // Bàsic 1, unit 7, activity 3.10: the price list and the answer boxes are two separate columns
  // that only line up on a wide page; each box goes under its line instead.
  '11/73/10': (root) => {
    const lines = [...root.querySelectorAll('.d-flex.flex-wrap')].filter((d) => d.querySelectorAll(':scope > p').length === 2);
    const total = [...root.querySelectorAll('p')].find((p) => /^Total:/.test(p.textContent.trim()))?.parentElement;
    const boxes = [...root.querySelectorAll('p:has(> .gap)')];
    const column = boxes[0]?.parentElement;
    [...lines, total].forEach((line, k) => { if (line && boxes[k]) line.after(boxes[k]); });
    if (column && !column.children.length) column.remove();
  },
};

// Runs after the custom elements have been replaced with widgets.
export function classifyLayout(root, path) {
  if (path && FIXES[path]) FIXES[path](root);
  // A flex box holding running text (text with a link in it, say) splits it into side-by-side pieces:
  // it flows as text instead, centred if the box centred its content.
  for (const el of root.querySelectorAll('[style*="display:flex"], [style*="display: flex"]')) {
    if (![...el.childNodes].some((n) => n.nodeType === Node.TEXT_NODE && n.textContent.trim())) continue;
    // A column is lines on purpose (the lines of a dialogue): it stays a column.
    if (/flex-direction:\s*column/.test(el.getAttribute('style'))) {
      // A line break in it would be an empty line of its own.
      for (const br of el.querySelectorAll(':scope > br')) br.remove();
      continue;
    }
    const centred = /justify-content:\s*center/.test(el.getAttribute('style'));
    el.style.display = 'block';
    el.style.removeProperty('justify-content');
    if (centred) el.style.textAlign = 'center';
  }
  // A table with a choice in every cell under a row of column headings (a word per row, a choice
  // per form): one card per row, the word on top and its choices two by two, each with its heading.
  for (const table of root.querySelectorAll('table')) {
    const rows = [...table.rows];
    const heads = rows[0] ? [...rows[0].cells].slice(1) : [];
    const body = rows.slice(1);
    const choiceRow = (r) => r.cells.length === heads.length + 1 && [...r.cells].slice(1).every((c) => c.querySelectorAll('.radio-group').length === 1);
    if (heads.length < 3 || !body.length || !heads.every((c) => c.tagName === 'TH') || !body.every(choiceRow)) continue;
    const cards = document.createElement('div');
    cards.className = 'l-choice-cards';
    for (const r of body) {
      const card = document.createElement('div');
      card.className = 'l-choice-card';
      const word = document.createElement('div');
      word.className = 'l-choice-word';
      word.append(...r.cells[0].childNodes);
      const grid = document.createElement('div');
      grid.className = 'l-choice-grid';
      [...r.cells].slice(1).forEach((c, i) => {
        const cell = document.createElement('div');
        cell.className = 'l-choice-cell';
        const head = document.createElement('div');
        head.className = 'l-choice-head';
        head.append(...[...heads[i].childNodes].filter((n) => n.nodeName !== 'BR').map((n) => n.cloneNode(true)));
        cell.append(head, ...c.childNodes);
        grid.append(cell);
      });
      card.append(word, grid);
      cards.append(card);
    }
    (table.closest('.table-scroll, .scrollbar') || table).replaceWith(cards);
  }
  // Tiles: a wrapping row of pictures, each with at most a caption.
  for (const el of root.querySelectorAll('.d-flex.flex-wrap > div')) {
    if (el.querySelector('img') && !el.querySelector('p, li, table, .drag-wrapper')) el.classList.add('l-tile');
  }
  // A bootstrap column holding paragraphs, lists or tables reads as a block, not a flex line.
  for (const el of root.querySelectorAll(COLS)) {
    if (el.querySelector(BLOCK_CHILD)) el.classList.add('l-block');
  }
  // A row of columns holding tables: the tables go one under the other.
  for (const el of root.querySelectorAll('.row')) {
    if ([...el.children].some((c) => c.matches('.col') && c.querySelector(':scope > .table-scroll, :scope > table'))) el.classList.add('l-rows');
  }
  // Tables placed side by side: one under the other too.
  for (const el of root.querySelectorAll('div:not(.row)')) {
    if (el.querySelectorAll(':scope > .table-scroll').length >= 2) {
      el.classList.add('l-rows');
      el.style.removeProperty('flex-direction');
    }
  }
  // Items placed on a picture keep their size relative to it, as drawn for the original page width.
  for (const pic of root.querySelectorAll('[style*="background-image"]:not(.drop-wrapper)')) {
    const design = parseFloat(pic.closest('[data-design-width]')?.dataset.designWidth);
    if (!design) continue;
    // Text labels can't shrink with the picture and stay readable: the picture keeps its drawn
    // width and scrolls sideways instead.
    const labelled = [...pic.children].some((c) => c.matches('[style*="absolute"]') && !c.querySelector('img, button, .clickable') && c.textContent.trim());
    if (labelled) {
      const ratio = parseFloat(pic.style.paddingTop);
      pic.style.width = `${design}px`;
      if (pic.style.paddingTop.endsWith('%') && ratio > 0) pic.style.paddingTop = `${(design * ratio) / 100}px`;
      pic.classList.add('l-labelled-pic');
      const scroller = document.createElement('div');
      scroller.className = 'board-scroll';
      pic.replaceWith(scroller);
      scroller.append(pic);
      continue;
    }
    for (const item of pic.querySelectorAll(':scope > [style*="absolute"]')) {
      const im = item.querySelector('img');
      if (!im?.style.width.endsWith('px')) continue;
      item.style.width = `${(parseFloat(im.style.width) / design) * 100}%`;
      im.style.width = '100%';
    }
  }
  // A picture beside text: the picture goes on its own line above.
  for (const row of root.querySelectorAll('.row')) {
    const cols = [...row.children];
    const pics = cols.filter((c) => c.querySelector('img') && c.textContent.trim().length < 50 && !c.querySelector('input, select, textarea, .slot'));
    if (cols.length >= 2 && pics.length === 1 && cols.some((c) => !c.querySelector('img') && c.textContent.trim().length > 15)) {
      row.classList.add('row-stack');
      pics[0].classList.add('row-pic');
    }
  }
  // A table sorting into two categories, a drop group in each of its two columns: equal columns.
  // More columns would be too cramped on a phone.
  const used = (td) => td.children.length || td.textContent.trim();
  for (const table of root.querySelectorAll('table')) {
    const rows = [...table.rows];
    const row = rows.find((r) => r.querySelector('.slot.group'));
    const filled = row ? [...row.cells].filter(used) : [];
    if (filled.length !== 2 || !filled.every((td) => td.querySelector('.slot.group'))) continue;
    if (rows.some((r) => [...r.cells].filter(used).length > 2)) continue;
    table.classList.add('l-even');
    for (const td of table.querySelectorAll('td, th')) { td.style.removeProperty('padding-left'); td.style.removeProperty('padding-right'); }
  }
  // A table cell holding only play buttons shrinks to them.
  for (const td of root.querySelectorAll('td')) {
    if (td.querySelector(':scope > .btns') && [...td.children].every((c) => c.matches('.btns'))) td.classList.add('cell-btn');
  }
  // Picture board: drop slots and captions placed over a background picture.
  for (const board of root.querySelectorAll('.drop-wrapper[style*="background-image"]')) {
    board.classList.add('l-board');
    board.parentElement?.classList.add('l-board-box');
    board.closest('.d-flex > div')?.classList.add('l-board-box');
    board.style.removeProperty('height');
    board.style.removeProperty('background-size');
    board.style.removeProperty('background-position');
    // A board drawn for a desktop-wide page keeps a readable size and scrolls sideways.
    if (/(em|px)$/.test(board.style.width)) {
      board.style.removeProperty('width');
      board.classList.add('l-board-wide');
      // Its height is a padding in percent of the page width: recompute it from the board's own width.
      if (board.style.paddingTop.endsWith('%')) {
        board.style.setProperty('--board-ratio', parseFloat(board.style.paddingTop));
        board.style.removeProperty('padding-top');
      }
      const scroller = document.createElement('div');
      scroller.className = 'board-scroll';
      board.replaceWith(scroller);
      scroller.append(board);
    }
    const captions = [];
    for (const item of board.querySelectorAll(':scope > [style*="absolute"]')) {
      if (item.classList.contains('slot')) { item.classList.add('l-board-slot'); continue; }
      // Positioned answer fields stay where they are on the picture.
      if (item.querySelector('.slot, .gap, select, input, .chip-home, .check, .option')) continue;
      // Captions and speech bubbles go above the picture: their spot on a desktop-sized picture
      // would cover it on a phone.
      item.classList.add('l-board-label');
      for (const el of [item, ...item.querySelectorAll('[style]')]) {
        // A bubble's tail is an empty bordered box; without the bubble beside the speaker it means nothing.
        if (el !== item && /(^|;)\s*width:\s*0/.test(el.getAttribute('style')) && !el.textContent.trim()) { el.remove(); continue; }
        for (const p of ['position', 'top', 'left', 'right', 'bottom', 'transform', 'max-width', 'width', 'margin', 'margin-top']) el.style.removeProperty(p);
      }
      captions.push(item);
    }
    if (captions.length) board.before(...captions);
  }
}
