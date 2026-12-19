export const BASE = 'https://parla.cat';
// Off the published site (a dev server), the server itself stands in for the relay.
export const RELAY = localStorage.getItem('relay') || (location.hostname === 'gay-slop.github.io' ? 'https://relay.zmerp.workers.dev' : location.origin);
const VOICE_UPLOAD = 'https://reconeixementdeveu.parla.cat/AudioRecorder/audioRecorderService.php';
const VOICE_SCORE = 'https://reconeixementdeveu.parla.cat/ControladorServeiReconeixementDeVeu.php';
const TTS = 'https://translate.google.com/translate_tts';
const TTS_MAX = 190;
const WIKI = 'https://ca.wiktionary.org/w/api.php';
const MAX_ENTRIES = 3;

const loginNeeded = () => Object.assign(new Error('login'), { login: true });

const account = () => JSON.parse(localStorage.getItem('account') || 'null');

function form(params, out = new URLSearchParams(), prefix = '') {
  for (const [k, v] of Object.entries(params)) {
    const name = prefix ? `${prefix}[${k}]` : k;
    if (v && typeof v === 'object') form(v, out, name);
    else out.append(name, typeof v === 'boolean' ? (v ? '1' : '0') : String(v));
  }
  return out;
}

async function ws(wsfunction, params = {}) {
  const acc = account();
  if (!acc) throw loginNeeded();
  const r = await fetch(`${BASE}/webservice/rest/server.php?moodlewsrestformat=json&wsfunction=${wsfunction}`, {
    method: 'POST',
    body: form({ wstoken: acc.token, ...params }),
  });
  if (!r.ok) throw new Error(`Parla.cat ${r.status}`);
  const d = await r.json();
  if (d && d.exception) {
    if (['invalidtoken', 'accessexception'].includes(d.errorcode)) throw loginNeeded();
    throw new Error(d.message || d.errorcode);
  }
  return d;
}

// Several calls in one request (Moodle's mobile-app batching).
async function wsBatch(calls) {
  const out = [];
  for (let i = 0; i < calls.length; i += 100) {
    const part = calls.slice(i, i + 100);
    const d = await ws('tool_mobile_call_external_functions', {
      requests: part.map(([fn, args]) => ({ function: fn, arguments: JSON.stringify(args), settingfilter: 1, settingfileurl: 1 })),
    });
    for (const r of d.responses) out.push(r.error ? null : JSON.parse(r.data));
  }
  return out;
}

// ---------- Account ----------

export async function login(user, pass) {
  const r = await fetch(`${BASE}/login/token.php`, { method: 'POST', body: form({ username: user, password: pass, service: 'moodle_mobile_app' }) });
  const d = await r.json();
  if (!d.token) throw Object.assign(new Error(d.error || 'login'), { refused: true });
  localStorage.setItem('account', JSON.stringify({ token: d.token }));
  try {
    const users = await ws('core_user_get_users_by_field', { field: 'username', values: [user] });
    localStorage.setItem('account', JSON.stringify({ token: d.token, userid: users[0].id }));
  } catch (err) {
    localStorage.removeItem('account');
    throw err;
  }
}

export function logout() {
  localStorage.removeItem('account');
  courseData.clear();
}

// ---------- Courses ----------

const courseData = new Map();

const textOf = (html, sel) => {
  const el = new DOMParser().parseFromString(html || '', 'text/html').querySelector(sel);
  return el ? el.textContent.replace(/\s+/g, ' ').trim() : '';
};

// A path like "11/52/06" from the SCORM manifest's folder (".../scorm/1/1/5/2/6/imsmanifest.xml").
function exercisePath(reference) {
  const m = /\/scorm\/((?:\w+\/){5})imsmanifest/.exec(reference || '');
  if (!m) return null;
  const [l, g, u, b, a] = m[1].split('/');
  return `${l}${g}/${u}${b}/${String(a).padStart(2, '0')}`;
}

// A course's sections and SCORM activities, fetched once per app launch.
function loadCourse(id) {
  if (!courseData.has(id)) {
    const p = (async () => {
      const [contents, scorms] = await wsBatch([
        ['core_course_get_contents', { courseid: id }],
        ['mod_scorm_get_scorms_by_courses', { courseids: [id] }],
      ]);
      if (!contents || !scorms) throw new Error('Parla.cat');
      const byId = new Map(scorms.scorms.map((s) => [s.id, { scoid: s.launch, path: exercisePath(s.reference), name: s.name }]));
      return { contents, byId };
    })();
    courseData.set(id, p);
    p.catch(() => courseData.delete(id));
  }
  return courseData.get(id);
}

async function enrolled() {
  const d = await ws('core_course_get_enrolled_courses_by_timeline_classification', { classification: 'all' });
  return d.courses.filter((c) => c.id !== 1).sort((x, y) => x.id - y.id);
}

function units(course, data) {
  const out = [];
  for (const s of data.contents) {
    const first = s.modules.find((m) => m.modname === 'scorm' && data.byId.has(m.instance));
    if (!first) continue;
    out.push({
      label: s.name,
      title: textOf(s.summary, '.titol_unitat_curs'),
      description: textOf(s.summary, '.descripcio_unitat_curs'),
      a: first.instance,
      scoid: data.byId.get(first.instance).scoid,
    });
  }
  return { id: course.id, name: course.fullname, units: out };
}

async function courses() {
  const list = await enrolled();
  const all = await Promise.all(list.map(async (c) => units(c, await loadCourse(c.id))));
  return all.filter((c) => c.units.length);
}

async function course(id) {
  const c = (await enrolled()).find((x) => x.id === id);
  if (!c) throw new Error('Curs no trobat');
  return units(c, await loadCourse(id));
}

// The course and section holding SCORM activity `a`.
async function find(a) {
  for (const c of await enrolled()) {
    const data = await loadCourse(c.id);
    const section = data.contents.find((s) => s.modules.some((m) => m.modname === 'scorm' && m.instance === a));
    if (section) return { course: c, data, section };
  }
  throw new Error('Activitat no trobada');
}

async function unit(a) {
  const { course: c, data, section } = await find(a);
  const sections = [];
  let current = null;
  for (const m of section.modules) {
    if (m.modname === 'label') {
      current = { key: String(m.id), title: m.name.replace(/\s+/g, ' ').trim(), items: [] };
      sections.push(current);
      continue;
    }
    if (!current) {
      current = { key: 'top', title: '', items: [] };
      sections.push(current);
    }
    const sco = m.modname === 'scorm' ? data.byId.get(m.instance) : null;
    current.items.push(sco
      ? { key: String(m.id), title: m.name, done: false, kind: 'scorm', a: m.instance, scoid: sco.scoid, path: sco.path }
      : { key: String(m.id), title: m.name, done: false, kind: 'link', url: m.url || `${BASE}/course/view.php?id=${c.id}` });
  }
  const scorm = sections.flatMap((s) => s.items).filter((i) => i.kind === 'scorm');
  const counts = await wsBatch(scorm.map((i) => ['mod_scorm_get_scorm_attempt_count', { scormid: i.a, userid: account().userid, ignoremissingcompletion: true }]));
  scorm.forEach((i, k) => { i.done = (counts[k]?.attemptscount || 0) > 0; });
  return { title: `${c.fullname}: ${section.name}`, sections: sections.filter((s) => s.items.length) };
}

async function launch(a) {
  const { data } = await find(a);
  const s = data.byId.get(a);
  if (!s?.path) throw new Error('Activitat no trobada');
  return { title: s.name, path: s.path };
}

// ---------- Results ----------

// Like Parla.cat's player: a scored result goes to a fresh attempt unless the last one is unfinished
// (Parla.cat grades the first attempt); a practice activity is marked completed in the current attempt.
async function submit({ a, scoid, score, interaction }) {
  if (localStorage.getItem('noSubmit')) return { ok: true, attempt: 0 };
  const userid = account().userid;
  const [all, completed] = await wsBatch([
    ['mod_scorm_get_scorm_attempt_count', { scormid: a, userid }],
    ['mod_scorm_get_scorm_attempt_count', { scormid: a, userid, ignoremissingcompletion: true }],
  ]);
  if (!all || !completed) throw new Error('Parla.cat');
  const last = Math.max(1, all.attemptscount);
  const attempt = score != null && all.attemptscount > 0 && completed.attemptscount >= all.attemptscount ? last + 1 : last;
  const tracks = [{ element: 'cmi.core.lesson_status', value: 'completed' }];
  if (score != null) {
    tracks.push({ element: 'cmi.core.score.raw', value: String(Math.min(100, score)) });
    for (const [k, v] of Array.isArray(interaction) ? interaction : Object.entries(interaction || {})) {
      if (/^\w+$/.test(k)) tracks.push({ element: `cmi.interactions.0.${k.replace(/__/g, '.')}`, value: String(v) });
    }
  }
  tracks.push({ element: 'cmi.core.total_time', value: '00:01:00.00' });
  await ws('mod_scorm_insert_scorm_tracks', { scoid, attempt, tracks });
  return { ok: true, attempt };
}

// ---------- Voice ----------

export async function voice(text, wavBase64) {
  const hash = [...new TextEncoder().encode(text)].reduce((h, b) => Math.imul(h ^ b, 16777619) >>> 0, 2166136261);
  const up = await fetch(VOICE_UPLOAD, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ filename: `${hash.toString(16).padStart(8, '0')}-${Date.now()}`, wavBase64 }),
  }).then((r) => (r.ok ? r.json() : Promise.reject(new Error(`voice ${r.status}`))));
  if (!up.oriWav) throw new Error('voice upload');
  const xml = await fetch(`${VOICE_SCORE}?${new URLSearchParams({ audio: up.oriWav, frase: text })}`).then((r) => r.text());
  const value = parseFloat((/<Value>\s*([^<]+)</.exec(xml) || [])[1]);
  if (Number.isNaN(value)) throw new Error('voice score');
  return Math.round(value * 100);
}

// ---------- Read aloud ----------

// Pieces short enough for the speech endpoint, split at sentence, then clause, then word boundaries.
export function ttsUrls(text) {
  const out = [];
  const push = (piece) => {
    piece = piece.trim();
    if (!piece) return;
    if (out.length && out.at(-1).length + 1 + piece.length <= TTS_MAX) out[out.length - 1] += ` ${piece}`;
    else out.push(piece);
  };
  const split = (s, re) => s.split(re).filter(Boolean);
  for (const sentence of split(text, /(?<=[.!?…])\s+/)) {
    if (sentence.length <= TTS_MAX) { push(sentence); continue; }
    for (const clause of split(sentence, /(?<=[,;:])\s+/)) {
      if (clause.length <= TTS_MAX) { push(clause); continue; }
      let cur = '';
      for (const word of clause.split(/\s+/)) {
        if (cur && cur.length + 1 + word.length > TTS_MAX) { push(cur); cur = ''; }
        cur = cur ? `${cur} ${word}` : word.slice(0, TTS_MAX);
      }
      push(cur);
    }
  }
  return out.map((q) => `${TTS}?${new URLSearchParams({ ie: 'UTF-8', tl: 'ca', client: 'tw-ob', q })}`);
}

// ---------- Definitions (Viccionari) ----------

const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const clean = (s) => s.replace(/\s+/g, ' ').trim();

async function wikiPage(title) {
  const q = new URLSearchParams({ action: 'parse', page: title, prop: 'text', format: 'json', formatversion: '2', redirects: '1', origin: '*' });
  const d = await fetch(`${WIKI}?${q}`).then((r) => r.json());
  return d.parse ? new DOMParser().parseFromString(d.parse.text, 'text/html') : null;
}

// The Catalan part of a page: one entry per word class, with its headword and numbered senses.
// Senses that only point to another word ("Forma plural de …") give that word for a second lookup.
function catalanEntries(doc) {
  const out = [];
  const start = doc?.getElementById('Català')?.closest('.mw-heading') || doc?.getElementById('Català');
  if (!start) return out;
  let pos = '';
  let head = '';
  for (let el = start.nextElementSibling; el && !el.matches('.mw-heading2, h2'); el = el.nextElementSibling) {
    if (el.matches('.mw-heading3, .mw-heading4, h3, h4')) { pos = clean(el.querySelector('h3, h4')?.textContent || el.textContent); head = ''; continue; }
    if (el.matches('p') && el.querySelector('.headword')) { head = clean(el.textContent); continue; }
    if (!el.matches('ol') || !head) continue;
    const senses = [];
    const lemmas = [];
    for (const li of el.children) {
      if (li.tagName !== 'LI') continue;
      const copy = li.cloneNode(true);
      copy.querySelectorAll('dl, ul, ol, sup, .reference').forEach((x) => x.remove());
      const text = clean(copy.textContent);
      if (!text) continue;
      senses.push(text);
      const link = copy.querySelector('b.Latn a[href^="/wiki/"]');
      if (link && copy.querySelector(':scope > i')) lemmas.push(decodeURIComponent(link.getAttribute('href').slice(6).split('#')[0]).replace(/_/g, ' '));
    }
    if (senses.length) out.push({ head, pos, senses, lemmas });
  }
  return out;
}

const entryHtml = (e) => `<strong class="dict-head">${esc(e.head)}</strong> <em class="dict-pos">${esc(e.pos)}</em><br>${
  e.senses.map((s, i) => (e.senses.length > 1 ? `<b>${i + 1}</b> ${esc(s)}` : esc(s))).join('<br>')}`;

async function define(word) {
  let entries = catalanEntries(await wikiPage(word));
  if (!entries.length && word !== word.toLowerCase()) entries = catalanEntries(await wikiPage(word.toLowerCase()));
  const lemmas = [...new Set(entries.flatMap((e) => e.lemmas))].filter((l) => l !== word).slice(0, 2);
  const more = (await Promise.all(lemmas.map(async (l) => catalanEntries(await wikiPage(l)).filter((e) => !e.lemmas.length || e.senses.length > e.lemmas.length)))).flat();
  return { entries: [...entries, ...more].slice(0, MAX_ENTRIES + lemmas.length).map((e, i) => ({ id: String(i), html: entryHtml(e) })) };
}

// ---------- Dispatcher for the app's /api/... requests ----------

export async function call(url) {
  const u = new URL(url, location.href);
  const q = (k) => u.searchParams.get(k);
  switch (u.pathname.replace(/^.*\/api\//, '')) {
    case 'courses': return courses();
    case 'course': return course(Number(q('id')));
    case 'unit': return unit(Number(q('a')));
    case 'launch': return launch(Number(q('a')));
    case 'define': return define(q('w'));
    default: throw new Error(`unknown ${url}`);
  }
}

export { submit, define };

export const extUrl = (p) => `${RELAY}/parla.cat/parlacatfront/external/${p}`;
