const ORIGINS = ['https://gay-slop.github.io', 'http://localhost:8800', 'http://127.0.0.1:8800'];
const EXT = 'https://parla.cat/parlacatfront/external/';
const TYPES = { json: 'application/json', vtt: 'text/vtt; charset=utf-8' };

export default {
  async fetch(request, env, ctx) {
    const origin = request.headers.get('Origin') || '';
    const cors = {
      'Access-Control-Allow-Origin': ORIGINS.includes(origin) ? origin : ORIGINS[0],
      'Access-Control-Allow-Methods': 'GET',
      'Access-Control-Allow-Headers': 'Content-Type',
      Vary: 'Origin',
    };
    if (request.method === 'OPTIONS') return new Response(null, { headers: cors });
    const url = new URL(request.url);
    try {
      if (request.method === 'GET' && url.pathname.startsWith('/ext/')) return await ext(url, cors, ctx);
    } catch {
      return new Response(null, { status: 502, headers: cors });
    }
    return new Response(null, { status: 404, headers: cors });
  },
};

async function cached(key, ctx, load) {
  const cache = caches.default;
  const hit = await cache.match(key);
  if (hit) return hit;
  const resp = await load();
  if (resp.ok) ctx.waitUntil(cache.put(key, resp.clone()));
  return resp;
}

function reply(resp, type, cors) {
  return new Response(resp.body, { status: resp.status, headers: { ...cors, 'Content-Type': type, 'Cache-Control': 'public, max-age=86400' } });
}

async function ext(url, cors, ctx) {
  const path = url.pathname.slice('/ext/'.length);
  const type = TYPES[path.split('.').pop()];
  if (!type || !/^[\w-]+(\/[\w-]+)*\.\w+$/.test(path)) return new Response(null, { status: 404, headers: cors });
  const key = new Request(`https://relay.cache/ext/${path}`);
  const resp = await cached(key, ctx, async () => {
    const r = await fetch(EXT + path);
    return new Response(r.body, { status: r.status, headers: { 'Cache-Control': 'public, max-age=86400' } });
  });
  return reply(resp, type, cors);
}
