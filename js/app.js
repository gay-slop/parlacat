import { Player, prefetchActivity } from './player.js';
import { h, openSheet, icon, nudge } from './ui.js';
import { initDefine } from './define.js';
import * as parla from './parla.js';

const view = document.getElementById('view');
const titleEl = document.getElementById('title');
const tools = document.getElementById('tools');
const bottom = document.getElementById('bottom');
const backBtn = document.getElementById('back');
backBtn.append(icon('back'));

// The title shrinks to fit the bar instead of being cut off.
// No zooming: Safari ignores user-scalable=no, so pinch gestures are cancelled here too.
for (const type of ['gesturestart', 'gesturechange']) document.addEventListener(type, (e) => e.preventDefault(), { passive: false });
document.addEventListener('touchmove', (e) => { if (e.touches.length > 1) e.preventDefault(); }, { passive: false });

initDefine();

// While a text box has focus the keyboard is up: the bottom bar steps aside (not for dropdowns or other controls).
const isTyping = (el) => el?.matches?.('input:is([type=text], [type=search], [type=number], [type=email], [type=tel], [type=url], :not([type])), textarea');
document.addEventListener('focusin', (e) => document.body.classList.toggle('typing', isTyping(e.target)));
document.addEventListener('focusout', () => setTimeout(() => document.body.classList.toggle('typing', isTyping(document.activeElement)), 0));

const TITLE_MAX = 18;
const TITLE_MIN = 11;
function fitTitle() {
  titleEl.style.fontSize = `${TITLE_MAX}px`;
  let size = TITLE_MAX;
  while (size > TITLE_MIN && titleEl.scrollWidth > titleEl.clientWidth + 1) {
    size -= 0.5;
    titleEl.style.fontSize = `${size}px`;
  }
}
new MutationObserver(fitTitle).observe(titleEl, { childList: true, characterData: true, subtree: true });
new ResizeObserver(() => requestAnimationFrame(fitTitle)).observe(titleEl);
document.querySelector('#sheet [data-close]').append(icon('close'));

const cache = new Map();
// Responses are kept in memory while the app runs, so lists come fresh from Parla.cat once per launch;
// `fresh` fetches anew (and keeps the new answer).
const api = async (url, { fresh = false } = {}) => {
  if (!fresh && cache.has(url)) return cache.get(url);
  const promise = parla.call(url);
  cache.set(url, promise);
  promise.catch(() => cache.delete(url));
  return promise;
};

let current = null;
let backTarget = null;

const setChrome = ({ title = 'Parla', back = null } = {}) => {
  document.documentElement.style.removeProperty('--tint');
  titleEl.textContent = title;
  backTarget = back;
  backBtn.style.visibility = back ? 'visible' : 'hidden';
  tools.replaceChildren();
  bottom.replaceChildren();
  bottom.hidden = true;
  bottom.classList.remove('home');
  document.body.classList.remove('paged');
  view.classList.remove('with-resume');
};

backBtn.addEventListener('click', () => {
  if (backTarget) location.hash = backTarget;
});

const loading = () => view.replaceChildren(h('div', { class: 'loading' }, h('span', { class: 'spinner' })));

const failed = (err, retry) => {
  view.replaceChildren(
    h('div', { class: 'error' },
      icon('warn'),
      h('pre', {}, String(err.message || err).slice(0, 400)),
      h('button', { class: 'btn round big', 'aria-label': 'Torna-ho a provar', onclick: retry }, icon('retry'))),
  );
};

// Signing in: Parla.cat exchanges the credentials for an app token, kept on this phone (the password is not).
// The placeholders are Parla.cat's own login-page labels.
function showLogin() {
  setChrome({ title: 'Parla.cat' });
  const user = h('input', { class: 'gap login-field', type: 'text', name: 'username', autocomplete: 'username', autocapitalize: 'off', autocorrect: 'off', spellcheck: 'false', placeholder: "Nom d'usuari", 'aria-label': "Nom d'usuari" });
  const pass = h('input', { class: 'gap login-field', type: 'password', name: 'password', autocomplete: 'current-password', placeholder: 'Contrasenya', 'aria-label': 'Contrasenya' });
  const go = h('button', { class: 'btn primary login-go', type: 'submit', 'aria-label': 'Entra' }, icon('login'));
  const form = h('form', { class: 'card login', method: 'post', action: '#' },
    h('label', { class: 'login-row' }, icon('user'), user),
    h('label', { class: 'login-row' }, icon('key'), pass),
    go);
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (!user.value.trim() || !pass.value) { nudge([!user.value.trim() ? user : pass]); return; }
    go.disabled = true;
    go.replaceChildren(h('span', { class: 'spinner' }));
    try {
      await parla.login(user.value.trim(), pass.value);
      forgetAccount();
      location.hash = '#/';
      route();
    } catch (err) {
      go.disabled = false;
      go.replaceChildren(icon('login'));
      form.classList.remove('bad');
      void form.offsetWidth;
      form.classList.add('bad');
      if (err.refused) pass.select();
    }
  });
  view.replaceChildren(form);
  user.focus();
}

// Everything kept about the account on this phone (course list, last activity, fetched pages).
function forgetAccount() {
  localStorage.removeItem('courses');
  localStorage.removeItem('lastActivity');
  cache.clear();
}

function confirmLogout() {
  openSheet(h('div', { class: 'actions' },
    h('button', { class: 'btn primary', 'aria-label': 'Surt', onclick: async () => {
      document.getElementById('sheet').close();
      parla.logout();
      forgetAccount();
      showLogin();
    } }, icon('logout'))));
}

async function showHome() {
  setChrome({ title: 'Parla.cat' });
  tools.append(h('button', { class: 'icon-btn', 'aria-label': 'Surt', onclick: confirmLogout }, icon('logout')));
  const list = h('div', { class: 'course-list' });
  view.replaceChildren(list);
  showResume();
  const draw = async (courses) => {
    const all = await allCourses(courses);
    if (!list.isConnected) return;
    list.replaceChildren(h('ol', { class: 'units courses' }, ...all.map((c) => h('li', {},
      h('a', { class: 'card unit course-card', href: `#/k/${c.key}` }, h('strong', {}, c.name))))));
  };
  const cached = JSON.parse(localStorage.getItem('courses') || 'null');
  if (cached) draw(cached);
  else list.replaceChildren(h('div', { class: 'loading' }, h('span', { class: 'spinner' })));
  try {
    const courses = await api('/api/courses');
    localStorage.setItem('courses', JSON.stringify(courses));
    if (list.isConnected && JSON.stringify(courses) !== JSON.stringify(cached)) draw(courses);
  } catch (err) {
    if (err.login) { forgetAccount(); showLogin(); return; }
    if (!cached && list.isConnected) {
      const retry = () => { cache.delete('/api/courses'); showHome(); };
      list.replaceChildren(h('div', { class: 'error' }, icon('warn'), h('button', { class: 'btn round big', 'aria-label': 'Torna-ho a provar', onclick: retry }, icon('retry'))));
    }
  }
}

const unitUrl = (a, scoid) => `/api/unit?a=${a}&scoid=${scoid}`;

// The card that reopens the last exercise: in the bottom bar of the course, unit and exercise-list pages.
function showResume() {
  const last = JSON.parse(localStorage.getItem('lastActivity') || 'null');
  if (!last) return;
  const [, kind, ua, us, a, scoid] = last.hash.split('/');
  if (kind === 'p') prefetchActivity(publicPath(ua, us, a, scoid));
  else if (scoid) {
    api(unitUrl(ua, us)).catch(() => {});
    api(`/api/launch?a=${a}&scoid=${scoid}`).then((l) => prefetchActivity(l.path)).catch(() => {});
  }
  const lines = last.activity
    ? [h('small', {}, last.course || ''), h('strong', {}, last.unit || ''), h('span', {}, last.activity)]
    : [h('strong', {}, last.title || '')];
  bottom.replaceChildren(h('a', { class: 'resume card', href: last.hash }, icon('play'), h('div', { class: 'resume-text' }, ...lines)));
  bottom.hidden = false;
  bottom.classList.add('home');
  view.classList.add('with-resume');
}

function rememberActivity(course, unit, activity) {
  localStorage.setItem('lastActivity', JSON.stringify({ hash: location.hash, course, unit, activity, title: `${unit} · ${activity}` }));
}

// Parla.cat's "scores" icon next to activities whose first attempt is graded.
// Left status slot, the same width on every row so titles line up: tick when recorded, grey dot when scored but not yet.
const status = (scored, done) => h('span', { class: `status${done ? ' done' : scored ? ' todo' : ''}` }, done ? icon('check') : null);

// Scored titles for an enrolled (Moodle) unit, looked up in the catalogue by course name and unit number.
async function scoredTitles(a) {
  try {
    const courses = await moodleCourses();
    const course = courses.find((c) => c.units.some((u) => String(u.a) === String(a)));
    const unitNo = course.units.findIndex((u) => String(u.a) === String(a)) + 1;
    const unit = (await catalog()).find((c) => c.name === course.name)?.units.find((u) => u.unit === unitNo);
    return new Set(unit.sections.flatMap((s) => s.items).filter((i) => i.scored).map((i) => i.title));
  } catch { return new Set(); }
}

async function courseNameOfUnit(a) {
  try { return (await moodleCourses()).find((x) => x.units.some((u) => String(u.a) === String(a)))?.name || ''; } catch { return ''; }
}

// Enrolled courses come from Moodle, the rest from the catalogue; both in one list with their units.
async function allCourses(moodle) {
  const enrolled = new Set(moodle.map((c) => c.name));
  const others = (await catalog()).filter((c) => !enrolled.has(c.name));
  return [
    ...moodle.map((c) => ({ key: `m${c.id}`, name: c.name, units: c.units.map((u) => ({ ...u, href: `#/u/${u.a}/${u.scoid}` })) })),
    ...others.map((c) => ({ key: c.id, name: c.name, units: c.units.map((u) => ({ ...u, href: `#/c/${c.id}/${u.unit}` })) })),
  ];
}

async function moodleCourses() {
  const cached = JSON.parse(localStorage.getItem('courses') || 'null');
  if (cached) { api('/api/courses').then((c) => localStorage.setItem('courses', JSON.stringify(c))).catch(() => {}); return cached; }
  const fresh = await api('/api/courses');
  localStorage.setItem('courses', JSON.stringify(fresh));
  return fresh;
}

// Each unit's activity list is a slow Parla.cat page (about 3 s): once a course is open, fetch them
// all in the background, three at a time (the server has four Parla.cat sessions, so one stays free
// for what is tapped), the unit last worked in first. Opening a unit then finds its list ready or
// shares the fetch under way.
function prefetchUnits(units) {
  const lastUnit = (JSON.parse(localStorage.getItem('lastActivity') || 'null')?.hash || '').split('/')[2];
  const queue = units.filter((u) => u.a && u.scoid)
    .sort((x, y) => (String(y.a) === lastUnit) - (String(x.a) === lastUnit))
    .map((u) => unitUrl(u.a, u.scoid)).filter((url) => !cache.has(url));
  const worker = async () => {
    for (let url; (url = queue.shift());) await api(url).catch(() => {});
  };
  for (let k = 0; k < 3; k++) worker();
}

async function showCourse(key) {
  setChrome({ title: '', back: '#/' });
  loading();
  let course;
  if (key.startsWith('m')) {
    // An enrolled course: only its own units, fresh from Parla.cat once per app launch, then from memory.
    const one = await api(`/api/course?id=${key.slice(1)}`);
    const saved = JSON.parse(localStorage.getItem('courses') || '[]');
    const k = saved.findIndex((c) => c.id === one.id);
    if (k >= 0) saved[k] = one; else saved.push(one);
    localStorage.setItem('courses', JSON.stringify(saved));
    course = { key, name: one.name, units: one.units.map((u) => ({ ...u, href: `#/u/${u.a}/${u.scoid}` })) };
  } else {
    // A course from the public catalogue: nothing to fetch.
    course = (await allCourses(await moodleCourses())).find((c) => c.key === key);
  }
  if (!course) throw new Error('Curs no trobat');
  titleEl.textContent = course.name;
  showResume();
  prefetchUnits(course.units);
  view.replaceChildren(h('ol', { class: 'units' }, ...course.units.map((u) => h('li', {},
    h('a', { class: 'card unit', href: u.href },
      h('small', {}, u.label),
      h('strong', {}, u.title),
      u.description ? h('span', {}, u.description) : null)))));
}

async function courseKeyOfUnit(a) {
  const c = (await moodleCourses()).find((x) => x.units.some((u) => String(u.a) === String(a)));
  return c ? `#/k/m${c.id}` : '#/';
}

// Courses you aren't enrolled in come from a catalogue of Parla.cat's public exercise files.
let catalogPromise;
const catalog = () => (catalogPromise ||= fetch('data/catalog.json').then((r) => r.json()).catch(() => { catalogPromise = null; return []; }));
const publicPath = (course, unit, block, act) => `${course}/${unit}${block}/${act}`;
async function publicUnit(course, unit) {
  const c = (await catalog()).find((x) => x.id === course);
  const u = c?.units.find((x) => String(x.unit) === String(unit));
  if (!u) throw new Error('Unitat no trobada');
  return { course: c, unit: u };
}

async function showPublicUnit(course, unit) {
  setChrome({ title: '', back: `#/k/${course}` });
  const { course: c, unit: u } = await publicUnit(course, unit);
  titleEl.textContent = u.title || `${c.name} · ${u.label}`;
  showResume();
  view.replaceChildren(...u.sections.map((s) => h('section', { class: 'unit-section' },
    h('h3', {}, s.title),
    h('ul', { class: 'items' }, ...s.items.map((item) => {
      const [, ub, act] = item.path.split('/');
      return h('li', {}, h('a', { class: 'item', href: `#/p/${course}/${unit}/${ub.slice(-1)}/${act}` }, status(item.scored, false), item.title));
    })))));
}

async function showPublicActivity(course, unit, block, act) {
  setChrome({ title: '…', back: `#/c/${course}/${unit}` });
  loading();
  const { course: c, unit: u } = await publicUnit(course, unit);
  const path = publicPath(course, unit, block, act);
  const items = (x) => (x?.sections || []).flatMap((s) => s.items);
  const flat = items(u);
  const index = flat.findIndex((i) => i.path === path);
  const link = (i) => {
    if (!i) return null;
    const [, ub, a] = i.path.split('/');
    return `#/p/${course}/${ub.slice(0, -1)}/${ub.slice(-1)}/${a}`;
  };
  // At a unit's ends the arrows carry on into the previous or next unit.
  const ui = c.units.indexOf(u);
  const title = flat[index]?.title || '';
  titleEl.textContent = title;
  rememberActivity((await catalog()).find((x) => x.id === course)?.name || '', u.title, title);
  const [l, g] = course;
  current = new Player({
    root: view,
    tools,
    bottom,
    path,
    original: `https://parla.cat/parlacatfront/index.html#/ca/${l}/${g}/${unit}/${block}/${act}`,
    prev: link(flat[index - 1]) || link(items(c.units[ui - 1]).at(-1)),
    next: link(flat[index + 1]) || link(items(c.units[ui + 1])[0]),
  });
  await current.start();
}

async function unitName(a) {
  try {
    const courses = await moodleCourses();
    for (const c of courses) {
      const u = c.units.find((x) => String(x.a) === String(a));
      if (u) return u.title;
    }
  } catch {}
  return null;
}

async function showUnit(a, scoid) {
  setChrome({ title: '', back: await courseKeyOfUnit(a).catch(() => '#/') });
  loading();
  const [unit, name, scored] = await Promise.all([api(unitUrl(a, scoid)), unitName(a), scoredTitles(a)]);
  titleEl.textContent = name || unit.title.replace(/^.*?:\s*/, '').replace(/\s*-.*$/, '');
  showResume();
  view.replaceChildren(...unit.sections.map((s) => h('section', { class: 'unit-section' },
    h('h3', {}, s.title),
    h('ul', { class: 'items' }, ...s.items.map((item) => h('li', {},
      item.kind === 'scorm'
        ? h('a', { class: 'item', href: `#/x/${a}/${scoid}/${item.a}/${item.scoid}` }, status(scored.has(item.title), item.done), item.title)
        : h('a', { class: 'item external', href: item.url, target: '_blank', rel: 'noopener' }, status(false, false), item.title, ' ↗')))))));
}

async function showActivity(ua, us, a, scoid) {
  const unitHash = `#/u/${ua}/${us}`;
  setChrome({ title: '…', back: unitHash });
  loading();
  const [unit, launch] = await Promise.all([api(unitUrl(ua, us)), api(`/api/launch?a=${a}&scoid=${scoid}`)]);
  const flat = unit.sections.flatMap((s) => s.items.filter((i) => i.kind === 'scorm'));
  const index = flat.findIndex((i) => i.a === Number(a) && i.scoid === Number(scoid));
  const item = flat[index];
  const link = (i) => i && `#/x/${ua}/${us}/${i.a}/${i.scoid}`;
  // At a unit's ends the arrows carry on into the previous or next unit of the course; that unit's
  // first or last activity is looked up when the arrow is used.
  const course = await moodleCourses().then((cs) => cs.find((c) => c.units.some((u) => String(u.a) === String(ua)))).catch(() => null);
  const ui = course ? course.units.findIndex((u) => String(u.a) === String(ua)) : -1;
  const edge = (u, end) => u && `#/xe/${u.a}/${u.scoid}/${end}`;
  const title = item?.title || launch.title;
  titleEl.textContent = title;
  const unitTitle = (await unitName(ua)) || unit.title.replace(/^.*?:\s*/, '').replace(/\s*-.*$/, '');
  rememberActivity(await courseNameOfUnit(ua), unitTitle, title);
  current = new Player({
    root: view,
    tools,
    bottom,
    record: { a: Number(a), scoid: Number(scoid), recorded: !!item?.done },
    path: launch.path,
    original: `https://parla.cat/mod/scorm/player.php?a=${a}&scoid=${scoid}`,
    prev: link(flat[index - 1]) || edge(course?.units[ui - 1], 'last'),
    next: link(flat[index + 1]) || edge(course?.units[ui + 1], 'first'),
  });
  await current.start();
}

// The first or last activity of a unit, reached from the arrows of a neighbouring unit.
async function showUnitEdge(ua, us, end) {
  loading();
  const unit = await api(unitUrl(ua, us));
  const flat = unit.sections.flatMap((s) => s.items.filter((i) => i.kind === 'scorm'));
  const i = end === 'last' ? flat.at(-1) : flat[0];
  location.replace(i ? `#/x/${ua}/${us}/${i.a}/${i.scoid}` : `#/u/${ua}/${us}`);
}

async function route() {
  current?.destroy?.();
  current = null;
  const parts = location.hash.replace(/^#\/?/, '').split('/').filter(Boolean);
  const run = async () => {
    try {
      if (parts[0] === 'u') await showUnit(parts[1], parts[2]);
      else if (parts[0] === 'x') await showActivity(...parts.slice(1, 5));
      else if (parts[0] === 'xe') await showUnitEdge(...parts.slice(1, 4));
      else if (parts[0] === 'k') await showCourse(parts[1]);
      else if (parts[0] === 'c') await showPublicUnit(parts[1], parts[2]);
      else if (parts[0] === 'p') await showPublicActivity(...parts.slice(1, 5));
      else await showHome();
      window.scrollTo(0, 0);
    } catch (err) {
      if (err.login) { forgetAccount(); showLogin(); return; }
      console.error(err);
      failed(err, run);
    }
  };
  await run();
}

// In the home-screen app iOS opens links in an in-app sheet; the x-safari- scheme (iOS 17+) opens real Safari.
const standalone = navigator.standalone || matchMedia('(display-mode: standalone)').matches;
document.addEventListener('click', (e) => {
  const a = e.target instanceof Element ? e.target.closest('a[href]') : null;
  if (!a || !standalone || !/^https?:\/\//.test(a.href) || a.origin === location.origin) return;
  if (!/iPhone|iPad|iPod|Macintosh/.test(navigator.userAgent)) return;
  e.preventDefault();
  location.href = `x-safari-${a.href}`;
});

// After a result is recorded, reload unit menus so the new tick shows.
window.addEventListener('pc-recorded', () => {
  for (const k of [...cache.keys()]) if (k.startsWith('/api/unit')) cache.delete(k);
});

window.addEventListener('hashchange', route);
document.getElementById('sheet').addEventListener('click', (e) => {
  if (e.target.closest('[data-close]') || e.target.id === 'sheet') e.currentTarget.close();
});
window.openSheet = openSheet;
route();
