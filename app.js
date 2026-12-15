{
'use strict';

/* ---------- storage helpers ---------- */
const store = {
  get(k, d) { try { const v = localStorage.getItem('sw.' + k); return v == null ? d : JSON.parse(v); } catch { return d; } },
  set(k, v) { try { localStorage.setItem('sw.' + k, JSON.stringify(v)); } catch {} }
};
const settings = Object.assign({ source: 'adsblol', proxy: '', key: '', rate: 5000 }, store.get('settings', {}));
let feeds = store.get('feeds', {});   // { ICAO: [{label,url}] }

// one-tap setup link: …/#setup=<base64 of {"u":relay url,"k":key}>, saved to this device then removed from the address bar
// The #setup part is left in the address on purpose: iPhone Home Screen apps don't share Safari's storage,
// so "Add to Home Screen" must save the full link for the installed app to know your relay.
function applySetup(text) {
  const m = /#setup=([A-Za-z0-9+/=_-]+)/.exec(text || ''); if (!m) return false;
  try {
    const c = JSON.parse(atob(m[1].replace(/-/g, '+').replace(/_/g, '/')));
    if (!/^https:\/\//.test(c.u)) return false;
    settings.proxy = c.u; settings.key = String(c.k || '');
    if (settings.source === 'airplanes') settings.source = 'adsblol';   // airplanes.live refuses relayed requests
    store.set('settings', settings); return true;
  } catch { return false; }   // ignore a broken link
}
applySetup(location.hash);

const $ = id => document.getElementById(id);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const NM = 1852, toRad = d => d * Math.PI / 180, toDeg = r => r * 180 / Math.PI;
function distNm(a, b, c, d) {
  const p1 = toRad(a), p2 = toRad(c), dp = p2 - p1, dl = toRad(d - b);
  const h = Math.sin(dp / 2) ** 2 + Math.cos(p1) * Math.cos(p2) * Math.sin(dl / 2) ** 2;
  return 2 * 6371000 * Math.asin(Math.sqrt(h)) / NM;
}
function project(lat, lon, brg, nm) {
  const d = nm * NM / 6371000, t = toRad(brg), p1 = toRad(lat), l1 = toRad(lon);
  const p2 = Math.asin(Math.sin(p1) * Math.cos(d) + Math.cos(p1) * Math.sin(d) * Math.cos(t));
  const l2 = l1 + Math.atan2(Math.sin(t) * Math.sin(d) * Math.cos(p1), Math.cos(d) - Math.sin(p1) * Math.sin(p2));
  return [toDeg(p2), ((toDeg(l2) + 540) % 360) - 180];
}
function greatCircle(a, b, n = 64) {
  const [p1, l1, p2, l2] = [a[0], a[1], b[0], b[1]].map(toRad);
  const d = 2 * Math.asin(Math.sqrt(Math.sin((p2 - p1) / 2) ** 2 + Math.cos(p1) * Math.cos(p2) * Math.sin((l2 - l1) / 2) ** 2));
  if (d === 0) return [a, b];
  const pts = [];
  for (let i = 0; i <= n; i++) {
    const f = i / n, A = Math.sin((1 - f) * d) / Math.sin(d), B = Math.sin(f * d) / Math.sin(d);
    const x = A * Math.cos(p1) * Math.cos(l1) + B * Math.cos(p2) * Math.cos(l2);
    const y = A * Math.cos(p1) * Math.sin(l1) + B * Math.cos(p2) * Math.sin(l2);
    const z = A * Math.sin(p1) + B * Math.sin(p2);
    pts.push([toDeg(Math.atan2(z, Math.hypot(x, y))), toDeg(Math.atan2(y, x))]);
  }
  for (let i = 1; i < pts.length; i++) {   // unwrap across the antimeridian
    while (pts[i][1] - pts[i - 1][1] > 180) pts[i][1] -= 360;
    while (pts[i][1] - pts[i - 1][1] < -180) pts[i][1] += 360;
  }
  return pts;
}
// settings.proxy = your SkyWatch relay (worker/proxy.js); settings.key = its private key
const srv = path => settings.proxy.replace(/\/$/, '') + path + (path.includes('?') ? '&' : '?') + 'k=' + encodeURIComponent(settings.key || '');
const viaProxy = u => settings.proxy ? srv('/?url=' + encodeURIComponent(u)) : u;
async function getJSON(u, ms = 10000) {
  const ctl = new AbortController(), t = setTimeout(() => ctl.abort(), ms);
  try {
    const r = await fetch(viaProxy(u), { signal: ctl.signal });
    if (!r.ok) throw new Error('HTTP ' + r.status);
    return await r.json();
  } finally { clearTimeout(t); }
}

/* ---------- map ---------- */
const saved = store.get('view', null);
const map = L.map('map', { worldCopyJump: true, zoomControl: false, attributionControl: true })
  .setView(saved ? [saved.lat, saved.lon] : [40.64, -73.78], saved ? saved.z : 9);
const BASE = {
  dark: { name: 'Dark', layers: [
    ['https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Dark_Gray_Base/MapServer/tile/{z}/{y}/{x}', { maxZoom: 19, maxNativeZoom: 16, attribution: 'Map &copy; Esri, HERE, Garmin, &copy; OpenStreetMap' }],
    ['https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Dark_Gray_Reference/MapServer/tile/{z}/{y}/{x}', { maxZoom: 19, maxNativeZoom: 16 }]] },
  streets: { name: 'Streets', layers: [['https://server.arcgisonline.com/ArcGIS/rest/services/World_Street_Map/MapServer/tile/{z}/{y}/{x}', { maxZoom: 19, maxNativeZoom: 18, attribution: 'Map &copy; Esri, HERE, Garmin, &copy; OpenStreetMap' }]] },
  satellite: { name: 'Satellite', layers: [
    ['https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}', { maxZoom: 19, maxNativeZoom: 18, attribution: 'Imagery &copy; Esri, Maxar, Earthstar Geographics' }],
    ['https://server.arcgisonline.com/ArcGIS/rest/services/Reference/World_Transportation/MapServer/tile/{z}/{y}/{x}', { maxZoom: 19, maxNativeZoom: 18, minZoom: 6, opacity: 0.8 }],
    ['https://server.arcgisonline.com/ArcGIS/rest/services/Reference/World_Boundaries_and_Places/MapServer/tile/{z}/{y}/{x}', { maxZoom: 19, maxNativeZoom: 18 }]] }
};
let baseKey = store.get('base2', 'satellite'), baseLayers = [];   // 'base2': satellite became the default
function setBase(k) {
  baseLayers.forEach(l => map.removeLayer(l));
  baseKey = BASE[k] ? k : 'dark';
  baseLayers = BASE[baseKey].layers.map(([u, o]) => L.tileLayer(u, o).addTo(map));
  [...baseLayers].reverse().forEach(l => l.bringToBack());   // keep labels on top of imagery
  store.set('base2', baseKey);
}
setBase(baseKey);
map.attributionControl.addAttribution('Flights: ' + (settings.source === 'adsblol' ? 'adsb.lol (ODbL)' : settings.source === 'demo' ? 'demo' : 'airplanes.live') + ' | Airports: OurAirports | Airlines: OpenFlights (ODbL), logos: avs.io');
document.getElementById('btn-base').onclick = () => {
  const ks = Object.keys(BASE), next = ks[(ks.indexOf(baseKey) + 1) % ks.length];
  setBase(next); $('src').textContent = 'Map: ' + BASE[next].name;
};
const routeLayer = L.layerGroup().addTo(map);
const apLayer = L.layerGroup().addTo(map);
const acLayer = L.layerGroup().addTo(map);

/* ---------- airports ---------- */
// row: [ident, iata, name, lat, lon, size(2 large,1 medium), elev, city, country, freqs[[type,desc,mhz]]]
let airports = [];
const apByIdent = new Map();
let AIRLINE_CODES = {};
fetch('airlines.json').then(r => r.json()).then(t => { AIRLINE_CODES = t; for (const p of planes.values()) p.m.setIcon(acIcon(p.d, selected === p.d.hex)); }).catch(() => {});
const airlineOf = d => { const m = /^([A-Z]{3})\d/.exec(callsign(d)); return m && AIRLINE_CODES[m[1]]; };

fetch('airports.json').then(r => r.json()).then(rows => {
  airports = rows.map(r => ({ id: r[0], iata: r[1], name: r[2], lat: r[3], lon: r[4], size: r[5], elev: r[6], city: r[7], cc: r[8], freqs: r[9] }));
  airports.forEach(a => apByIdent.set(a.id, a));
  drawAirports();
}).catch(() => setStatus(null, 'Airport list failed to load'));

let showAirports = true;
function drawAirports() {
  apLayer.clearLayers();
  if (!showAirports) return;
  const z = map.getZoom(), b = map.getBounds().pad(0.1);
  const min = z >= 7 ? 1 : z >= 4 ? 2 : 3;
  let n = 0;
  for (const a of airports) {
    if (a.size < min || !b.contains([a.lat, a.lon])) continue;
    if (++n > 400) break;
    const icon = L.divIcon({
      className: '', iconSize: [18, 18], iconAnchor: [9, 9],
      html: `<div class="ap${a.size === 2 ? ' big' : ''}"></div>${z >= 6 ? `<div class="ap-lbl">${esc(a.iata || a.id)}</div>` : ''}`
    });
    L.marker([a.lat, a.lon], { icon, zIndexOffset: -1000, keyboard: false }).on('click', () => openAirport(a)).addTo(apLayer);
  }
}
$('btn-airports').onclick = e => {
  showAirports = !showAirports;
  e.currentTarget.classList.toggle('on', showAirports);
  e.currentTarget.setAttribute('aria-pressed', showAirports);
  drawAirports();
};

/* ---------- aircraft ---------- */
const PLANE = '<svg viewBox="0 0 24 24"><path d="M12 1.5c.9 0 1.4 1 1.4 2.2v5.4l8 4.8v2.2l-8-2.5v4.6l2.3 1.8v1.7L12 20.6l-3.7 1.1V20l2.3-1.8v-4.6l-8 2.5v-2.2l8-4.8V3.7c0-1.2.5-2.2 1.4-2.2z"/></svg>';
const planes = new Map(); // hex -> {d, m, t (fix time), trail: []}
let selected = null, trailLine = null;

const altFt = d => d.alt_baro === 'ground' ? 0 : (typeof d.alt_baro === 'number' ? d.alt_baro : (d.alt_geom ?? null));
const onGround = d => d.alt_baro === 'ground';
const callsign = d => (d.flight || '').trim();
const isEmg = d => ['7500', '7600', '7700'].includes(d.squawk) || (d.emergency && d.emergency !== 'none');

function acIcon(d, sel) {
  const cls = 'ac' + (onGround(d) ? ' gnd' : '') + (isEmg(d) ? ' emg' : '') + (sel ? ' sel' : '');
  const z = map.getZoom(), al = (z >= 6 || sel) && airlineOf(d);
  const logo = al ? `<img class="ac-logo" alt="" src="https://pics.avs.io/120/40/${encodeURIComponent(al[0])}.png" onerror="this.remove()">` : '';
  const lbl = z >= 9 || sel ? `<div class="ac-lbl">${esc(callsign(d) || d.r || d.hex)}</div>` : '';
  return L.divIcon({ className: '', iconSize: [28, 28], iconAnchor: [14, 14],
    html: `<div class="${cls}" style="transform:rotate(${Math.round(d.track ?? d.true_heading ?? 0)}deg)">${PLANE}</div>${logo}${lbl}` });
}

function setIconIfChanged(m, icon) { if (m.options.icon?.options.html !== icon.options.html) m.setIcon(icon); }

function ingest(list) {
  const now = Date.now(), seen = new Set();
  for (const d of list) {
    if (d.lat == null || d.lon == null || !d.hex) continue;
    seen.add(d.hex);
    let p = planes.get(d.hex);
    if (!p) {
      p = { d, t: now, trail: [] };
      p.m = L.marker([d.lat, d.lon], { icon: acIcon(d, false) }).on('click', () => selectPlane(d.hex)).addTo(acLayer);
      planes.set(d.hex, p);
    } else {
      p.d = Object.assign(p.d, d); p.t = now;
      setIconIfChanged(p.m, acIcon(p.d, selected === d.hex));
    }
    p.lat = d.lat; p.lon = d.lon;
    p.m.setLatLng([d.lat, d.lon]);
    const last = p.trail[p.trail.length - 1];
    if (!last || last[0] !== d.lat || last[1] !== d.lon) { p.trail.push([d.lat, d.lon]); if (p.trail.length > 300) p.trail.shift(); }
  }
  for (const [hex, p] of planes) {
    if (!seen.has(hex) && now - p.t > 45000 && hex !== selected) { acLayer.removeLayer(p.m); planes.delete(hex); }
  }
  if (selected && planes.has(selected)) { updatePlaneStats(); drawTrail(); }
}

// smooth motion between polls: dead-reckon from ground speed + track
setInterval(() => {
  const now = Date.now();
  for (const p of planes.values()) {
    const d = p.d;
    if (!d.gs || d.track == null || onGround(d) && d.gs < 5) continue;
    const dt = (now - p.t) / 3600000;
    if (dt > 0.02) continue;
    const [la, lo] = project(p.lat, p.lon, d.track, d.gs * dt);
    p.m.setLatLng([la, lo]);
  }
}, 1000);

/* ---------- data sources ---------- */
function queryCircle() {
  const c = map.getCenter(), b = map.getBounds();
  const r = Math.min(250, Math.ceil(distNm(c.lat, c.lng, b.getNorth(), b.getEast())));
  return { lat: +c.lat.toFixed(3), lon: +c.wrap().lng.toFixed(3), r: Math.max(r, 5), capped: r >= 250 };
}
async function poll() {
  const q = queryCircle();
  try {
    let list;
    if (settings.source === 'demo') list = demoTick(q);
    else if (settings.source === 'adsblol') list = (await getJSON(`https://api.adsb.lol/v2/lat/${q.lat}/lon/${q.lon}/dist/${q.r}`)).ac || [];
    else list = (await getJSON(`https://api.airplanes.live/v2/point/${q.lat}/${q.lon}/${q.r}`)).ac || [];
    ingest(list);
    setStatus(`${planes.size} aircraft${q.capped ? ' · zoom in to see more' : ''}`);
  } catch (e) {
    setStatus(null, settings.proxy || settings.source === 'demo'
      ? `Flight data unavailable (${e.message || 'network'}). Try another source in Settings.`
      : 'Live flights need your relay: open your one-tap setup link once in this browser (or add the relay in Settings).');
  }
}
let pollTimer;
function startPolling() { clearInterval(pollTimer); poll(); pollTimer = setInterval(poll, settings.rate); }
function setStatus(ok, err) {
  $('count').innerHTML = err ? `<span class="err">${esc(err)}</span>` : esc(ok);
  $('src').textContent = settings.source === 'demo' ? 'Demo traffic' : '';
}

/* demo traffic, so the app is usable offline and for testing */
const demo = { ac: [], center: null };
const AIRLINES = ['DAL', 'UAL', 'AAL', 'BAW', 'DLH', 'AFR', 'KLM', 'UAE', 'QFA', 'SWA', 'JBU', 'RYR', 'EZY', 'ACA'];
const TYPES = ['B738', 'A320', 'A21N', 'B77W', 'B789', 'A359', 'E175', 'CRJ9', 'A388', 'B39M'];
function demoTick(q) {
  if (!airports.length) return [];
  if (!demo.center || distNm(demo.center[0], demo.center[1], q.lat, q.lon) > q.r) {
    demo.center = [q.lat, q.lon];
    const near = airports.filter(a => a.size === 2 && distNm(q.lat, q.lon, a.lat, a.lon) < 300);
    demo.ac = Array.from({ length: 45 }, (_, i) => {
      const ap = near.length ? near[i % near.length] : null;
      const low = ap && i % 3 === 0;
      const base = low ? [ap.lat, ap.lon] : [q.lat, q.lon];
      const [lat, lon] = project(base[0], base[1], Math.random() * 360, low ? 3 + Math.random() * 30 : Math.random() * q.r);
      const al = low ? Math.round(500 + Math.random() * 9000) : Math.round(18000 + Math.random() * 21000);
      const o = near[Math.floor(Math.random() * near.length)], dst = near[Math.floor(Math.random() * near.length)];
      return { hex: 'de' + (1000 + i).toString(16), flight: AIRLINES[i % AIRLINES.length] + (100 + i * 37 % 900), r: 'N' + (200 + i) + 'DM', t: TYPES[i % TYPES.length],
        lat, lon, alt_baro: i === 7 ? 'ground' : al, gs: i === 7 ? 12 : low ? 160 + Math.random() * 90 : 420 + Math.random() * 80,
        track: Math.random() * 360, baro_rate: low ? -800 : 0, squawk: i === 13 ? '7700' : String(1000 + Math.floor(Math.random() * 6000)).replace(/[89]/g, '4'),
        demoRoute: o && dst && o !== dst ? [o, dst] : null };
    });
  }
  for (const a of demo.ac) {
    [a.lat, a.lon] = project(a.lat, a.lon, a.track, a.gs * settings.rate / 3600000);
    if (Math.random() < 0.05) a.track = (a.track + (Math.random() - .5) * 30 + 360) % 360;
  }
  return demo.ac.map(a => ({ ...a }));
}

/* ---------- who is it talking to? ---------- */
const FREQ_KIND = {
  GND: /^(GND|CLD|DEL|CLNC|RMP|RAMP|APRON|GRD|GRND)|GROUND|DELIVERY|CLEARANCE/i,
  TWR: /^(TWR|CTAF|AFIS|TOWER)|TOWER/i,
  APP: /^(APP|DEP|A\/D|APCH|DIR|RDR|TMA|TRACON)|APPROACH|DEPARTURE|RADAR|DIRECTOR/i,
  CTR: /^(CTR|CNTR|ACC|FIS)|CENTER|CENTRE|CONTROL/i
};
const KIND_NAME = { GND: 'Ground / Delivery', TWR: 'Tower', APP: 'Approach / Departure', CTR: 'Area control (Center)' };
const kindOf = f => Object.keys(FREQ_KIND).find(k => FREQ_KIND[k].test(f[0]) || FREQ_KIND[k].test(f[1])) || null;

function guessController(d) {
  const lat = d.lat, lon = d.lon, alt = altFt(d) ?? 35000;
  let best = null, bd = 1e9;
  for (const a of airports) {
    if (!a.freqs.length) continue;
    if (Math.abs(a.lat - lat) > 1.2) continue;
    const dn = distNm(lat, lon, a.lat, a.lon) * (a.size === 2 ? 0.7 : 1);   // favour big airports
    if (dn < bd) { bd = dn; best = a; }
  }
  if (!best) return null;
  const dist = distNm(lat, lon, best.lat, best.lon), agl = alt - (best.elev || 0);
  let kind, why;
  if (onGround(d) || (agl < 200 && dist < 4)) { kind = (d.gs || 0) > 40 ? 'TWR' : 'GND'; why = (d.gs || 0) > 40 ? 'On the runway' : 'Taxiing on the ground'; }
  else if (dist < 10 && agl < 3500) { kind = 'TWR'; why = `Low (${Math.round(agl)} ft) and ${dist.toFixed(0)} nm from the field`; }
  else if (dist < 50 && alt < 18000) { kind = 'APP'; why = `${(d.baro_rate ?? 0) < -300 ? 'Descending' : (d.baro_rate ?? 0) > 300 ? 'Climbing' : 'Level'} at ${Math.round(alt).toLocaleString()} ft, ${dist.toFixed(0)} nm out`; }
  else { kind = 'CTR'; why = `Cruising at ${Math.round(alt).toLocaleString()} ft — en route`; }
  let freqs = best.freqs.filter(f => kindOf(f) === kind);
  if (kind === 'GND' && !freqs.length) freqs = best.freqs.filter(f => kindOf(f) === 'TWR');
  return { kind, airport: best, freqs, why, dist };
}

/* ---------- plane sheet ---------- */
const SQUAWK = { '7500': 'Hijack', '7600': 'Radio failure', '7700': 'Emergency', '1200': 'VFR (Americas)', '7000': 'VFR (Europe)', '2000': 'No code assigned', '1000': 'Mode S conspicuity', '0000': 'Not set' };
const routeCache = new Map(), acCache = new Map();

async function selectPlane(hex) {
  const prev = selected; selected = hex; shownAirport = null;
  if (prev && planes.has(prev)) planes.get(prev).m.setIcon(acIcon(planes.get(prev).d, false));
  const p = planes.get(hex); if (!p) return;
  p.m.setIcon(acIcon(p.d, true));
  routeLayer.clearLayers(); trailLine = null;
  const d = p.d, cs = callsign(d);
  openSheet(`
    <div class="hd"><h2>${esc(cs || d.r || d.hex.toUpperCase())}</h2><p id="pl-airline">${esc([d.r, d.desc || d.t].filter(Boolean).join(' · '))}</p></div>
    <figure class="pic" id="pl-pic"><div class="ph-box">${d.demoRoute ? 'Photos load in the live app' : 'Finding photo…'}</div></figure>
    <div id="pl-route"></div>
    <div id="pl-talk"></div>
    <div class="grid" id="pl-stats"></div>
    <div id="pl-info"></div>
    <div id="pl-hist"></div>
    <div id="pl-tags"></div>`);
  updatePlaneStats(); drawTrail(); renderInfo(d, null); loadHistory(hex);

  // route
  if (d.demoRoute) showRoute(d.demoRoute.map(a => ({ iata: a.iata, icao: a.id, name: a.name, city: a.city, lat: a.lat, lon: a.lon })), 'Demo route');
  else if (cs) {
    try {
      if (!routeCache.has(cs)) routeCache.set(cs, getJSON('https://api.adsbdb.com/v0/callsign/' + encodeURIComponent(cs)).catch(() => null));
      const r = (await routeCache.get(cs))?.response?.flightroute;
      if (selected !== hex) return;
      if (r) {
        const ap = x => x && { iata: x.iata_code, icao: x.icao_code, name: x.name, city: x.municipality, lat: x.latitude, lon: x.longitude };
        showRoute([ap(r.origin), ap(r.midpoint), ap(r.destination)].filter(Boolean), r.airline?.name);
      } else $('pl-route').innerHTML = '<p class="note">Route not known for this callsign.</p>';
    } catch { /* ignore */ }
  }
  // aircraft details + photo (Planespotters by hex, then by registration, then adsbdb)
  if (d.demoRoute) return;
  const psJob = findPhoto(hex, d.r);
  if (!acCache.has(hex)) acCache.set(hex, getJSON('https://api.adsbdb.com/v0/aircraft/' + hex).catch(() => null));
  const a = (await acCache.get(hex))?.response?.aircraft;
  if (selected !== hex) return;
  if (a) $('pl-airline').textContent = [a.registration, [a.manufacturer, a.type].filter(Boolean).join(' '), a.registered_owner].filter(Boolean).join(' · ');
  renderInfo(d, a);
  const reg = d.r || a?.registration;
  let pic = await psJob;
  if (!pic && reg && !d.r) pic = await findPhoto(hex + ':reg', reg, true);
  if (!pic && a && /^https:\/\//.test(a.url_photo || a.url_photo_thumbnail || ''))
    pic = { src: a.url_photo || a.url_photo_thumbnail, by: '', from: 'airport-data.com', link: '' };
  renderPhoto(hex, pic, reg);
}

/* ---------- aircraft details: airline, model, owner, age ---------- */
let AGES = null;   // { "7c": { "ad43": 119 } }  = built 1900 + n  (OpenSky aircraft register, Nov 2024)
const agesJob = () => AGES ? Promise.resolve(AGES) : fetch('aircraft-age.json').then(r => r.json()).then(t => (AGES = t)).catch(() => (AGES = {}));
async function renderInfo(d, a) {
  const hex = d.hex, al = airlineOf(d), ages = await agesJob();
  if (selected !== hex || !$('pl-info')) return;
  const n = ages[hex.slice(0, 2)]?.[hex.slice(2)], built = n != null ? 1900 + n : null;
  const age = built ? new Date().getFullYear() - built : null;
  const rows = [
    ['Airline', al?.[1]],
    ['Aircraft', a ? [a.manufacturer, a.type].filter(Boolean).join(' ') : d.desc],
    ['Registration', a?.registration || d.r],
    ['Owner', a?.registered_owner],
    ['Country', a?.registered_owner_country_name],
    ['Built', built ? `${built} · ${age < 1 ? 'under 1 year' : age + (age === 1 ? ' year' : ' years')} old` : null]
  ].filter(r => r[1]);
  $('pl-info').innerHTML = rows.length ? `<h3>Aircraft</h3><dl class="info">${rows.map(([k, v]) => `<dt>${k}</dt><dd>${esc(v)}</dd>`).join('')}</dl>` : '';
}

/* ---------- recent flights, last 2 days (OpenSky, through your relay; OpenSky adds flights overnight) ---------- */
const histCache = new Map();
async function loadHistory(hex) {
  const el = () => $('pl-hist');
  if (!settings.proxy || hex.startsWith('de')) return;
  if (!histCache.has(hex)) histCache.set(hex, fetch(srv('/history?icao24=' + hex)).then(r => r.ok ? r.json() : r.json().then(j => Promise.reject(j))).catch(e => ({ error: e?.error || 'unavailable' })));
  const j = await histCache.get(hex);
  if (selected !== hex || !el()) return;
  if (j.error === 'not set up') { el().innerHTML = ''; histCache.delete(hex); return; }
  if (j.error) { el().innerHTML = ''; return; }   // hide quietly if the flight log can't be reached
  const code = icao => { const ap = icao && apByIdent.get(icao); return ap ? (ap.iata || ap.id) : (icao || '?'); };
  const t = s => s ? new Date(s * 1000).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : '—';
  const fl = (j.flights || []).sort((x, y) => y.firstSeen - x.firstSeen);
  el().innerHTML = '<h3>Recent flights</h3>' + (fl.length
    ? `<ul class="hist">${fl.map(f => `<li><b>${esc(code(f.estDepartureAirport))} → ${esc(code(f.estArrivalAirport))}</b><span>${esc((f.callsign || '').trim())}</span><span>${t(f.firstSeen)} – ${t(f.lastSeen)}</span></li>`).join('')}</ul>`
    : '<p class="note">No completed flights logged in the last 2 days.</p>');
}

const photoCache = new Map();
function findPhoto(key, reg, regOnly) {
  if (photoCache.has(key)) return photoCache.get(key);
  const ps = async u => {
    const p = (await getJSON(u).catch(() => null))?.photos?.[0];
    const src = p && (p.thumbnail_large?.src || p.thumbnail?.src);
    return src && /^https:\/\//.test(src) ? { src, by: p.photographer, link: p.link, from: 'Planespotters.net' } : null;
  };
  const job = (async () => (!regOnly && await ps('https://api.planespotters.net/pub/photos/hex/' + key))
    || (reg ? await ps('https://api.planespotters.net/pub/photos/reg/' + encodeURIComponent(reg)) : null))();
  photoCache.set(key, job);
  return job;
}
function renderPhoto(hex, p, reg) {
  const el = $('pl-pic'); if (!el || selected !== hex) return;
  const r = reg && encodeURIComponent(reg);
  const links = r ? `<div class="pic-links"><a href="https://www.planespotters.net/photos/reg/${r}" target="_blank" rel="noopener">All photos on Planespotters</a><a href="https://www.jetphotos.com/registration/${r}" target="_blank" rel="noopener">JetPhotos</a></div>` : '';
  if (!p) { el.innerHTML = `<div class="ph-box">No photo of ${esc(reg || hex.toUpperCase())} yet</div>${links}`; return; }
  const img = `<img class="photo" alt="${esc(reg || 'Aircraft')} photo" src="${esc(p.src)}">`;
  const link = /^https:\/\//.test(p.link || '') ? p.link : '';
  el.innerHTML = (link ? `<a href="${esc(link)}" target="_blank" rel="noopener">${img}</a>` : img)
    + `<figcaption>Photo${p.by ? ' © ' + esc(p.by) : ''} · ${link ? `<a href="${esc(link)}" target="_blank" rel="noopener">${esc(p.from)}</a>` : esc(p.from)}</figcaption>${links}`;
  el.querySelector('img').onerror = () => renderPhoto(hex, null, reg);
}

function showRoute(pts, airline) {
  if (pts.length < 2) return;
  const o = pts[0], dst = pts[pts.length - 1];
  $('pl-route').innerHTML = `<div class="route">
    <div class="end"><b>${esc(o.iata || o.icao)}</b><span>${esc(o.city || o.name)}</span></div>
    <div class="mid"><svg viewBox="0 0 24 24"><path d="M4 12h16m-5-5 5 5-5 5"/></svg></div>
    <div class="end"><b>${esc(dst.iata || dst.icao)}</b><span>${esc(dst.city || dst.name)}</span></div></div>
    ${airline ? `<p class="note">${esc(airline)}</p>` : ''}`;
  for (let i = 0; i < pts.length - 1; i++)
    L.polyline(greatCircle([pts[i].lat, pts[i].lon], [pts[i + 1].lat, pts[i + 1].lon]), { color: '#ffd23f', weight: 2, opacity: .7, dashArray: '6 6' }).addTo(routeLayer);
  for (const a of [o, dst]) L.circleMarker([a.lat, a.lon], { radius: 5, color: '#ffd23f', fillColor: '#0b1416', fillOpacity: 1, weight: 2 }).addTo(routeLayer);
}

function drawTrail() {
  const p = planes.get(selected); if (!p || p.trail.length < 2) return;
  if (trailLine) trailLine.setLatLngs(p.trail);
  else trailLine = L.polyline(p.trail, { color: '#5ce1e6', weight: 3, opacity: .9 }).addTo(routeLayer);
}

function updatePlaneStats() {
  const p = planes.get(selected); if (!p || !$('pl-stats')) return;
  const d = p.d, alt = altFt(d), sq = d.squawk;
  const vr = d.baro_rate ?? d.geom_rate;
  $('pl-stats').innerHTML = [
    ['Altitude', onGround(d) ? 'Ground' : alt != null ? alt.toLocaleString() + ' ft' : '—'],
    ['Speed', d.gs != null ? Math.round(d.gs) + ' kt' : '—'],
    ['Heading', d.track != null ? Math.round(d.track) + '°' : '—'],
    ['Squawk', sq ? `<span class="${isEmg(d) ? 'sq-emg' : ''}">${esc(sq)}</span>` : '—', true],
    ['Vertical', vr ? (vr > 0 ? '+' : '') + Math.round(vr) + ' fpm' : 'Level'],
    ['Type', esc(d.t || '—'), true]
  ].map(([k, v, raw]) => `<div><small>${k}</small><b>${raw ? v : esc(v)}</b></div>`).join('');
  const tags = [];
  if (sq && SQUAWK[sq]) tags.push(`<span class="tag${isEmg(d) ? ' red' : ''}">Squawk ${esc(sq)}: ${SQUAWK[sq]}</span>`);
  if (d.emergency && d.emergency !== 'none') tags.push(`<span class="tag red">${esc(d.emergency)}</span>`);
  tags.push(`<span class="tag">ICAO ${esc(d.hex.toUpperCase())}</span>`);
  if (d.category) tags.push(`<span class="tag">Cat ${esc(d.category)}</span>`);
  $('pl-tags').innerHTML = tags.join('');
  renderTalk(d);
}

function renderTalk(d) {
  const g = guessController(d), el = $('pl-talk');
  if (!el) return;
  if (!g) { el.innerHTML = ''; return; }
  const a = g.airport; loadAtc(a);
  const list = allFeeds(a);
  const kw = { GND: /gnd|ground|del|clnc/i, TWR: /twr|tower/i, APP: /app|dep|approach|departure|radar/i, CTR: /ctr|center|centre|control/i }[g.kind];
  const feed = list.find(f => kw.test(f.label + ' ' + (f.mount || ''))) || (g.kind !== 'CTR' ? list[0] : null);
  const fq = g.freqs.slice(0, 3).map(f => `<b>${f[2].toFixed(3)}</b>`).join(', ');
  el.innerHTML = `<div class="talk">
    <p>Likely on <b>${esc(KIND_NAME[g.kind])}</b>${g.kind !== 'CTR' ? ` at <b>${esc(a.iata || a.id)}</b>` : ` near ${esc(a.iata || a.id)}`}${fq ? ` · ${fq}` : ''}</p>
    <div class="btns">
      ${feed ? `<button class="btn primary" data-play="${esc(a.id)}|${list.indexOf(feed)}">${PLAY_SVG} Listen: ${esc(feed.label)}</button>`
        : g.kind !== 'CTR' ? `<a class="btn primary" href="https://www.liveatc.net/search/?icao=${encodeURIComponent(a.id)}" target="_blank" rel="noopener">${PLAY_SVG} Listen: ${esc(a.iata || a.id)} on LiveATC</a>` : ''}
      <button class="btn" data-airport="${esc(a.id)}">${esc(a.iata || a.id)} frequencies</button>
    </div>
    <p class="why">${esc(g.why)}. This is a best guess from position and altitude, not the real assigned frequency.</p></div>`;
}

/* ---------- LiveATC feeds (through your relay) ---------- */
const atcCache = new Map();   // ICAO -> { state: 'loading'|'ok'|'err', feeds: [] }
const mountOf = f => f.mount || ((f.page || '').match(/mount=([a-z0-9_]+)/i) || (f.url || '').match(/liveatc\.net\/([a-z0-9_]+)$/i) || [])[1] || null;
function loadAtc(a) {
  return;   // LiveATC refuses relayed requests, so feeds can't be listed automatically; Listen opens LiveATC instead
  if (!settings.proxy || !a || atcCache.has(a.id)) return;
  atcCache.set(a.id, { state: 'loading', feeds: [] });
  fetch(srv('/atc/feeds?icao=' + encodeURIComponent(a.id)))
    .then(r => r.ok ? r.json() : Promise.reject(new Error('HTTP ' + r.status)))
    .then(j => atcCache.set(a.id, { state: 'ok', feeds: (j.feeds || []).filter(f => /^[a-z0-9_]+$/.test(f.mount)).map(f => ({
      label: String(f.name || f.mount).slice(0, 60), mount: f.mount, atc: true,
      url: 'https://d.liveatc.net/' + f.mount, page: `https://www.liveatc.net/hlisten.php?mount=${f.mount}&icao=${a.id.toLowerCase()}` })) }))
    .catch(() => { atcCache.set(a.id, { state: 'err', feeds: [] }); setTimeout(() => atcCache.delete(a.id), 60000); })
    .finally(() => {
      if (shownAirport === a) renderAirport(a);
      if (selected && planes.has(selected)) renderTalk(planes.get(selected).d);
    });
}
// saved feeds first (same indices as feeds[id]), then LiveATC feeds not already saved
function allFeeds(a) {
  const saved = (feeds[a.id] || []).map(f => ({ ...f, mount: mountOf(f) }));
  const have = new Set(saved.map(f => f.mount).filter(Boolean));
  return saved.concat((atcCache.get(a.id)?.feeds || []).filter(f => !have.has(f.mount)));
}

/* ---------- airport sheet ---------- */
const PLAY_SVG = '<svg viewBox="0 0 24 24"><path class="fill" d="M7 4l13 8-13 8z"/></svg>';
const KIND_ORDER = ['TWR', 'GND', 'APP', 'CTR', null];
let shownAirport = null;
function openAirport(a) {
  selected = null; routeLayer.clearLayers();
  shownAirport = a; loadAtc(a);
  renderAirport(a);
  map.setView([a.lat, a.lon], Math.max(map.getZoom(), 10));
}
function renderAirport(a) {
  const list = allFeeds(a), nSaved = (feeds[a.id] || []).length, atc = atcCache.get(a.id);
  const groups = KIND_ORDER.map(k => [k, a.freqs.filter(f => kindOf(f) === k)]).filter(g => g[1].length);
  const keep = $('sheet').hidden ? 0 : $('sheet').scrollTop;
  openSheet(`
    <div class="hd"><h2>${esc(a.iata ? a.iata + ' · ' + a.id : a.id)}</h2><p>${esc(a.name)}${a.city ? ' — ' + esc(a.city) : ''}, ${esc(a.cc)}</p></div>
    <h3>Listen live</h3>
    <ul class="feeds">${list.map((f, i) => `<li><button class="btn" data-play="${esc(a.id)}|${i}">${PLAY_SVG} ${esc(f.label)}</button>${i < nSaved
      ? `<button class="btn x" data-del="${esc(a.id)}|${i}" aria-label="Remove ${esc(f.label)}"><svg viewBox="0 0 24 24"><path d="M6 6l12 12M18 6 6 18"/></svg></button>` : ''}</li>`).join('')}</ul>
    ${list.length ? '' : '<p class="note">Tap below to hear this airport’s live feeds on LiveATC (opens Safari; audio keeps playing when you switch back here).</p>'}
    <div class="btns">
      <a class="btn${list.length ? '' : ' primary'}" href="https://www.liveatc.net/search/?icao=${encodeURIComponent(a.id)}" target="_blank" rel="noopener">${PLAY_SVG} Listen on LiveATC</a>
      <button class="btn" data-addfeed="${esc(a.id)}">+ Add a feed</button>
    </div>
    <h3>Traffic</h3><p class="note" id="ap-traffic"></p>
    <h3>Frequencies</h3>
    ${groups.length ? groups.map(([k, fs]) => `<ul class="freqs">${fs.map(f => `<li><span class="ty">${esc(f[0])}</span><span class="ds">${esc(f[1] || KIND_NAME[k] || f[0])}</span><span class="mhz">${f[2].toFixed(3)}</span></li>`).join('')}</ul>`).join('') : '<p class="note">No frequencies listed.</p>'}
    <p class="note">Frequencies from OurAirports. Not for navigation.</p>`);
  $('sheet').scrollTop = keep;
  const near = [...planes.values()].filter(p => distNm(p.lat, p.lon, a.lat, a.lon) < 25);
  const gnd = near.filter(p => onGround(p.d)).length;
  $('ap-traffic').textContent = `${near.length} aircraft within 25 nm (${gnd} on the ground).`;
}

/* ---------- sheet ---------- */
function openSheet(html) { $('sheet-body').innerHTML = html; $('sheet').hidden = false; $('sheet').scrollTop = 0; }
function closeSheet() {
  $('sheet').hidden = true;
  if (selected && planes.has(selected)) planes.get(selected).m.setIcon(acIcon(planes.get(selected).d, false));
  selected = null; shownAirport = null; routeLayer.clearLayers(); trailLine = null;
}
$('sheet-close').onclick = closeSheet;
$('sheet').addEventListener('click', e => {
  const t = e.target.closest('[data-play],[data-airport],[data-addfeed],[data-del]'); if (!t) return;
  if (t.dataset.play) { const [id, i] = t.dataset.play.split('|'); const ap = apByIdent.get(id), f = ap && allFeeds(ap)[+i]; if (f) play(f, ap); }
  else if (t.dataset.airport) openAirport(apByIdent.get(t.dataset.airport));
  else if (t.dataset.addfeed) addFeed(t.dataset.addfeed);
  else if (t.dataset.del) { const [id, i] = t.dataset.del.split('|'); feeds[id].splice(+i, 1); if (!feeds[id].length) delete feeds[id]; store.set('feeds', feeds); renderAirport(apByIdent.get(id)); }
});
// swipe down on the grab bar to close (mobile)
{ let y0 = null; $('sheet').addEventListener('touchstart', e => { if ($('sheet').scrollTop <= 0) y0 = e.touches[0].clientY; }, { passive: true });
  $('sheet').addEventListener('touchend', e => { if (y0 != null && e.changedTouches[0].clientY - y0 > 90) closeSheet(); y0 = null; }, { passive: true }); }
map.on('click', closeSheet);

/* ---------- feeds ---------- */
let feedTarget = null;
function addFeed(id) {
  feedTarget = id; const a = apByIdent.get(id);
  $('feed-for').textContent = a ? `${a.iata || a.id} — ${a.name}` : id;
  $('feed-label').value = ''; $('feed-url').value = '';
  $('feed-dialog').showModal();
}
// LiveATC links come in several shapes; all name a "mount" like kjfk_twr.
// hlisten.php?mount=X · /play/X.pls · /archive.php?m=X · d.liveatc.net/X · bare "kjfk_twr"
const MOUNT_NAMES = { twr: 'Tower', gnd: 'Ground', del: 'Delivery', app: 'Approach', dep: 'Departure', ctr: 'Center', atis: 'ATIS', final: 'Final', clnc: 'Clearance', ramp: 'Ramp' };
function parseFeed(raw) {
  const s = raw.trim();
  const m = s.match(/liveatc\.net\/.*?[?&](?:mount|m)=([\w-]+)/i) || s.match(/liveatc\.net\/play\/([\w-]+)\.pls/i)
    || s.match(/^https?:\/\/[\w.-]*\.liveatc\.net\/([\w-]+)\/?$/i) || s.match(/^([a-z0-9]{3,4}\d?_[\w-]+)$/i);
  if (m) {
    const mount = m[1].toLowerCase(), parts = mount.split('_').slice(1);
    const label = parts.map(p => MOUNT_NAMES[p] || p.toUpperCase()).join(' ');
    return { mount, url: 'https://d.liveatc.net/' + mount, page: `https://www.liveatc.net/hlisten.php?mount=${mount}&icao=${mount.split('_')[0]}`, label };
  }
  try { const u = new URL(s); return /^https?:$/.test(u.protocol) ? { url: s, label: u.hostname.replace(/^www\./, '') } : null; } catch { return null; }
}
$('feed-dialog').addEventListener('close', () => {
  if ($('feed-dialog').returnValue !== 'ok' || !feedTarget) return;
  const f = parseFeed($('feed-url').value);
  if (!f) return;
  const label = $('feed-label').value.trim() || f.label || 'Feed';
  (feeds[feedTarget] ||= []).push({ label, url: f.url, ...(f.page && { page: f.page }), ...(f.mount && { mount: f.mount }) });
  store.set('feeds', feeds);
  renderAirport(apByIdent.get(feedTarget));
});

/* ---------- audio player ---------- */
const audio = $('audio');
function play(f, a) {
  const m = mountOf(f);
  audio.src = m && settings.proxy ? srv('/atc/stream/' + m) : f.url;
  $('pl-title').textContent = f.label;
  $('pl-sub').textContent = a ? `${a.iata || a.id} · ${a.name}` : '';
  $('player').hidden = false; document.body.classList.add('playing');
  const open = $('pl-open'); open.hidden = true;
  const pg = f.page || (m && `https://www.liveatc.net/hlisten.php?mount=${m}`);
  if (pg) open.href = pg; else open.removeAttribute('href');
  audio.play().catch(() => { $('pl-sub').textContent = 'Could not start this stream'; if (pg) open.hidden = false; });
  if ('mediaSession' in navigator) {
    navigator.mediaSession.metadata = new MediaMetadata({ title: f.label, artist: a ? a.name : 'ATC', album: 'SkyWatch' });
    navigator.mediaSession.setActionHandler('pause', () => audio.pause());
    navigator.mediaSession.setActionHandler('play', () => audio.play());
    navigator.mediaSession.setActionHandler('stop', stop);
  }
}
function stop() { audio.pause(); audio.removeAttribute('src'); audio.load(); $('player').hidden = true; document.body.classList.remove('playing', 'live'); }
audio.addEventListener('playing', () => { document.body.classList.add('live'); $('pl-icon').setAttribute('d', 'M8 5v14M16 5v14'); $('pl-toggle').ariaLabel = 'Pause'; });
audio.addEventListener('pause', () => { document.body.classList.remove('live'); $('pl-icon').setAttribute('d', 'M7 4l13 8-13 8z'); $('pl-toggle').ariaLabel = 'Play'; });
audio.addEventListener('waiting', () => $('pl-sub').textContent = 'Buffering…');
audio.addEventListener('error', () => {
  if (!audio.getAttribute('src')) return;
  $('pl-sub').textContent = 'Stream offline or blocked here';
  if ($('pl-open').getAttribute('href')) $('pl-open').hidden = false;   // fall back to LiveATC's own player
});
$('pl-toggle').onclick = () => audio.paused ? audio.play().catch(() => {}) : audio.pause();
$('pl-stop').onclick = stop;

/* ---------- search ---------- */
let hits = [], act = -1;
$('search').addEventListener('input', () => {
  const q = $('search').value.trim().toUpperCase();
  hits = [];
  if (q.length >= 2) {
    for (const p of planes.values()) {
      const d = p.d;
      if (callsign(d).toUpperCase().startsWith(q) || (d.r || '').toUpperCase().startsWith(q) || d.hex.toUpperCase() === q)
        hits.push({ t: 'p', k: callsign(d) || d.r || d.hex, s: [d.r, d.t].filter(Boolean).join(' · ') || 'Aircraft', hex: d.hex });
      if (hits.length >= 4) break;
    }
    for (const a of airports) {
      if (a.id === q || a.iata === q || a.name.toUpperCase().includes(q) || (a.city || '').toUpperCase().startsWith(q))
        hits.push({ t: 'a', k: a.iata || a.id, s: `${a.name}, ${a.city || a.cc}`, a, rank: (a.iata === q || a.id === q ? 0 : 1) - a.size / 10 });
      if (hits.length >= 40) break;
    }
    hits.sort((x, y) => (x.t === 'p' ? -9 : x.rank) - (y.t === 'p' ? -9 : y.rank));
    hits = hits.slice(0, 8);
  }
  act = -1; renderHits();
});
function renderHits() {
  $('results').hidden = !hits.length;
  $('results').innerHTML = hits.map((h, i) => `<li data-i="${i}" class="${i === act ? 'act' : ''}"><b>${esc(h.k)}</b><span>${h.t === 'p' ? '✈ ' : ''}${esc(h.s)}</span></li>`).join('');
}
function pick(h) {
  $('results').hidden = true; $('search').value = ''; $('search').blur();
  if (h.t === 'a') openAirport(h.a);
  else { const p = planes.get(h.hex); if (p) { map.setView([p.lat, p.lon], Math.max(map.getZoom(), 9)); selectPlane(h.hex); } }
}
$('results').addEventListener('click', e => { const li = e.target.closest('li'); if (li) pick(hits[+li.dataset.i]); });
$('search').addEventListener('keydown', e => {
  if (e.key === 'ArrowDown') { act = Math.min(act + 1, hits.length - 1); renderHits(); e.preventDefault(); }
  else if (e.key === 'ArrowUp') { act = Math.max(act - 1, 0); renderHits(); e.preventDefault(); }
  else if (e.key === 'Enter' && hits.length) pick(hits[Math.max(act, 0)]);
  else if (e.key === 'Escape') { $('results').hidden = true; }
});
document.addEventListener('click', e => { if (!e.target.closest('#searchwrap')) $('results').hidden = true; });

/* ---------- locate ---------- */
$('btn-locate').onclick = () => {
  if (!navigator.geolocation) return;
  navigator.geolocation.getCurrentPosition(p => map.setView([p.coords.latitude, p.coords.longitude], 9),
    () => setStatus(null, 'Location permission denied'), { enableHighAccuracy: false, timeout: 10000 });
};

/* ---------- settings ---------- */
function renderFeedList() {
  const rows = Object.entries(feeds).flatMap(([id, fs]) => fs.map((f, i) => ({ id, f, i })));
  $('feed-list').innerHTML = rows.length ? rows.map(r => `<li><span><b>${esc(r.id)}</b> ${esc(r.f.label)}</span><button type="button" data-id="${esc(r.id)}" data-i="${r.i}">Remove</button></li>`).join('') : '<li><span class="note">None yet. Open an airport and tap “Add a feed”.</span></li>';
}
$('feed-list').addEventListener('click', e => {
  const b = e.target.closest('button'); if (!b) return;
  feeds[b.dataset.id].splice(+b.dataset.i, 1); if (!feeds[b.dataset.id].length) delete feeds[b.dataset.id];
  store.set('feeds', feeds); renderFeedList();
});
$('btn-settings').onclick = () => {
  $('set-source').value = settings.source; $('set-proxy').value = settings.proxy; $('set-key').value = settings.key || ''; $('set-rate').value = String(settings.rate);
  renderFeedList(); $('settings').showModal();
};
$('settings').addEventListener('close', () => {
  if ($('settings').returnValue !== 'save') return;
  const src = $('set-source').value, changed = src !== settings.source;
  Object.assign(settings, { source: src, proxy: $('set-proxy').value.trim(), key: $('set-key').value.trim(), rate: +$('set-rate').value });
  if (applySetup(settings.proxy)) { $('set-proxy').value = settings.proxy; $('set-key').value = settings.key; }
  atcCache.clear();
  store.set('settings', settings);
  if (changed) { for (const p of planes.values()) acLayer.removeLayer(p.m); planes.clear(); closeSheet(); }
  startPolling();
});

/* ---------- lifecycle ---------- */
let moveT;
map.on('moveend', () => {
  const c = map.getCenter(); store.set('view', { lat: c.lat, lon: c.lng, z: map.getZoom() });
  drawAirports();
  clearTimeout(moveT); moveT = setTimeout(poll, 400);
});
map.on('zoomend', () => { for (const [hex, p] of planes) p.m.setIcon(acIcon(p.d, hex === selected)); });
document.addEventListener('visibilitychange', () => { if (document.hidden) clearInterval(pollTimer); else startPolling(); });

if (!saved && navigator.geolocation) navigator.geolocation.getCurrentPosition(p => map.setView([p.coords.latitude, p.coords.longitude], 9), () => {}, { timeout: 8000 });
startPolling();
if ('serviceWorker' in navigator && location.protocol === 'https:') { navigator.serviceWorker.register('sw.js').catch(() => {}); const had = !!navigator.serviceWorker.controller; let done = false; navigator.serviceWorker.addEventListener('controllerchange', () => { if (had && !done) { done = true; location.reload(); } }); }
}
