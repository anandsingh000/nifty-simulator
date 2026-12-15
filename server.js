// NIFTY Option Strategy Backtester — zero-dependency Node server.
// Serves the static UI and a small JSON API on top of the NSE bhavcopy dataset.
const http = require('http');
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

const ROOT = __dirname;
const DATA = path.join(ROOT, 'data');
const PUB = path.join(ROOT, 'public');
const PORT = Number(process.env.PORT) || 3000;

const SYMBOLS = {
  NIFTY: { name: 'NIFTY 50', step: 50, openMin: 9 * 60 + 15, closeMin: 15 * 60 + 30, index: 'nifty/index.json', days: 'nifty/days-*.jsonl.gz', paths: 'nifty/paths.jsonl.gz' },
  SENSEX: { name: 'SENSEX', step: 100, openMin: 9 * 60 + 15, closeMin: 15 * 60 + 30, index: 'sensex/index.json', days: 'sensex/days.jsonl.gz', paths: 'sensex/paths.jsonl.gz' },
  // MCX crude oil options: 09:00 - 23:30 session, no volatility index; the intraday path is an estimate
  // built from each day's real open / high / low / close (flagged `est`), because MCX publishes no history
  CRUDEOIL: { name: 'CRUDEOIL (MCX)', step: 50, hasVix: false, openMin: 9 * 60, closeMin: 23 * 60 + 30, index: 'crude/index.json', days: 'crude/days.jsonl.gz', paths: 'crude/paths.jsonl.gz' },
};
// Data lives in gzipped JSON Lines bundles (one day per line, key "d" first on every line).
// A bundle is gunzipped on first use and kept as a Buffer; each day is then a cheap slice + parse.
function listBundles(rel) {
  if (!rel) return [];
  const dir = path.join(DATA, path.dirname(rel)), pre = path.basename(rel).split('*')[0];
  return fs.existsSync(dir) ? fs.readdirSync(dir).filter(f => f.startsWith(pre) && f.endsWith('.jsonl.gz')).sort().map(f => path.join(dir, f)) : [];
}
function bundleGet(files, state, date) {
  if (!files.length) return null;
  if (!state.offsets) {
    state.offsets = new Map(); state.bufs = [];
    files.forEach((f, fi) => {
      const buf = zlib.gunzipSync(fs.readFileSync(f)); state.bufs[fi] = buf;
      let pos = 0;
      while (pos < buf.length) {
        let nl = buf.indexOf(10, pos); if (nl < 0) nl = buf.length;
        if (nl - pos > 16) state.offsets.set(buf.toString('utf8', pos + 6, pos + 16), [fi, pos, nl]);   // line starts with {"d":"YYYY-MM-DD"
        pos = nl + 1;
      }
    });
  }
  const o = state.offsets.get(date);
  return o ? JSON.parse(state.bufs[o[0]].toString('utf8', o[1], o[2])) : null;
}
// One context per instrument: trading calendar, day cache, simulator cache, bundle handles
const ctxs = new Map();
function ctx(sym) {
  if (!SYMBOLS[sym]) sym = 'NIFTY';
  if (ctxs.has(sym)) return ctxs.get(sym);
  const root = SYMBOLS[sym];
  const indexFile = path.join(DATA, root.index);
  const index = fs.existsSync(indexFile) ? JSON.parse(fs.readFileSync(indexFile, 'utf8')) : { days: [] };
  // LIVE_TEST_IGNORE_AFTER hides newer base days so the live updater can be exercised
  if (process.env.LIVE_TEST_IGNORE_AFTER) index.days = index.days.filter(r => r.d <= process.env.LIVE_TEST_IGNORE_AFTER);
  const c = { sym, root, days: index.days, dateIdx: new Map(index.days.map((r, i) => [r.d, i])), dayCache: new Map(), simCache: new Map(),
    live: new Map(), livePaths: new Map(), dayFiles: listBundles(root.days), pathFiles: listBundles(root.paths), dayState: {}, pathState: {} };
  ctxs.set(sym, c);
  return c;
}
const lotOf = (day, expIdx) => (Array.isArray(day.le) && day.le[expIdx] > 0) ? day.le[expIdx] : day.lot;
function loadDay(c, d) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(d)) return null;
  if (c.live.has(d)) return c.live.get(d);
  if (c.dayCache.has(d)) return c.dayCache.get(d);
  const j = bundleGet(c.dayFiles, c.dayState, d);
  if (!j) return null;
  j._map = null;
  c.dayCache.set(d, j);
  if (c.dayCache.size > 50) c.dayCache.delete(c.dayCache.keys().next().value);
  return j;
}
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
};

// ---------- data access ----------
// rows are [expIdx, strike, open, high, low, close, settle, oi, volume]
function rowMap(day) {
  if (day._map) return day._map;
  const m = new Map();
  const add = (rows, t) => { for (const r of rows) m.set(r[0] + '|' + r[1] + '|' + t, r); };
  add(day.c, 'CE');
  add(day.p, 'PE');
  day._map = m;
  return m;
}
function dayDiff(a, b) {
  return Math.round((Date.UTC(+b.slice(0, 4), +b.slice(5, 7) - 1, +b.slice(8, 10)) - Date.UTC(+a.slice(0, 4), +a.slice(5, 7) - 1, +a.slice(8, 10))) / 86400000);
}

// ---------- pricing ----------
function normCdf(x) {
  const t = 1 / (1 + 0.2316419 * Math.abs(x));
  const d = 0.3989422804 * Math.exp(-x * x / 2);
  const p = d * t * (0.31938153 + t * (-0.356563782 + t * (1.781477937 + t * (-1.821255978 + t * 1.330274429))));
  return x > 0 ? 1 - p : p;
}
function intrinsic(spot, k, t) { return Math.max(t === 'CE' ? spot - k : k - spot, 0); }
// Black-Scholes with a cost-of-carry b (b = r is the classic model; b = 0 prices a forward)
function bsPrice(S, K, T, r, sig, t, b = r) {
  if (T <= 0) return intrinsic(S, K, t);
  const sq = sig * Math.sqrt(T);
  const d1 = (Math.log(S / K) + (b + sig * sig / 2) * T) / sq;
  const d2 = d1 - sq;
  return t === 'CE' ? S * Math.exp((b - r) * T) * normCdf(d1) - K * Math.exp(-r * T) * normCdf(d2) : K * Math.exp(-r * T) * normCdf(-d2) - S * Math.exp((b - r) * T) * normCdf(-d1);
}
function impliedVol(px, S, K, T, t, b = 0.065) {
  let lo = 0.01, hi = 3;
  if (px <= bsPrice(S, K, T, 0.065, lo, t, b) || px >= bsPrice(S, K, T, 0.065, hi, t, b)) return null;
  for (let i = 0; i < 40; i++) { const mid = (lo + hi) / 2; if (bsPrice(S, K, T, 0.065, mid, t, b) > px) hi = mid; else lo = mid; }
  const iv = (lo + hi) / 2;
  // deep ITM / near-worthless contracts carry almost no time value: the solve is noise there
  return iv < 0.05 || iv > 2 ? null : iv;
}
// Price of one contract on a given day.
// - expiry day: intrinsic value at the closing spot (that is the NSE settlement)
// - traded that day: real closing premium (and remember its implied volatility)
// - did not trade (bhavcopy only carries a stale settlement price): mark with
//   Black-Scholes using the last known IV of that contract, falling back to India VIX
function legPrice(day, expIdx, leg, spot, vix, dte) {
  if (dte <= 0) return { px: intrinsic(spot, leg.k, leg.t), model: false };
  const row = rowMap(day).get(expIdx + '|' + leg.k + '|' + leg.t);
  const traded = row && row[8] > 0 && row[5] > 0;
  if (traded) {
    const px = row[5];
    if (px > intrinsic(spot, leg.k, leg.t) + 0.05) leg.iv = impliedVol(px, spot, leg.k, dte / 365, leg.t);
    return { px, model: false };
  }
  const iv = leg.iv || Math.max(vix || 15, 8) / 100;
  return { px: bsPrice(spot, leg.k, dte / 365, 0.065, iv, leg.t), model: true };
}

// ---------- API handlers ----------
function apiIndex(c) {
  const days = c.days;
  const last = days.length ? loadDay(c, days[days.length - 1].d) : null;
  if (!last) return { sym: c.sym, error: 'Is instrument ka data abhi available nahi hai', days: [] };
  return {
    sym: c.sym, name: c.root.name, step: c.root.step, hasVix: c.root.hasVix !== false, session: [c.root.openMin, c.root.closeMin],
    first: days[0].d, last: days[days.length - 1].d, count: days.length,
    latest: { spot: last.s, lot: last.lot, expiries: last.e, vix: last.vix },
    days: days.map(r => [r.d, round(r.o), round(r.h), round(r.l), round(r.c), r.vix == null ? null : round(r.vix)]),
  };
}
function round(x) { return x == null ? null : Math.round(x * 100) / 100; }

// ?expiry= returns only that expiry's contracts (the chain is shown one expiry at a time),
// ?meta=1 returns the day header only — both keep payloads small on slow connections.
const istToday = () => new Date(Date.now() + IST_MS).toISOString().slice(0, 10);
async function apiDay(c, q) {
  const d = q.get('date');
  // today, while the exchange's end-of-day file does not exist yet: the latest closing chain re-priced at the
  // current index / VIX level of the live session (so a strategy can be built on today's prices)
  const lastD = c.days.length ? c.days[c.days.length - 1].d : null;
  if (d === istToday() && lastD && d > lastD && c.root.hasVix !== false) {
    const prev = loadDay(c, lastD);
    if (!prev) return { error: 'Pichhle din ka data nahi mila' };
    const path = await livePathCached(c, d);
    if (!path || !path.s.length) return { error: 'Aaj ka live data abhi available nahi hai — market 9:15 AM ke baad khulta hai' };
    const i = path.s.length - 1, spot = path.s[i], vix = path.v[i];
    const head = { sym: c.sym, step: c.root.step, d, s: round(spot), vix: round(vix), lot: prev.lot, e: prev.e, ns: prev.e.map((e, k) => prev.c.reduce((a, r) => a + (r[0] === k ? 1 : 0), 0)), prevD: lastD, prevS: prev.s, live: true, asof: 555 + i };
    if (q.get('meta')) return head;
    const ei = prev.e.indexOf(q.get('expiry'));
    if (ei < 0) return { error: 'Ye expiry aaj ke liye available nahi hai' };
    const Tp = Math.max(dayDiff(lastD, q.get('expiry')), 0) / 365, Tn = Math.max(dayDiff(d, q.get('expiry')) + (375 - i) / 1440, 0) / 365, vRatio = vix / (prev.vix || vix);
    const now = (r, t) => {
      const close = r[5] > 0 ? r[5] : r[6];
      const iv = close > 0.05 ? impliedVol(close, prev.s, r[1], Tp, t) : null;
      const sig = Math.max(0.03, (iv || prev.vix / 100) * vRatio);
      return round(Tn <= 0 ? intrinsic(spot, r[1], t) : bsPrice(spot, r[1], Tn, 0.065, sig, t));
    };
    const map = (rows, t) => rows.filter(r => r[0] === ei).map(r => { const px = now(r, t); return [[r[0], r[1], px, px, px, px, px, r[7], 0], r[5] > 0 ? r[5] : r[6]]; });
    const cM = map(prev.c, 'CE'), pM = map(prev.p, 'PE');
    return Object.assign(head, { c: cM.map(x => x[0]), p: pM.map(x => x[0]), pc: cM.map(x => round(x[1])), pp: pM.map(x => round(x[1])) });   // change = vs yesterday's close
  }
  const i = c.dateIdx.get(d);
  if (i === undefined) return { error: 'Date not in dataset' };
  const day = loadDay(c, d);
  if (!day) return { error: 'No option data for this date' };
  const prev = i > 0 ? loadDay(c, c.days[i - 1].d) : null;
  const ns = new Array(day.e.length).fill(0); for (const r of day.c) ns[r[0]]++;   // listed strikes per expiry
  const head = { sym: c.sym, step: c.root.step, d: day.d, s: day.s, vix: day.vix, lot: day.lot, e: day.e, ns, prevD: prev ? prev.d : null, prevS: prev ? prev.s : null };
  if (q.get('meta')) return head;
  const ei = day.e.indexOf(q.get('expiry'));
  const cRows = ei >= 0 ? day.c.filter(r => r[0] === ei) : day.c, pRows = ei >= 0 ? day.p.filter(r => r[0] === ei) : day.p;
  const pm = prev ? rowMap(prev) : null;
  const prevClose = (rows, t) => rows.map(r => { const pr = pm && pm.get(r[0] + '|' + r[1] + '|' + t); return pr ? round(pr[5]) : null; });
  return Object.assign(head, { c: cRows, p: pRows, pc: prevClose(cRows, 'CE'), pp: prevClose(pRows, 'PE') });
}

const pathCache = new Map();
// today's index path so far, shared by the live view and open backtests (refreshed at most every 45 s)
async function livePathCached(c, today) {
  const key = c.sym + '|' + today + '|' + Math.floor(Date.now() / 45000);
  if (pathCache.has(key)) return pathCache.get(key);
  const p = await liveUpdate.livePath(c.sym === 'NIFTY' ? '%5ENSEI' : '%5EBSESN', today);
  if (p) { pathCache.set(key, p); if (pathCache.size > 30) pathCache.delete(pathCache.keys().next().value); }
  return p;
}
// A strategy entered today: entry at today's open (or at the latest live minute), then followed through
// the session so far. Premiums come from the latest closing IVs at today's index / VIX level.
async function apiLiveBacktest(c, q, today) {
  const lastD = c.days[c.days.length - 1].d, prev = loadDay(c, lastD);
  const expiry = q.get('expiry'), ei = prev.e.indexOf(expiry);
  if (ei < 0) return { error: 'Ye expiry aaj ke liye available nahi hai' };
  let legs; try { legs = JSON.parse(q.get('legs')); } catch (e) { return { error: 'Legs parse nahi ho sake' }; }
  if (!Array.isArray(legs) || !legs.length) return { error: 'Strategy mein koi leg nahi hai' };
  legs = legs.map(l => ({ t: l.t === 'PE' ? 'PE' : 'CE', k: Number(l.k), s: Number(l.s) >= 0 ? 1 : -1, q: Math.max(1, Number(l.q) || 1) }));
  const path = await livePathCached(c, today);
  if (!path || path.s.length < 2) return { error: 'Aaj ka live data abhi available nahi hai — market 9:15 AM ke baad khulta hai' };
  const n = path.s.length, lot = lotOf(prev, ei), openBar = q.get('etime') === 'now' ? n - 1 : 0;
  const T = b => Math.max(dayDiff(today, expiry) + (375 - b) / 1440, 0) / 365;
  const ivPrev = l => { const r = (l.t === 'CE' ? prev.c : prev.p).find(x => x[0] === ei && x[1] === l.k); return (r && r[5] > 0.05 && impliedVol(r[5], prev.s, l.k, Math.max(dayDiff(lastD, expiry), 0) / 365, l.t)) || prev.vix / 100; };
  for (const l of legs) {
    const sig = Math.max(0.03, ivPrev(l) * (path.v[openBar] / (prev.vix || path.v[openBar])));
    l.entry = round(T(openBar) <= 0 ? intrinsic(path.s[openBar], l.k, l.t) : bsPrice(path.s[openBar], l.k, T(openBar), 0.065, sig, l.t));
  }
  const withLot = l => ({ t: l.t, k: l.k, s: l.s, q: l.q, lot, px: l.entry });
  const cap = estCapital(legs.map(withLot), path.s[openBar], l => ivPrev(l), dayDiff(today, expiry));
  const capU = cap.hedged ? estCapital(legs.filter(l => l.s < 0).map(withLot), path.s[openBar], l => ivPrev(l), dayDiff(today, expiry)).capital : null;
  const rows = []; let maxProfit = -Infinity, maxLoss = Infinity;
  for (let i = openBar; i < n; i++) {
    const prices = legs.map(l => {
      if (T(i) <= 0) return intrinsic(path.s[i], l.k, l.t);
      const sig = Math.max(0.03, ivPrev(l) * (path.v[i] / (prev.vix || path.v[i])));
      return bsPrice(path.s[i], l.k, T(i), 0.065, sig, l.t);
    });
    const pnl = legs.reduce((a, l, j) => a + l.s * l.q * (prices[j] - l.entry), 0) * lot;
    const value = legs.reduce((a, l, j) => a + l.s * l.q * prices[j], 0) * lot;
    maxProfit = Math.max(maxProfit, pnl); maxLoss = Math.min(maxLoss, pnl);
    rows.push({ d: today, s: path.s[i], vix: path.v[i], p: prices.map(round), v: round(value), pnl: round(pnl), live: true, min: 555 + i, thin: i % 15 !== 0 && i !== n - 1 && i !== openBar });
  }
  const last = rows[rows.length - 1], net = legs.reduce((a, l) => a - l.s * l.q * l.entry, 0) * lot;
  return {
    sym: c.sym, entry: today, expiry, lot, capital: cap.capital, capitalMode: cap.mode, capitalHedged: !!cap.hedged, capitalHedgePremium: legs.filter(l => l.s > 0).reduce((a, l) => a + l.q * lot * l.entry, 0), capitalUnhedged: capU, capitalNote: capNote(cap, capU),
    legs: legs.map(l => ({ t: l.t, k: l.k, s: l.s, q: l.q, entry: l.entry, model: false })),
    rows, exitDate: today, expired: false, final: last.pnl, maxProfit: round(maxProfit), maxLoss: round(maxLoss), days: 0, net: round(net),
    live: { d: today, asof: 555 + n - 1, bars: n }, openedAt: 555 + openBar, today: true,
  };
}
async function apiBacktest(c, q) {
  const days = c.days, dateIdx = c.dateIdx;
  const entry = q.get('entry');
  if (entry === istToday() && c.root.hasVix !== false && days.length && entry > days[days.length - 1].d) return apiLiveBacktest(c, q, entry);
  const ei = dateIdx.get(entry);
  if (ei === undefined) return { error: 'Entry date dataset mein nahi hai' };
  const day0 = loadDay(c, entry);
  if (!day0) return { error: 'Is date ka option data nahi hai' };
  const expiry = q.get('expiry');
  const expIdx = day0.e.indexOf(expiry);
  if (expIdx < 0) return { error: 'Ye expiry entry date par available nahi hai' };
  let legs;
  try { legs = JSON.parse(q.get('legs')); } catch (e) { return { error: 'Legs parse nahi ho sake' }; }
  if (!Array.isArray(legs) || !legs.length) return { error: 'Strategy mein koi leg nahi hai' };
  legs = legs.map(l => ({ t: l.t === 'PE' ? 'PE' : 'CE', k: Number(l.k), s: Number(l.s) >= 0 ? 1 : -1, q: Math.max(1, Number(l.q) || 1) }));
  for (const l of legs) {
    if (!Number.isFinite(l.k)) return { error: 'Invalid strike' };
    const r = legPrice(day0, expIdx, l, day0.s, day0.vix, dayDiff(entry, expiry));
    l.entry = round(r.px); l.model = r.model;
  }
  const lot = lotOf(day0, expIdx);
  let xi = dateIdx.get(expiry);
  if (xi === undefined) xi = days.length - 1; // expiry beyond the dataset: mark-to-market till the last day
  const exit = q.get('exit');
  if (exit) { const x = dateIdx.get(exit); if (x !== undefined && x >= ei) xi = Math.min(xi, x); }
  const rows = [];
  let maxProfit = -Infinity, maxLoss = Infinity;
  for (let i = ei; i <= xi; i++) {
    const day = loadDay(c, days[i].d);
    if (!day) continue;
    const spot = day.s, dte = dayDiff(day.d, expiry);
    const marks = legs.map(l => legPrice(day, expIdx, l, spot, day.vix, dte));
    const prices = marks.map(m => m.px);
    const pnl = legs.reduce((a, l, j) => a + l.s * l.q * (prices[j] - l.entry), 0) * lot;
    const value = legs.reduce((a, l, j) => a + l.s * l.q * prices[j], 0) * lot;
    maxProfit = Math.max(maxProfit, pnl); maxLoss = Math.min(maxLoss, pnl);
    rows.push({ d: day.d, s: spot, vix: day.vix, p: prices.map(round), m: marks.some(m => m.model), v: round(value), pnl: round(pnl) });
  }
  const net = legs.reduce((a, l) => a - l.s * l.q * l.entry, 0) * lot;
  const last = rows[rows.length - 1];
  const dte0 = dayDiff(entry, expiry);
  const ivAt = l => impliedVol(l.entry, day0.s, l.k, Math.max(dte0, 1) / 365, l.t) || l.iv || day0.vix / 100;
  const withLot = l => ({ t: l.t, k: l.k, s: l.s, q: l.q, lot, px: l.entry });
  const cap = estCapital(legs.map(withLot), day0.s, ivAt, dte0);
  const capU = cap.hedged ? estCapital(legs.filter(l => l.s < 0).map(withLot), day0.s, ivAt, dte0).capital : null;
  const out = {
    sym: c.sym, entry, expiry, lot, capital: cap.capital, capitalMode: cap.mode, capitalHedged: !!cap.hedged, capitalHedgePremium: legs.filter(l => l.s > 0).reduce((a, l) => a + l.q * lot * l.entry, 0), capitalUnhedged: cap.hedged ? estCapital(legs.filter(l => l.s < 0).map(l => ({ t: l.t, k: l.k, s: l.s, q: l.q, lot, px: l.entry })), day0.s, l => impliedVol(l.entry, day0.s, l.k, Math.max(dte0, 1) / 365, l.t) || l.iv || day0.vix / 100, dte0).capital : null, capitalNote: capNote(cap, capU),
    legs: legs.map(l => ({ t: l.t, k: l.k, s: l.s, q: l.q, entry: l.entry, model: l.model })),
    rows,
    exitDate: last.d, expired: dayDiff(expiry, last.d) >= 0,   // settled only when the data reaches the expiry day
    net: round(net), final: last.pnl, maxProfit: round(maxProfit), maxLoss: round(maxLoss),
    days: rows.length - 1,
  };
  // A position that is still open on the newest data day is followed through today's live session,
  // so an entry made yesterday shows how the strategy is doing right now.
  if (q.get('live') && !out.expired && last.d === days[days.length - 1].d && c.root.hasVix !== false) {
    const today = new Date(Date.now() + IST_MS).toISOString().slice(0, 10);
    const path = today > last.d ? await livePathCached(c, today) : null;
    if (path && path.s.length) {
      const T0 = dayDiff(today, expiry), v0 = day0.vix || 15, n = path.s.length;
      for (let i = 0; i < n; i++) {
        const dte = T0 + (375 - i) / 1440;
        const prices = legs.map(l => {
          if (dte <= 0) return intrinsic(path.s[i], l.k, l.t);
          const iv = Math.max(0.03, (l.iv || v0 / 100) * (path.v[i] / v0));
          return bsPrice(path.s[i], l.k, dte / 365, 0.065, iv, l.t);
        });
        const pnl = legs.reduce((a, l, j) => a + l.s * l.q * (prices[j] - l.entry), 0) * lot;
        const value = legs.reduce((a, l, j) => a + l.s * l.q * prices[j], 0) * lot;
        maxProfit = Math.max(maxProfit, pnl); maxLoss = Math.min(maxLoss, pnl);
        rows.push({ d: today, s: path.s[i], vix: path.v[i], p: prices.map(round), v: round(value), pnl: round(pnl), live: true, min: 555 + i, thin: i % 15 !== 0 && i !== n - 1 });
      }
      out.live = { d: today, asof: 555 + n - 1, bars: n };
      out.final = rows[rows.length - 1].pnl; out.maxProfit = round(maxProfit); out.maxLoss = round(maxLoss);
    }
  }
  return out;
}

// Estimated capital for a position. Exchange SPAN files are not public, so this is an approximation
// calibrated to typical index-option margins: uncovered short legs are charged their worst loss in a
// spot / volatility shock (with a notional floor that fades away from the money), several uncovered
// shorts get a spread benefit, hedged positions are charged their maximum loss at expiry, and a 2 %
// exposure margin applies to the net short notional. Buying only needs the premium.
function estCapital(legs, spot, ivOf, dte) {
  const T = Math.max(dte, 1) / 365, R = 0.065;
  const m = legs.map(l => Object.assign({}, l, { m: l.s * l.q * l.lot, iv: ivOf(l) }));
  const v0 = m.reduce((a, l) => a + l.m * l.px, 0);            // + = premium paid, − = premium received
  const shorts = m.filter(l => l.s < 0), longs = m.filter(l => l.s > 0);
  const shortN = shorts.reduce((a, l) => a + Math.abs(l.m) * spot, 0), longN = longs.reduce((a, l) => a + Math.abs(l.m) * spot, 0);
  if (!shorts.length) return { capital: Math.max(0, v0), mode: 'premium', risk: 0, exposure: 0 };   // buying only: the premium is the capital
  const val = (l, S, dv, atExpiry) => atExpiry ? Math.max(l.t === 'CE' ? S - l.k : l.k - S, 0) : bsPrice(S, l.k, T, R, Math.max(0.03, l.iv + dv), l.t);
  const shocks = [[-0.06, 0.08], [-0.03, 0.04], [0.03, 0.04], [0.06, 0.08]];   // [spot move, volatility points added]
  // (a) whole position: worst loss in one shock
  let worst = 0;
  for (const [mv, dv] of shocks) worst = Math.max(worst, v0 - m.reduce((a, l) => a + l.m * val(l, spot * (1 + mv), dv), 0));
  // any long leg of the same type flattens the payoff beyond its strike, so the short leg's loss is capped
  const open = shorts.filter(l => !longs.some(g => g.t === l.t));
  let spanSum = 0;
  for (const l of open) {
    let legWorst = 0;
    for (const [mv, dv] of shocks) legWorst = Math.max(legWorst, l.m * (l.px - val(l, spot * (1 + mv), dv)));
    const z = Math.abs(l.k - spot) / Math.max(1, spot * l.iv * Math.sqrt(T));
    spanSum += Math.max(legWorst, 0.035 * Math.abs(l.m) * spot * Math.exp(-0.5 * z * z));
  }
  const combo = spanSum * (open.length > 1 ? 0.75 : 1);          // two or more uncovered shorts get a spread benefit
  // (c) maximum loss at expiry, only when the payoff is bounded on both sides
  const pay = f => v0 - m.reduce((a, l) => a + l.m * val(l, spot * f, 0, true), 0);
  let expLoss = 0;
  if (Math.abs(pay(0.5) - pay(0.6)) < 1 && Math.abs(pay(1.4) - pay(1.5)) < 1) for (let f = 0.5; f <= 1.5; f += 0.005) expLoss = Math.max(expLoss, pay(f));
  const exposure = 0.02 * Math.max(0, shortN - longN);
  const risk = Math.max(worst, combo, expLoss, v0);
  const hedged = open.length === 0;
  return { capital: Math.round(risk + exposure), mode: 'margin', risk: Math.round(risk), exposure: Math.round(exposure), hedged };
}
const capNote = (c, u) => c.mode === 'premium' ? 'Sirf buy kiya hai — capital = premium' : c.hedged ? `Short leg ki long leg se hedge hai, isliye capital = max loss ₹${INRfmt(c.risk)}. Bina hedge ke short ka margin andaza ₹${INRfmt(u)} hota.` : `Risk (shock / max loss) ₹${INRfmt(c.risk)} + exposure margin ₹${INRfmt(c.exposure)} — broker ke SPAN se thoda alag ho sakta hai`;
const INRfmt = v => Math.round(v).toLocaleString('en-IN');

// Repeat one strategy on every historical date: strikes are taken as offsets from that
// day's ATM strike and the expiry closest in DTE to the current one is used.
function apiRepeat(c, q) {
  const days = c.days, dateIdx = c.dateIdx, strikeStep = c.root.step;
  let legs;
  try { legs = JSON.parse(q.get('legs')); } catch (e) { return { error: 'Legs parse nahi ho sake' }; }
  if (!Array.isArray(legs) || !legs.length) return { error: 'Strategy mein koi leg nahi hai' };
  legs = legs.map(l => ({ t: l.t === 'PE' ? 'PE' : 'CE', off: Math.round(Number(l.off) / strikeStep) * strikeStep, s: Number(l.s) >= 0 ? 1 : -1, q: Math.max(1, Number(l.q) || 1) }));
  const targetDte = Math.max(7, Number(q.get('dte')) || 21), step = Math.max(1, Number(q.get('step')) || 2);
  const trades = [];
  for (let i = 0; i < days.length; i += step) {
    const day0 = loadDay(c, days[i].d); if (!day0) continue;
    const atm = Math.round(day0.s / strikeStep) * strikeStep;
    let best = null, bestDiff = Infinity;
    day0.e.forEach((e, k) => { const dte = dayDiff(day0.d, e), xi = dateIdx.get(e); if (xi === undefined || dte < 5) return; const diff = Math.abs(dte - targetDte); if (diff < bestDiff) { bestDiff = diff; best = { e, xi, k }; } });
    if (!best) continue;
    const L = legs.map(l => Object.assign({}, l, { k: atm + l.off }));
    let ok = true;
    for (const l of L) { const r = legPrice(day0, best.k, l, day0.s, day0.vix, dayDiff(day0.d, best.e)); if (r.model) { ok = false; break; } l.entry = r.px; }
    if (!ok) continue; // no real closing premium for one of the legs that day
    const lot = lotOf(day0, best.k); let pnl = 0;
    for (let j = i; j <= best.xi; j++) {
      const day = loadDay(c, days[j].d); if (!day) continue;
      const dte = dayDiff(day.d, best.e);
      pnl = L.reduce((a, l, k) => { const m = legPrice(day, best.k, l, day.s, day.vix, dte); return a + l.s * l.q * (m.px - l.entry); }, 0) * lot;
    }
    const net = L.reduce((a, l) => a - l.s * l.q * l.entry, 0) * lot;
    const cap = estCapital(L.map(l => ({ t: l.t, k: l.k, s: l.s, q: l.q, lot, px: l.entry })), day0.s,
      l => impliedVol(l.entry, day0.s, l.k, Math.max(dayDiff(day0.d, best.e), 1) / 365, l.t) || l.iv || day0.vix / 100, dayDiff(day0.d, best.e));
    trades.push({ d: day0.d, e: best.e, pnl: round(pnl), net: round(net), cap: cap.capital, ret: net ? Math.round(pnl / Math.abs(net) * 1000) / 10 : 0 });
  }
  if (!trades.length) return { error: 'Koi trade possible nahi tha — strikes ya DTE badal kar dekho' };
  const wins = trades.filter(t => t.pnl > 0), losses = trades.filter(t => t.pnl <= 0);
  const sum = a => a.reduce((x, t) => x + t.pnl, 0);
  const gw = sum(wins), gl = sum(losses);
  return {
    sym: c.sym, trades, dte: targetDte, step,
    stats: {
      n: trades.length, wins: wins.length, winRate: Math.round(wins.length / trades.length * 1000) / 10,
      total: round(sum(trades)), avg: round(sum(trades) / trades.length), avgRet: Math.round(trades.reduce((a, t) => a + t.ret, 0) / trades.length * 10) / 10,
      avgWin: wins.length ? round(gw / wins.length) : 0, avgLoss: losses.length ? round(gl / losses.length) : 0,
      avgCap: round(trades.reduce((a, t) => a + (t.cap || 0), 0) / trades.length),
      avgRetCap: Math.round(trades.reduce((a, t) => a + (t.cap ? t.pnl / t.cap * 100 : 0), 0) / trades.length * 10) / 10,
      best: Math.max(...trades.map(t => t.pnl)), worst: Math.min(...trades.map(t => t.pnl)),
      profitFactor: gl ? Math.round(gw / Math.abs(gl) * 100) / 100 : null,
    },
  };
}

// ---------- simulator: any back date / back-dated expiry, with the day's intraday index path ----------
function loadPath(c, d) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(d)) return null;
  if (c.livePaths.has(d)) return c.livePaths.get(d);
  return bundleGet(c.pathFiles, c.pathState, d);
}
function strikeMap(day, expIdx, type, spot, band) {
  const m = new Map();
  for (const r of (type === 'CE' ? day.c : day.p)) if (r[0] === expIdx && Math.abs(r[1] / spot - 1) <= band) m.set(r[1], r);
  return m;
}
function fillIv(ivs, strikes, fallback) {
  const valid = ivs.map((v, i) => v == null ? -1 : i).filter(i => i >= 0);
  if (!valid.length) return strikes.map(() => fallback);
  return ivs.map((v, i) => v != null ? v : ivs[valid.reduce((b, j) => Math.abs(strikes[j] - strikes[i]) < Math.abs(strikes[b] - strikes[i]) ? j : b, valid[0])]);
}
// One day of the simulation: the real closing chain (premium, IV, OI today / previous day) of the
// chosen expiry plus the finest intraday NIFTY / India VIX path available for that date.
function simDay(c, date, expiry) {
  const key = date + '|' + expiry;
  if (c.simCache.has(key)) return c.simCache.get(key);
  const i = c.dateIdx.get(date);
  if (i === undefined) return { error: 'Date dataset mein nahi hai' };
  const day = loadDay(c, date);
  if (!day) return { error: 'Is date ka option data nahi hai' };
  const ei = day.e.indexOf(expiry);
  if (ei < 0) return { error: 'Ye expiry ' + date + ' par available nahi thi' };
  const prev = i > 0 ? loadDay(c, c.days[i - 1].d) : null;
  const pei = prev && prev.e.includes(expiry) ? prev.e.indexOf(expiry) : -1;
  const cm = strikeMap(day, ei, 'CE', day.s, 0.12), pm = strikeMap(day, ei, 'PE', day.s, 0.12);
  const pcm = pei >= 0 ? strikeMap(prev, pei, 'CE', day.s, 0.12) : new Map(), ppm = pei >= 0 ? strikeMap(prev, pei, 'PE', day.s, 0.12) : new Map();
  const strikes = [...new Set([...cm.keys(), ...pm.keys()])].sort((a, b) => a - b);
  const T = dayDiff(date, expiry) / 365, R = 0.065;
  // Implied forward from put-call parity at the most liquid strike near the money:
  // F = K + e^(rT) (C - P). Falls back to spot compounded at r.
  let fwd = day.s * Math.exp(R * T), bestV = -1;
  for (const k of strikes) {
    if (Math.abs(k / day.s - 1) > 0.012) continue;
    const c = cm.get(k), p = pm.get(k);
    if (!c || !p || c[5] <= 0.05 || p[5] <= 0.05 || c[8] === 0 || p[8] === 0) continue;
    const v = Math.min(c[8], p[8]);
    if (v > bestV) { bestV = v; fwd = k + Math.exp(R * T) * (c[5] - p[5]); }
  }
  const g = (m, f, dflt) => strikes.map(k => { const r = m.get(k); return r ? f(r) : dflt; });
  const ivCe = strikes.map(k => { const r = cm.get(k); return r && r[5] > 0.05 ? impliedVol(r[5], fwd, k, T, 'CE', 0) : null; });
  const ivPe = strikes.map(k => { const r = pm.get(k); return r && r[5] > 0.05 ? impliedVol(r[5], fwd, k, T, 'PE', 0) : null; });
  const path = loadPath(c, date);
  const out = {
    sym: c.sym, d: date, dte: dayDiff(date, expiry), lot: lotOf(day, ei), pc: i > 0 ? c.days[i - 1].c : day.s, f: round(fwd),
    so: path ? path.o : c.root.openMin, sc: path ? path.x : c.root.closeMin, est: !!(path && path.est),   // session open / close in minutes of day
    step: path ? path.step : 0, s: path ? path.s : [day.s], v: path ? path.v : [day.vix || 15],
    k: strikes,
    x: {
      ce: fillIv(ivCe, strikes, day.vix / 100), pe: fillIv(ivPe, strikes, day.vix / 100),
      cce: g(cm, r => r[5], 0), cpe: g(pm, r => r[5], 0),
      oce: g(cm, r => r[7], 0), ope: g(pm, r => r[7], 0),
      poce: g(pcm, r => r[7], 0), pope: g(ppm, r => r[7], 0),
      pcce: g(pcm, r => r[5], 0), pcpe: g(ppm, r => r[5], 0),
    },
  };
  c.simCache.set(key, out);
  if (c.simCache.size > 250) c.simCache.delete(c.simCache.keys().next().value);
  return out;
}
const IST_MS = 5.5 * 3600000;
const liveCache = new Map();
// "Today, live" view: the session's index path so far (Yahoo, about a minute delayed) combined with the
// latest closing chain, so the simulator can run through the current day's ticks.
async function apiSimLive(c, q) {
  const today = new Date(Date.now() + IST_MS).toISOString().slice(0, 10);
  const mins = Math.floor(((Date.now() + IST_MS) % 86400000) / 60000), dow = new Date(Date.now() + IST_MS).getUTCDay();
  const last = c.days.length ? c.days[c.days.length - 1].d : null;
  const prev = last && last < today ? loadDay(c, last) : null;
  const expiries = prev ? prev.e.filter(e => e >= today) : [];
  const base = { sym: c.sym, today, open: !!(prev && c.root.hasVix !== false && dow !== 0 && dow !== 6 && mins >= 9 * 60 + 20), expiries, prevD: prev ? prev.d : null };
  const expiry = q.get('expiry');
  if (!expiry) return base;                                       // status only: is the market open, which expiries exist
  if (last === today) { const d = simDay(c, today, expiry); return d.error ? Object.assign(base, { error: d.error }) : Object.assign(base, { days: [d] }); }
  if (c.root.hasVix === false) return Object.assign(base, { open: false, error: 'CRUDEOIL ka live data available nahi hai — MCX apna live data public nahi karta' });
  if (!base.open) return Object.assign(base, { error: 'Market abhi khula nahi hai — live data 9:20 AM ke baad aata hai' });
  const key = c.sym + '|' + expiry + '|' + Math.floor(Date.now() / 45000);      // refresh at most every 45 s
  if (liveCache.has(key)) return liveCache.get(key);
  const d0 = simDay(c, last, expiry);
  if (d0.error) return Object.assign(base, { error: d0.error });
  const path = await livePathCached(c, today);
  if (!path || path.s.length < 5) return Object.assign(base, { error: 'Aaj ka live path abhi nahi mil raha — market band ho sakta hai ya thodi der baad try karo' });
  const doc = Object.assign({}, d0, { d: today, dte: dayDiff(today, expiry), pc: c.days[c.days.length - 1].c,          // previous official close
    s: path.s, v: path.v, so: 9 * 60 + 15, sc: 15 * 60 + 30, est: false, live: true, asof: path.lastMin, prevD: last });
  const out = Object.assign(base, { days: [doc] });
  liveCache.set(key, out);
  if (liveCache.size > 40) liveCache.delete(liveCache.keys().next().value);
  return out;
}

function apiSimRange(c, q) {
  const start = q.get('start'), expiry = q.get('expiry');
  let i = c.dateIdx.get(start);
  if (i === undefined) return { error: 'Start date dataset mein nahi hai' };
  const first = simDay(c, start, expiry);
  if (first.error) return first;
  const ei = c.dateIdx.get(expiry);
  let end = c.dateIdx.get(q.get('end'));
  if (end === undefined || end < i) end = i;
  if (ei !== undefined) end = Math.min(end, ei);
  const out = [];
  for (; i <= end; i++) { const d = simDay(c, c.days[i].d, expiry); if (!d.error) out.push(d); }
  return { sym: c.sym, days: out, expiry, last: c.days[c.days.length - 1].d };
}

// ---------- live update (new trading days are merged into the calendar and an in-memory overlay) ----------
function addLive(c, kind, obj) {
  if (!obj || !obj.d) return;
  if (kind === 'index') {
    const i = c.dateIdx.get(obj.d);
    if (i === undefined) { let k = c.days.length; while (k > 0 && c.days[k - 1].d > obj.d) k--; c.days.splice(k, 0, obj); }
    else c.days[i] = obj;
    c.dateIdx = new Map(c.days.map((r, k) => [r.d, k]));
  } else if (kind === 'day') { c.live.set(obj.d, obj); c.dayCache.delete(obj.d); c.simCache.clear(); }
  else c.livePaths.set(obj.d, obj);
}
function dropLive(c, dates) {
  c.days = c.days.filter(r => !dates.has(r.d));
  c.dateIdx = new Map(c.days.map((r, k) => [r.d, k]));
  c.simCache.clear();
}
const liveUpdate = require('./live-update');
liveUpdate.init({ dataDir: DATA, contexts: () => Object.keys(SYMBOLS).map(ctx), add: addLive, dropIndex: dropLive });

// ---------- HTTP ----------
const server = http.createServer((req, res) => {
  try { handle(req, res); } catch (e) { console.error('request failed:', e && e.stack || e); if (!res.headersSent) { res.writeHead(500, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: 'Server error' })); } else res.end(); }
});
function handle(req, res) {
  const u = new URL(req.url, 'http://localhost');
  const gzippable = type => /json|javascript|css|html|svg/.test(type || 'application/json');
  const finish = (code, body, type, cache) => {
    const hdr = { 'Content-Type': type || 'application/json; charset=utf-8', 'Cache-Control': cache };
    if (typeof body === 'string' && body.length > 600 && gzippable(type) && /\bgzip\b/.test(req.headers['accept-encoding'] || '')) {
      hdr['Content-Encoding'] = 'gzip'; hdr.Vary = 'Accept-Encoding'; body = zlib.gzipSync(body);
    }
    res.writeHead(code, hdr); res.end(body);
  };
  const send = (code, body, type) => finish(code, body, type, 'no-store');
  const c = ctx(u.searchParams.get('sym'));
  if (u.pathname === '/api/index') {
    // a sleeping free-tier instance wakes up on a request: use it to check for new days (at most every 30 min)
    if (liveUpdate.due()) liveUpdate.run();
    return send(200, JSON.stringify(apiIndex(c)));
  }
  if (u.pathname === '/api/day') { apiDay(c, u.searchParams).then(j => send(200, JSON.stringify(j)), e => send(200, JSON.stringify({ error: 'Day data nahi mila: ' + (e && e.message) }))); return; }
  if (u.pathname === '/api/backtest') { apiBacktest(c, u.searchParams).then(j => send(200, JSON.stringify(j)), e => send(200, JSON.stringify({ error: 'Backtest nahi chala: ' + (e && e.message) }))); return; }
  if (u.pathname === '/api/repeat') return send(200, JSON.stringify(apiRepeat(c, u.searchParams)));
  if (u.pathname === '/api/sim/range') return send(200, JSON.stringify(apiSimRange(c, u.searchParams)));
  if (u.pathname === '/api/update-status') {
    // the browser polls this every few minutes, so an open page also picks up a new trading day
    if (liveUpdate.due()) liveUpdate.run();
    return send(200, JSON.stringify(liveUpdate.status()));
  }
  if (u.pathname === '/api/sim/live') {
    apiSimLive(c, u.searchParams).then(j => send(200, JSON.stringify(j)), e => send(200, JSON.stringify({ error: 'Live data nahi mila: ' + (e && e.message) })));
    return;
  }
  if (u.pathname === '/api/symbols') return send(200, JSON.stringify({ symbols: Object.keys(SYMBOLS).map(k => ({ sym: k, name: SYMBOLS[k].name, step: SYMBOLS[k].step, days: ctx(k).days.length })) }));
  if (u.pathname.startsWith('/api/')) return send(404, JSON.stringify({ error: 'Not found' }));

  let p = decodeURIComponent(u.pathname);
  if (p === '/' || p === '') p = '/index.html';
  const file = path.normalize(path.join(PUB, p));
  if (!file.startsWith(PUB)) return send(403, 'Forbidden', 'text/plain');
  fs.readFile(file, (err, data) => {
    if (err) return send(404, 'Not found', 'text/plain');
    const type = MIME[path.extname(file)] || 'application/octet-stream';
    finish(200, gzippable(type) ? data.toString() : data, type, 'no-cache');
  });
}
setTimeout(() => liveUpdate.run(), 15000).unref();
setInterval(() => liveUpdate.run(), 30 * 60 * 1000).unref();
process.on('uncaughtException', e => console.error('uncaught exception:', (e && e.stack) || e));
server.listen(PORT, '0.0.0.0', () => console.log(`Option strategy backtester running on http://0.0.0.0:${PORT}`));
