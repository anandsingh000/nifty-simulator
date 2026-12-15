// Daily live update: after market close, download the newest trading day(s) for every instrument
// (exchange bhavcopy for the option chain, Yahoo Finance for the index bars and the intraday path)
// and add them to the in-memory dataset. Newly added days are also appended under data/live/ so a
// host with a persistent disk keeps them across restarts. The live store is a rolling window: when
// it grows past KEEP_DAYS the oldest day is dropped, so it never takes more space.
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36';
const IST = 5.5 * 3600000;
const KEEP_DAYS = 250;          // rolling window of the live store
const FIRST_TRY_IST = 19 * 60 + 30;   // do not expect today's bhavcopy before 7:30 pm IST
const MAX_BACK_DAYS = 120;      // after a long sleep, refetch at most the last 120 calendar days
const state = { running: false, lastRun: null, added: [], addedAt: null, errors: [], tried: {} };
let H = null;

const istNow = () => new Date(Date.now() + IST);
const ymd = d => d.toISOString().slice(0, 10);
const num = v => { const f = parseFloat(v); return Number.isFinite(f) ? Math.round(f * 100) / 100 : 0; };
const wait = ms => new Promise(r => setTimeout(r, ms));

// exchanges occasionally answer a valid request with a transient error: retry a couple of times
async function get(url, asJson) {
  let err;
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const r = await fetch(url, { headers: { 'User-Agent': UA, Accept: asJson ? 'application/json' : '*/*', Referer: new URL(url).origin + '/' }, signal: AbortSignal.timeout(30000) });
      if (r.status === 404 || r.status === 403) throw Object.assign(new Error('HTTP ' + r.status), { noRetry: true });   // holiday / not published yet / bot-filtered (MCX)
      if (!r.ok) throw new Error('HTTP ' + r.status + (r.status === 400 ? ' ' + (await r.text()).replace(/\s+/g, ' ').slice(0, 90) : ''));
      return asJson ? r.json() : Buffer.from(await r.arrayBuffer());
    } catch (e) {
      err = e;
      if (e.noRetry) break;
      await wait(2500 * (attempt + 1));
    }
  }
  throw err;
}
// minimal ZIP reader (stored + deflate entries) for the zipped NSE bhavcopy
function unzip(buf) {
  let i = buf.length - 22;
  while (i >= 0 && buf.readUInt32LE(i) !== 0x06054b50) i--;
  if (i < 0) throw new Error('not a zip');
  const count = buf.readUInt16LE(i + 10);
  let p = buf.readUInt32LE(i + 16);
  const out = {};
  for (let n = 0; n < count; n++) {
    const method = buf.readUInt16LE(p + 10), csize = buf.readUInt32LE(p + 20), nlen = buf.readUInt16LE(p + 28), elen = buf.readUInt16LE(p + 30), clen = buf.readUInt16LE(p + 32), lho = buf.readUInt32LE(p + 42);
    const start = lho + 30 + buf.readUInt16LE(lho + 26) + buf.readUInt16LE(lho + 28);
    const comp = buf.subarray(start, start + csize);
    out[buf.toString('utf8', p + 46, p + 46 + nlen)] = method === 0 ? comp : zlib.inflateRawSync(comp);
    p += 46 + nlen + elen + clen;
  }
  return out;
}
function parseCsv(text) {
  const rows = [];
  let row = [], cell = '', q = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (q) { if (ch === '"' && text[i + 1] === '"') { cell += '"'; i++; } else if (ch === '"') q = false; else cell += ch; }
    else if (ch === '"') q = true;
    else if (ch === ',') { row.push(cell); cell = ''; }
    else if (ch === '\n' || ch === '\r') { if (ch === '\r' && text[i + 1] === '\n') i++; row.push(cell); if (row.length > 1 || cell !== '') rows.push(row); row = []; cell = ''; }
    else cell += ch;
  }
  if (cell !== '' || row.length) { row.push(cell); rows.push(row); }
  const head = rows.shift();
  return rows.map(r => { const o = {}; head.forEach((h, k) => { o[h] = r[k]; }); return o; });
}
const dayDiff = (a, b) => Math.round((Date.UTC(+b.slice(0, 4), +b.slice(5, 7) - 1, +b.slice(8, 10)) - Date.UTC(+a.slice(0, 4), +a.slice(5, 7) - 1, +a.slice(8, 10))) / 86400000);

// Build one day file in the app's compact format from UDiFF rows (NSE zip or BSE csv).
function buildDay(date, rows, spot, bars, vix, lotFallback) {
  const d0 = new Date(date + 'T00:00:00Z');
  const dteOf = e => Math.round((new Date(e + 'T00:00:00Z') - d0) / 86400000);
  const exps = [...new Set(rows.map(r => r.XpryDt))].filter(e => dteOf(e) >= 0 && dteOf(e) <= 120).sort();
  const ei = new Map(exps.map((e, i) => [e, i]));
  const keep = rows.filter(r => ei.has(r.XpryDt) && Math.abs(parseFloat(r.StrkPric) / spot - 1) <= 0.18);
  const le = exps.map(e => Math.max(0, ...keep.filter(r => r.XpryDt === e).map(r => parseInt(r.NewBrdLotQty, 10) || 0)) || lotFallback);
  const toRow = r => [ei.get(r.XpryDt), parseFloat(r.StrkPric), num(r.OpnPric), num(r.HghPric), num(r.LwPric), num(r.ClsPric), num(r.SttlmPric), parseInt(r.OpnIntrst, 10) || 0, parseInt(r.TtlTradgVol, 10) || 0];
  return { d: date, s: Math.round(spot * 100) / 100, o: bars.o, h: bars.h, l: bars.l, vix, lot: le[0], le, e: exps,
    c: keep.filter(r => r.OptnTp === 'CE').map(toRow), p: keep.filter(r => r.OptnTp === 'PE').map(toRow) };
}
const indexRow = (date, doc, c) => ({ d: date, o: doc.o, h: doc.h, l: doc.l, c, vix: doc.vix });

async function nseDay(date) {
  const y = date.slice(0, 4), m = date.slice(5, 7), d = date.slice(8, 10);
  const files = unzip(await get(`https://nsearchives.nseindia.com/content/fo/BhavCopy_NSE_FO_0_0_0_${y}${m}${d}_F_0000.csv.zip`));
  const rows = parseCsv(Object.values(files)[0].toString('utf8')).filter(r => r.TckrSymb === 'NIFTY' && r.FinInstrmTp === 'IDO' && r.StrkPric);
  if (!rows.length) throw new Error('NIFTY rows nahi mile');
  return { rows, spot: parseFloat(rows[0].UndrlygPric) };
}
async function bseDay(date) {
  const y = date.slice(0, 4), m = date.slice(5, 7), d = date.slice(8, 10);
  const rows = parseCsv((await get(`https://www.bseindia.com/download/BhavCopy/Derivative/BhavCopy_BSE_FO_0_0_0_${y}${m}${d}_F_0000.CSV`)).toString('utf8'))
    .filter(r => r.TckrSymb === 'SENSEX' && r.FinInstrmTp === 'IDO' && r.StrkPric);
  if (!rows.length) throw new Error('SENSEX rows nahi mile');
  return { rows, spot: parseFloat(rows[0].UndrlygPric) };
}
// MCX sits behind a bot filter; a plain Node request is usually refused — this is best effort.
async function mcxDay(date) {
  const [y, m, d] = date.split('-');
  const j = await get(`https://www.mcxindia.com/market-data/bhavcopy/GetDateWiseBhavCopy?InstrumentName=ALL&fromDate=${d}/${m}/${y}`, true);
  const rows = (j.Data || []).filter(r => (r.Symbol || '').trim() === 'CRUDEOIL');
  const opt = rows.filter(r => r.InstrumentName === 'OPTFUT' && r.StrikePrice);
  if (!opt.length) throw new Error(j.Message || 'MCX rows nahi mile');
  if (rows[0] && rows[0].DateDisplay && ymd(new Date(rows[0].DateDisplay)) !== date) throw new Error('MCX ne galat din ka data diya');
  const iso = e => { const t = e.trim(); const mon = ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC'].indexOf(t.slice(2, 5).toUpperCase()); return `${t.slice(5)}-${String(mon + 1).padStart(2, '0')}-${t.slice(0, 2)}`; };
  const d0 = new Date(date + 'T00:00:00Z');
  const exps = [...new Set(opt.map(r => iso(r.ExpiryDate)))].filter(e => (new Date(e + 'T00:00:00Z') - d0) / 86400000 >= -1).sort().slice(0, 4);
  const ei = new Map(exps.map((e, i) => [e, i]));
  const fut = rows.filter(r => r.InstrumentName === 'FUTCOM').map(r => ({ e: iso(r.ExpiryDate), o: r.Open, h: r.High, l: r.Low, c: r.Close, v: r.Volume })).sort((a, b) => a.e.localeCompare(b.e));
  const near = fut.find(f => f.v > 0) || fut[0];
  const keep = opt.filter(r => ei.has(iso(r.ExpiryDate)) && Math.abs(r.StrikePrice / near.c - 1) <= 0.30);
  const toRow = r => [ei.get(iso(r.ExpiryDate)), r.StrikePrice, r.Open, r.High, r.Low, r.Close, r.Close, r.OpenInterest, r.Volume];
  return { doc: { d: date, s: near.c, o: near.o, h: near.h, l: near.l, vix: null, lot: 100, le: exps.map(() => 100), e: exps, c: keep.filter(r => r.OptionType === 'CE').map(toRow), p: keep.filter(r => r.OptionType === 'PE').map(toRow) } };
}

// Yahoo daily bars (index + India VIX) for the last month
async function yahooDaily(symbol) {
  const map = {};
  for (const [sym, key] of [[symbol, 'idx'], ['%5EINDIAVIX', 'vix']]) {
    const j = await get(`https://query1.finance.yahoo.com/v8/finance/chart/${sym}?range=1mo&interval=1d`, true);
    const r = j.chart && j.chart.result && j.chart.result[0];
    if (!r) continue;
    const q = r.indicators.quote[0];
    r.timestamp.forEach((t, i) => {
      const d = ymd(new Date(t * 1000 + IST));
      map[d] = map[d] || {};
      map[d][key] = key === 'vix' ? q.close[i] : { o: q.open[i], h: q.high[i], l: q.low[i], c: q.close[i] };
    });
  }
  return map;
}
// minute bars (index + India VIX) of one date inside a unix-seconds window
async function minuteBars(symbol, date, p1, p2) {
  const bs = {}, bv = {};
  const dayStart = Date.UTC(+date.slice(0, 4), +date.slice(5, 7) - 1, +date.slice(8, 10));
  for (const [sym, map] of [[symbol, bs], ['%5EINDIAVIX', bv]]) {
    const j = await get(`https://query1.finance.yahoo.com/v8/finance/chart/${sym}?period1=${p1}&period2=${p2}&interval=1m&includePrePost=false`, true);
    const r = j.chart && j.chart.result && j.chart.result[0];
    if (!r || !r.timestamp) return null;
    const q = r.indicators.quote[0];
    r.timestamp.forEach((t, i) => { if (q.close[i] != null) map[Math.round((t * 1000 + IST - dayStart) / 60000)] = q.close[i]; });
  }
  return { bs, bv };
}
// Intraday path for one date from Yahoo 1-minute bars (full session)
async function yahooPath(symbol, date) {
  const p1 = Math.floor(Date.UTC(+date.slice(0, 4), +date.slice(5, 7) - 1, +date.slice(8, 10), 3, 30) / 1000), p2 = p1 + 7 * 3600;
  const bars = await minuteBars(symbol, date, p1, p2);
  if (!bars) return null;
  const base = 9 * 60 + 15, s = [], v = [];
  let ls = null, lv = null;
  for (let m = 0; m < 375; m++) {
    if (bars.bs[base + m] != null) ls = bars.bs[base + m];
    if (ls != null) s.push(Math.round(ls * 100) / 100);
    if (bars.bv[base + m] != null) lv = bars.bv[base + m];
    if (lv != null) v.push(Math.round(lv * 100) / 100);
  }
  return s.length >= 300 && v.length >= 300 ? { d: date, step: 1, o: 9 * 60 + 15, x: 15 * 60 + 30, s, v } : null;
}
// The current session so far (used by the "today, live" simulator view): bars from the open to the latest one
async function livePath(symbol, date) {
  const p1 = Math.floor(Date.UTC(+date.slice(0, 4), +date.slice(5, 7) - 1, +date.slice(8, 10), 3, 40) / 1000), p2 = Math.floor(Date.now() / 1000) + 900;
  const bars = await minuteBars(symbol, date, p1, p2);
  if (!bars) return null;
  const base = 9 * 60 + 15, s = [], v = [];
  let ls = null, lv = null;
  for (let m = 0; m < 375; m++) {
    const here = bars.bs[base + m] != null;           // stop at the latest bar that Yahoo actually has
    if (!here && !ls) continue;
    if (!here) break;
    ls = bars.bs[base + m];
    if (bars.bv[base + m] != null) lv = bars.bv[base + m];
    s.push(Math.round(ls * 100) / 100); v.push(Math.round((lv == null ? ls : lv) * 100) / 100);
  }
  return s.length ? { s, v, lastMin: base + s.length - 1 } : null;
}

// ---------- live store (rolling window on disk) ----------
function liveFile(name) { return path.join(H.dataDir, 'live', name); }
function appendLive(name, line) {
  try {
    fs.mkdirSync(path.join(H.dataDir, 'live'), { recursive: true });
    fs.appendFileSync(liveFile(name), line + '\n');
  } catch (e) { /* read-only or ephemeral disk: the day still lives in memory */ }
}
function loadLive() {
  for (const c of H.contexts()) {
    for (const [file, kind] of [[`${c.sym}-index.jsonl`, 'index'], [`${c.sym}-days.jsonl`, 'day'], [`${c.sym}-paths.jsonl`, 'path']]) {
      let text = '';
      try { text = fs.readFileSync(liveFile(file), 'utf8'); } catch (e) { continue; }
      for (const line of text.split('\n')) {
        if (!line) continue;
        try { H.add(c, kind, JSON.parse(line)); } catch (e) { /* skip a damaged line */ }
      }
    }
  }
}
function compactLive(c) {
  if (c.live.size <= KEEP_DAYS) return;
  const keep = [...c.live.keys()].sort().slice(-KEEP_DAYS);
  const drop = new Set([...c.live.keys()].filter(d => !keep.includes(d)));
  for (const d of drop) { c.live.delete(d); c.livePaths.delete(d); }
  H.dropIndex(c, drop);
  for (const [file, src] of [[`${c.sym}-index.jsonl`, c.days.map(r => JSON.stringify(r))], [`${c.sym}-days.jsonl`, keep.map(d => JSON.stringify(c.live.get(d)))], [`${c.sym}-paths.jsonl`, [...c.livePaths.keys()].sort().map(d => JSON.stringify(c.livePaths.get(d)))]]) {
    try { fs.writeFileSync(liveFile(file), src.join('\n') + (src.length ? '\n' : '')); } catch (e) { /* ignore */ }
  }
}

// ---------- the daily run ----------
async function fetchOne(c, date, daily) {
  if (c.sym === 'NIFTY' || c.sym === 'SENSEX') {
    const { rows, spot } = c.sym === 'NIFTY' ? await nseDay(date) : await bseDay(date);
    const b = (daily[date] && daily[date].idx) || { o: spot, h: spot, l: spot, c: spot };
    const doc = buildDay(date, rows, spot, b, daily[date] ? daily[date].vix : null, 0);
    let pathDoc = null;
    try { pathDoc = await yahooPath(c.sym === 'NIFTY' ? '%5ENSEI' : '%5EBSESN', date); } catch (e) { /* intraday is optional */ }
    return { row: indexRow(date, doc, b.c != null ? b.c : spot), doc, pathDoc };
  }
  const { doc } = await mcxDay(date);
  return { row: indexRow(date, doc, doc.s), doc, pathDoc: null };
}
async function run() {
  if (state.running || !H) return;
  state.running = true;
  const now = istNow();
  state.lastRun = new Date().toISOString();
  const added = [], errors = [];
  state.errors = [];
  try {
    for (const c of H.contexts()) {
      const last = c.days.length ? c.days[c.days.length - 1].d : null;
      if (!last) continue;
      const today = ymd(now);
      let daily = null;
      const candidates = [];
      for (let t = new Date(last + 'T00:00:00Z').getTime() + 86400000; ymd(new Date(t)) <= today; t += 86400000) {
        const dt = new Date(t), dow = dt.getUTCDay(), ds = ymd(dt);
        if (dow === 0 || dow === 6) continue;                                             // weekend
        if (ds === today && now.getUTCHours() * 60 + now.getUTCMinutes() < FIRST_TRY_IST) break;   // today: only after 7:30 pm IST
        candidates.push(ds);
      }
      const recent = candidates.slice(-Math.ceil(MAX_BACK_DAYS * 5 / 7));
      for (const date of recent) {
        const key = c.sym + date;
        const tr = state.tried[key];
        if (tr && tr.n >= 4 && Date.now() - tr.at < 6 * 3600000) continue;
        try {
          if (!daily && c.sym !== 'CRUDEOIL') daily = await yahooDaily(c.sym === 'NIFTY' ? '%5ENSEI' : '%5EBSESN');
          const got = await fetchOne(c, date, daily);
          H.add(c, 'index', got.row); H.add(c, 'day', got.doc);
          if (got.pathDoc) H.add(c, 'path', got.pathDoc);
          appendLive(`${c.sym}-index.jsonl`, JSON.stringify(got.row));
          appendLive(`${c.sym}-days.jsonl`, JSON.stringify(got.doc));
          if (got.pathDoc) appendLive(`${c.sym}-paths.jsonl`, JSON.stringify(got.pathDoc));
          compactLive(c);
          added.push(c.sym + ' ' + date);
          if (!state.added.includes(c.sym + ' ' + date)) state.added.push(c.sym + ' ' + date);
          state.errors = [];
          delete state.tried[key];
        } catch (e) {
          errors.push(`${c.sym} ${date}: ${e.message}`); state.errors = errors.slice(-4);
          // today's bhavcopy is usually just not published yet: do not count that as a failed attempt
          if (date === today && /HTTP 404/.test(e.message)) break;
          state.tried[key] = { n: ((tr && tr.n) || 0) + 1, at: Date.now() };
          if (date === today) break;      // retry later
        }
        await wait(800);
      }
    }
  } catch (e) { errors.push(e.message); }
  state.running = false;
  if (added.length) state.addedAt = new Date().toISOString();
  if (H.onDone) H.onDone(state);
}

module.exports = {
  init(hooks) { H = hooks; state.tried = {}; loadLive(); },
  due() { const st = this.status(); return !!H && !st.running && (!st.lastRun || Date.now() - Date.parse(st.lastRun) > 30 * 60 * 1000); },
  run,                       // one pass (safe to call any time; skips while running)
  status() { return { running: state.running, lastRun: state.lastRun, added: state.added, addedAt: state.addedAt, errors: state.errors, keepDays: KEEP_DAYS, firstTryIST: '19:30' }; },
  // exposed for tests: build one day without touching the dataset
  async fetchDay(sym, date) { const daily = (sym === 'CRUDEOIL') ? null : await yahooDaily(sym === 'NIFTY' ? '%5ENSEI' : '%5EBSESN'); return fetchOne({ sym }, date, daily); },
  livePath,
  _internals: { unzip, parseCsv, buildDay },
};
