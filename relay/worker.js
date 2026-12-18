// Fetches files for the apps on gay-slop.github.io from sites that don't allow cross-site requests.
// Only addresses starting with an entry of ALLOW are fetched, only with GET, and only file types the
// entry lists. Request: https://<this worker>/<address without https://>

const ORIGINS = ['https://gay-slop.github.io', 'http://localhost:8800', 'http://127.0.0.1:8800'];

const ALLOW = [
  // Parla.cat's public exercise files (parlacat app).
  { prefix: 'parla.cat/parlacatfront/external/', types: { json: 'application/json', vtt: 'text/vtt; charset=utf-8' } },
];

const MAX_AGE = 86400;

export default {
  async fetch(request, env, ctx) {
    const origin = request.headers.get('Origin') || '';
    const cors = {
      'Access-Control-Allow-Origin': ORIGINS.includes(origin) ? origin : ORIGINS[0],
      'Access-Control-Allow-Methods': 'GET',
      Vary: 'Origin',
    };
    if (request.method === 'OPTIONS') return new Response(null, { headers: cors });
    const fail = (status) => new Response(null, { status, headers: cors });
    if (request.method !== 'GET') return fail(405);

    const target = new URL(request.url).pathname.slice(1);
    if (target.split('/').some((p) => p === '..' || p === '.')) return fail(404);
    const rule = ALLOW.find((r) => target.startsWith(r.prefix));
    const type = rule?.types[target.split('.').pop()];
    if (!type) return fail(404);

    const key = new Request(`https://relay.cache/${target}`);
    let resp = await caches.default.match(key);
    if (!resp) {
      let r;
      try { r = await fetch(`https://${target}`); } catch { return fail(502); }
      resp = new Response(r.body, { status: r.status, headers: { 'Cache-Control': `public, max-age=${MAX_AGE}` } });
      if (r.ok) ctx.waitUntil(caches.default.put(key, resp.clone()));
    }
    return new Response(resp.body, { status: resp.status, headers: { ...cors, 'Content-Type': type, 'Cache-Control': `public, max-age=${MAX_AGE}` } });
  },
};
