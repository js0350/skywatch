// SkyWatch personal relay — a free Cloudflare Worker. For one person's own, non-commercial use.
//
//   GET /?url=<https url>          JSON relay with CORS for the flight/photo APIs (allow-listed hosts only)
//   GET /atc/feeds?icao=KJFK        the LiveATC feeds listed for an airport: [{mount, name}]  (cached 12 h)
//   GET /atc/stream/<mount>         relays a LiveATC audio stream over HTTPS so the app can play it
//   GET /history?icao24=7cad43      the aircraft's flights since yesterday (UTC) from OpenSky (needs OS_ID + OS_SECRET secrets)
//
// Every request must carry ?k=<KEY>. Until the KEY secret is set, every request is refused.
// Deploy:  npx wrangler deploy        (uses wrangler.toml)   then   npx wrangler secret put KEY
const ALLOWED = ['api.airplanes.live', 'api.adsb.lol', 'api.adsbdb.com', 'api.planespotters.net'];
const UA = 'SkyWatch-personal/1.0';
const CORS = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Methods': 'GET, OPTIONS' };

const json = (o, status = 200, extra = {}) =>
  new Response(JSON.stringify(o), { status, headers: { ...CORS, 'Content-Type': 'application/json', ...extra } });

export default {
  async fetch(req, env, ctx) {
    if (req.method === 'OPTIONS') return new Response(null, { headers: CORS });
    const u = new URL(req.url);
    if (!env.KEY || u.searchParams.get('k') !== env.KEY) return json({ error: 'bad key' }, 401);

    if (u.pathname === '/history') return history(u.searchParams.get('icao24'), env);
    if (u.pathname === '/atc/feeds') return feeds(u.searchParams.get('icao'), ctx);
    const m = u.pathname.match(/^\/atc\/stream\/([a-z0-9_]{3,40})$/i);
    if (m) return stream(m[1].toLowerCase(), req);
    return relay(u.searchParams.get('url'));
  }
};

async function relay(target) {
  let t; try { t = new URL(target); } catch { return json({ error: 'bad url' }, 400); }
  if (t.protocol !== 'https:' || !ALLOWED.includes(t.hostname)) return json({ error: 'host not allowed' }, 403);
  const r = await fetch(t, { headers: { 'User-Agent': UA, Accept: 'application/json' }, cf: { cacheTtl: 2 } });
  const h = new Headers(r.headers); for (const [k, v] of Object.entries(CORS)) h.set(k, v);
  return new Response(r.body, { status: r.status, headers: h });
}

// Reads LiveATC's public search page for one airport and pulls out the feed names and mount ids.
async function feeds(icao, ctx) {
  if (!/^[a-z0-9]{3,4}$/i.test(icao || '')) return json({ error: 'bad icao' }, 400);
  icao = icao.toUpperCase();
  const cache = caches.default, key = new Request('https://skywatch.cache/feeds/' + icao);
  const hit = await cache.match(key); if (hit) return hit;
  const r = await fetch('https://www.liveatc.net/search/?icao=' + icao, { headers: { 'User-Agent': UA } });
  if (!r.ok) return json({ error: 'liveatc ' + r.status, feeds: [] }, 502);
  const html = await r.text();
  const out = [], seen = new Set();
  const re = /(?:hlisten\.php\?mount=|\/play\/)([a-z0-9_]+)/gi;
  let x;
  while ((x = re.exec(html))) {
    const mount = x[1].toLowerCase();
    if (seen.has(mount)) continue; seen.add(mount);
    // the feed title is the nearest bold/heading text before the link
    const before = html.slice(Math.max(0, x.index - 1500), x.index);
    const t = [...before.matchAll(/<(?:strong|b|h\d)[^>]*>([^<]{3,80})<\/(?:strong|b|h\d)>/gi)].pop();
    const name = t ? t[1].replace(/&amp;/g, '&').replace(/\s+/g, ' ').trim() : mount;
    out.push({ mount, name });
  }
  const res = json({ icao, feeds: out }, 200, { 'Cache-Control': 'public, max-age=43200' });
  ctx.waitUntil(cache.put(key, res.clone()));
  return res;
}

// Finds the stream server from the feed's .pls file and passes the audio straight through.
async function stream(mount, req) {
  let src = 'http://d.liveatc.net/' + mount;
  try {
    const pls = await (await fetch(`https://www.liveatc.net/play/${mount}.pls`, { headers: { 'User-Agent': UA } })).text();
    const f = pls.match(/^File1=(\S+)/m); if (f) src = f[1];
  } catch { /* use default */ }
  // give up after 8 s without a response, so the app can fall back to "Open on LiveATC"
  const ctl = new AbortController(), t = setTimeout(() => ctl.abort(), 8000);
  req.signal?.addEventListener('abort', () => ctl.abort());
  let r;
  try { r = await fetch(src, { headers: { 'User-Agent': UA, 'Icy-MetaData': '0' }, signal: ctl.signal }); }
  catch { return json({ error: 'stream unreachable' }, 502); }
  finally { clearTimeout(t); }
  if (!r.ok || !r.body) return json({ error: 'stream offline (' + r.status + ')' }, 502);
  return new Response(r.body, { headers: { ...CORS, 'Content-Type': r.headers.get('Content-Type') || 'audio/mpeg', 'Cache-Control': 'no-store' } });
}

// OpenSky flight history (yesterday + today, UTC). Uses an OpenSky API client (free account) stored as the OS_ID / OS_SECRET secrets.
let osToken = null, osTokenExp = 0;
async function history(hex, env) {
  if (!env.OS_ID || !env.OS_SECRET) return json({ error: 'not set up' });
  if (!/^[0-9a-f]{6}$/i.test(hex || '')) return json({ error: 'bad icao24' }, 400);
  // NOTE (Dec 2026): OpenSky currently refuses connections from Cloudflare, so this returns an error from here.
  if (!osToken || Date.now() > osTokenExp) {
    const t = await fetch('https://auth.opensky-network.org/auth/realms/opensky-network/protocol/openid-connect/token', {
      method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ grant_type: 'client_credentials', client_id: env.OS_ID, client_secret: env.OS_SECRET }) });
    if (!t.ok) return json({ error: 'opensky login ' + t.status }, 502);
    const j = await t.json(); osToken = j.access_token; osTokenExp = Date.now() + ((j.expires_in || 1800) - 60) * 1000;
  }
  const end = Math.floor(Date.now() / 1000), begin = (Math.floor(end / 86400) - 1) * 86400;   // OpenSky allows 2 calendar days (UTC)
  const r = await fetch(`https://opensky-network.org/api/flights/aircraft?icao24=${hex.toLowerCase()}&begin=${begin}&end=${end}`,
    { headers: { Authorization: 'Bearer ' + osToken }, cf: { cacheTtl: 600 } });
  if (r.status === 404) return json({ flights: [] }, 200, { 'Cache-Control': 'public, max-age=600' });
  if (!r.ok) return json({ error: 'opensky ' + r.status }, 502);
  const flights = (await r.json()).map(f => ({ callsign: f.callsign, firstSeen: f.firstSeen, lastSeen: f.lastSeen,
    estDepartureAirport: f.estDepartureAirport, estArrivalAirport: f.estArrivalAirport }));
  return json({ flights }, 200, { 'Cache-Control': 'public, max-age=600' });
}
