'use strict';
// ---------- helpers ----------
const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => Array.from(r.querySelectorAll(s));
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const WD = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const parseDate = d => new Date(Date.UTC(+d.slice(0, 4), +d.slice(5, 7) - 1, +d.slice(8, 10)));
const dayDiff = (a, b) => Math.round((parseDate(b) - parseDate(a)) / 86400000);
const fmtDate = (d, wd = true) => { const x = parseDate(d); return `${x.getUTCDate()} ${MONTHS[x.getUTCMonth()]} ${x.getUTCFullYear()}${wd ? ' ' + WD[x.getUTCDay()] : ''}`; };
const fmtShort = d => { const x = parseDate(d); return `${x.getUTCDate()} ${MONTHS[x.getUTCMonth()]}`; };
const INR = new Intl.NumberFormat('en-IN', { maximumFractionDigits: 0 });
const INR2 = new Intl.NumberFormat('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const fmtMoney = (v, sign = false) => (v < 0 ? '−' : sign && v > 0 ? '+' : '') + '₹' + INR.format(Math.abs(Math.round(v)));
const fmtPct = v => (v > 0 ? '+' : v < 0 ? '−' : '') + Math.abs(v).toFixed(2) + '%';
const fmtPx = v => v == null ? '—' : INR2.format(v);
const fmtPts = v => (v > 0 ? '+' : v < 0 ? '−' : '') + INR.format(Math.abs(v));
function fmtOI(v) { if (v == null) return '—'; if (v >= 1e7) return (v / 1e7).toFixed(2) + 'Cr'; if (v >= 1e5) return (v / 1e5).toFixed(2) + 'L'; if (v >= 1e3) return (v / 1e3).toFixed(1) + 'K'; return String(Math.round(v)); }
const cls = v => v > 0 ? 'pos' : v < 0 ? 'neg' : '';
const span = (v, fmt, extra = '') => `<span class="${cls(v)} ${extra}">${fmt(v)}</span>`;
const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

// ---------- tooltip ----------
const tip = $('#tooltip');
function showTip(html, e) {
  tip.innerHTML = html; tip.classList.remove('hidden');
  const w = tip.offsetWidth, h = tip.offsetHeight;
  let x = e.clientX + 14, y = e.clientY + 14;
  if (x + w > window.innerWidth - 8) x = e.clientX - w - 14;
  if (y + h > window.innerHeight - 8) y = e.clientY - h - 14;
  tip.style.left = x + 'px'; tip.style.top = y + 'px';
}
const hideTip = () => tip.classList.add('hidden');
// visible feedback while data loads (slow connections)
let busyN = 0;
function busy(msg) { busyN++; const el = $('#loading'); if (!el) return; $('#loadingText').textContent = msg || 'Load ho raha hai…'; el.classList.remove('hidden'); }
function idle() { busyN = Math.max(0, busyN - 1); if (!busyN) $('#loading').classList.add('hidden'); }
const centerAtm = wrap => { const row = wrap.querySelector('tr.atm'); if (row) wrap.scrollTop = row.offsetTop - wrap.clientHeight / 2 + row.offsetHeight / 2; };

// ---------- charts (canvas, no dependencies) ----------
function niceTicks(min, max, n = 5) {
  if (!(max > min)) { min -= 1; max += 1; }
  const step0 = (max - min) / n, mag = Math.pow(10, Math.floor(Math.log10(step0)));
  const norm = step0 / mag;
  const step = (norm <= 1 ? 1 : norm <= 2 ? 2 : norm <= 2.5 ? 2.5 : norm <= 5 ? 5 : 10) * mag;
  const ticks = [];
  for (let v = Math.floor(min / step) * step; v <= max + step * 1e-6; v += step) ticks.push(Math.round(v * 1e6) / 1e6);
  return ticks;
}
class LineChart {
  constructor(cv, opts = {}) {
    this.cv = cv; this.ctx = cv.getContext('2d'); this.opts = opts; this.data = null; this.hover = null;
    cv.addEventListener('mousemove', e => { if (!this.data || !this.data.x.length) return; this.hover = this.idxAt(e); this.draw(); this.tipFor(e); });
    cv.addEventListener('mouseleave', () => { this.hover = null; this.draw(); hideTip(); });
    cv.addEventListener('click', () => { if (this.data && this.data.onClick && this.hover != null) this.data.onClick(this.hover); });
    new ResizeObserver(() => this.draw()).observe(cv);
  }
  setData(d) { this.data = d; this.hover = null; this.draw(); }
  idxAt(e) { if (!this.geo) return null; const r = this.cv.getBoundingClientRect(); const n = this.data.x.length; return Math.max(0, Math.min(n - 1, Math.round((e.clientX - r.left - this.geo.l) / this.geo.w * (n - 1)))); }
  draw() {
    const cv = this.cv, dpr = window.devicePixelRatio || 1, W = cv.clientWidth, H = cv.clientHeight;
    if (!W || !H) return;
    cv.width = W * dpr; cv.height = H * dpr;
    const ctx = this.ctx; ctx.setTransform(dpr, 0, 0, dpr, 0, 0); ctx.clearRect(0, 0, W, H);
    const d = this.data;
    if (!d || !d.x.length) { ctx.fillStyle = '#8a9ab5'; ctx.font = '13px Inter, system-ui, sans-serif'; ctx.textAlign = 'center'; ctx.fillText(d && d.empty || 'No data', W / 2, H / 2); return; }
    const hasR = d.series.some(s => s.axis === 'R');
    const l = 64, r = W - (hasR ? 64 : 16), t = (d.markers && d.markers.length) ? 32 : 16, b = H - 28, w = r - l, h = b - t;
    let lo = Infinity, hi = -Infinity;
    for (const s of d.series) { if (s.axis === 'R') continue; for (const v of s.y) if (v != null) { lo = Math.min(lo, v); hi = Math.max(hi, v); } }
    if (!isFinite(lo)) { lo = 0; hi = 1; }
    if (lo > 0 && this.opts.includeZero) lo = 0; if (hi < 0 && this.opts.includeZero) hi = 0;
    const pad = (hi - lo) * 0.08 || Math.abs(hi) * 0.05 || 1; lo -= pad; hi += pad;
    const lt = niceTicks(lo, hi, 5); lo = lt[0]; hi = lt[lt.length - 1];
    let rlo = 0, rhi = 1, rt = [];
    const right = d.series.filter(s => s.axis === 'R');
    if (right.length) { let a = Infinity, bb = -Infinity; for (const s of right) for (const v of s.y) if (v != null) { a = Math.min(a, v); bb = Math.max(bb, v); } const p = (bb - a) * 0.08 || 1; rt = niceTicks(a - p, bb + p, 5); rlo = rt[0]; rhi = rt[rt.length - 1]; }
    const n = d.x.length;
    const X = i => l + (n > 1 ? i * w / (n - 1) : w / 2);
    const YL = v => b - (v - lo) / (hi - lo) * h, YR = v => b - (v - rlo) / (rhi - rlo) * h;
    this.geo = { l, w };
    ctx.font = '11px Inter, system-ui, sans-serif'; ctx.textBaseline = 'middle'; ctx.lineWidth = 1;
    for (const v of lt) { const y = YL(v); ctx.strokeStyle = '#1b2740'; ctx.beginPath(); ctx.moveTo(l, y); ctx.lineTo(r, y); ctx.stroke(); ctx.fillStyle = '#8a9ab5'; ctx.textAlign = 'right'; ctx.fillText(this.fmtL(v), l - 8, y); }
    if (right.length) for (const v of rt) { ctx.fillStyle = '#8a9ab5'; ctx.textAlign = 'left'; ctx.fillText(this.fmtR(v), r + 8, YR(v)); }
    const step = Math.max(1, Math.ceil(n / Math.max(3, Math.floor(w / 95))));
    ctx.textAlign = 'center'; ctx.fillStyle = '#8a9ab5';
    let tickIdx = d.xTicks;
    if (!tickIdx) { tickIdx = []; for (let i = 0; i < n; i += step) tickIdx.push(i); }
    for (const i of tickIdx) if (d.x[i]) ctx.fillText(d.x[i], X(i), b + 14);
    for (const [mi, m] of (d.markers || []).entries()) {
      const x = X(m.i); ctx.strokeStyle = m.color; ctx.setLineDash([4, 4]); ctx.beginPath(); ctx.moveTo(x, t); ctx.lineTo(x, b); ctx.stroke(); ctx.setLineDash([]);
      if (m.label) {
        const row = m.row != null ? m.row : mi % 2;
        ctx.fillStyle = m.color; ctx.textAlign = m.align === 'right' ? 'right' : 'left';
        ctx.fillText(m.label, x + (m.align === 'right' ? -6 : 6), t + row * 13);
      }
    }
    for (const s of d.series) {
      const Y = s.axis === 'R' ? YR : YL; const pts = s.y.map((v, i) => [X(i), v == null ? null : Y(v)]);
      if (s.fill === 'zero') {
        const y0 = Y(0);
        for (const [col, top, bot] of [['rgba(34,197,94,0.18)', t, y0], ['rgba(239,68,68,0.18)', y0, b]]) {
          ctx.save(); ctx.beginPath(); ctx.rect(l, top, w, bot - top); ctx.clip();
          ctx.beginPath(); ctx.moveTo(pts[0][0], y0); for (const p of pts) ctx.lineTo(p[0], p[1]); ctx.lineTo(pts[pts.length - 1][0], y0); ctx.closePath();
          ctx.fillStyle = col; ctx.fill(); ctx.restore();
        }
      }
      if (s.fill === 'bottom') { ctx.beginPath(); ctx.moveTo(pts[0][0], b); for (const p of pts) ctx.lineTo(p[0], p[1]); ctx.lineTo(pts[pts.length - 1][0], b); ctx.closePath(); ctx.fillStyle = s.fillColor || 'rgba(59,130,246,0.12)'; ctx.fill(); }
      ctx.beginPath(); ctx.lineWidth = s.width || 2; ctx.strokeStyle = s.color; ctx.setLineDash(s.dash || []);
      let started = false;
      for (const p of pts) { if (p[1] == null) { started = false; continue; } if (!started) { ctx.moveTo(p[0], p[1]); started = true; } else ctx.lineTo(p[0], p[1]); }
      ctx.stroke(); ctx.setLineDash([]);
    }
    if (lo < 0 && hi > 0) { ctx.strokeStyle = '#4a5b7a'; ctx.beginPath(); ctx.moveTo(l, YL(0)); ctx.lineTo(r, YL(0)); ctx.stroke(); }
    if (this.hover != null && this.hover < n) {
      const x = X(this.hover); ctx.strokeStyle = 'rgba(255,255,255,0.25)'; ctx.beginPath(); ctx.moveTo(x, t); ctx.lineTo(x, b); ctx.stroke();
      for (const s of d.series) { const v = s.y[this.hover]; if (v == null) continue; const Y = s.axis === 'R' ? YR : YL; ctx.fillStyle = s.color; ctx.beginPath(); ctx.arc(x, Y(v), 4, 0, Math.PI * 2); ctx.fill(); }
    }
  }
  tipFor(e) {
    const d = this.data, i = this.hover; if (i == null || i >= d.x.length) return;
    let html = `<div class="t">${d.xt ? d.xt(i) : esc(d.x[i])}</div>`;
    for (const s of d.series) { const v = s.y[i]; html += `<div class="row"><span><span class="sw" style="background:${s.color}"></span>${s.name}</span><b>${v == null ? '—' : (s.fmt ? s.fmt(v) : v)}</b></div>`; }
    if (d.extra) html += d.extra(i);
    showTip(html, e);
  }
}
class BarChart {
  constructor(cv) {
    this.cv = cv; this.ctx = cv.getContext('2d'); this.data = null; this.hover = null;
    cv.addEventListener('mousemove', e => { if (!this.data) return; this.hover = this.idxAt(e); this.draw(); this.tipFor(e); });
    cv.addEventListener('mouseleave', () => { this.hover = null; this.draw(); hideTip(); });
    cv.addEventListener('click', () => { if (this.data && this.data.onClick && this.hover != null) this.data.onClick(this.hover); });
    new ResizeObserver(() => this.draw()).observe(cv);
  }
  setData(d) { this.data = d; this.hover = null; this.draw(); }
  idxAt(e) { if (!this.geo) return null; const r = this.cv.getBoundingClientRect(); const n = this.data.x.length; const bw = this.geo.w / n; return Math.max(0, Math.min(n - 1, Math.floor((e.clientX - r.left - this.geo.l) / bw))); }
  draw() {
    const cv = this.cv, dpr = window.devicePixelRatio || 1, W = cv.clientWidth, H = cv.clientHeight; if (!W || !H) return;
    cv.width = W * dpr; cv.height = H * dpr; const ctx = this.ctx; ctx.setTransform(dpr, 0, 0, dpr, 0, 0); ctx.clearRect(0, 0, W, H);
    const d = this.data; if (!d || !d.x.length) return;
    const l = 64, r = W - 16, t = 10, b = H - 28, w = r - l, h = b - t; this.geo = { l, w };
    ctx.font = '11px Inter, system-ui, sans-serif'; ctx.textBaseline = 'middle';
    const n = d.x.length, bw = w / n;
    const step = Math.max(1, Math.ceil(n / Math.max(3, Math.floor(w / 70))));
    ctx.textAlign = 'center'; ctx.fillStyle = '#8a9ab5';
    if (d.signed) {
      const lo = Math.min(0, ...d.a), hi = Math.max(0, ...d.a); const ticks = niceTicks(lo, hi, 4);
      const y0 = ticks[0], y1 = ticks[ticks.length - 1]; const Y = v => b - (v - y0) / (y1 - y0) * h;
      for (const v of ticks) { const y = Y(v); ctx.strokeStyle = v === 0 ? '#4a5b7a' : '#1b2740'; ctx.beginPath(); ctx.moveTo(l, y); ctx.lineTo(r, y); ctx.stroke(); ctx.fillStyle = '#8a9ab5'; ctx.textAlign = 'right'; ctx.fillText(this.fmtY ? this.fmtY(v) : INR.format(v), l - 8, y); }
      for (let i = 0; i < n; i++) {
        const v = d.a[i]; if (!v) continue; const x = l + bw * i; const on = this.hover === i;
        ctx.fillStyle = v > 0 ? `rgba(34,197,94,${on ? 1 : 0.75})` : `rgba(239,68,68,${on ? 1 : 0.75})`;
        const yv = Y(v), yz = Y(0); ctx.fillRect(x + bw * 0.12, Math.min(yv, yz), Math.max(1, bw * 0.76), Math.abs(yv - yz));
      }
      for (let i = 0; i < n; i += step) ctx.fillText(d.x[i], l + bw * (i + 0.5), b + 14);
      return;
    }
    const max = Math.max(1, ...d.a, ...d.b); const ticks = niceTicks(0, max * 1.05, 4); const hi = ticks[ticks.length - 1];
    const Y = v => b - v / hi * h;
    for (const v of ticks) { const y = Y(v); ctx.strokeStyle = '#1b2740'; ctx.beginPath(); ctx.moveTo(l, y); ctx.lineTo(r, y); ctx.stroke(); ctx.fillStyle = '#8a9ab5'; ctx.textAlign = 'right'; ctx.fillText(fmtOI(v), l - 8, y); }
    for (let i = 0; i < n; i += step) ctx.fillText(d.x[i], l + bw * (i + 0.5), b + 14);
    for (let i = 0; i < n; i++) {
      const x = l + bw * i; const al = this.hover === i ? 0.95 : 0.7;
      ctx.fillStyle = `rgba(34,197,94,${al})`; const ah = (d.a[i] || 0) / hi * h; ctx.fillRect(x + bw * 0.08, b - ah, bw * 0.38, ah);
      ctx.fillStyle = `rgba(239,68,68,${al})`; const bh = (d.b[i] || 0) / hi * h; ctx.fillRect(x + bw * 0.54, b - bh, bw * 0.38, bh);
    }
  }
  tipFor(e) {
    const i = this.hover, d = this.data; if (i == null) return;
    if (d.signed) { const t = d.trades[i]; return showTip(`<div class="t">Entry ${fmtDate(t.d)}</div><div class="row"><span>Expiry</span><b>${fmtDate(t.e, false)}</b></div><div class="row"><span>Net premium</span><b>${fmtMoney(Math.abs(t.net))} ${t.net > 0 ? 'credit' : 'debit'}</b></div><div class="row"><span>P&L at expiry</span><b class="${cls(t.pnl)}">${fmtMoney(t.pnl, true)}</b></div><div class="row"><span>Return</span><b class="${cls(t.ret)}">${fmtPct(t.ret)}</b></div><div class="muted">Click karke is date par strategy kholo</div>`, e); }
    showTip(`<div class="t">Strike ${d.x[i]}</div><div class="row"><span><span class="sw" style="background:#22c55e"></span>${d.aName}</span><b>${fmtOI(d.a[i])}</b></div><div class="row"><span><span class="sw" style="background:#ef4444"></span>${d.bName}</span><b>${fmtOI(d.b[i])}</b></div>`, e);
  }
}
const payoffChart = new LineChart($('#payoffChart'), { includeZero: true });
const equityChart = new LineChart($('#equityChart'), { includeZero: true });
const eodChart = new LineChart($('#eodChart'));
const oiChart = new BarChart($('#oiChart'));
const repeatChart = new BarChart($('#repeatChart')); repeatChart.fmtY = v => fmtMoney(v);
equityChart.fmtR = v => INR.format(v); eodChart.fmtL = v => INR.format(v); payoffChart.fmtL = v => fmtMoney(v);

// ---------- state / API ----------
let IDX = null;
const IDX_CACHE = {};
let LV = null;                                             // live-session status: is the market open, which date is today
const S = { sym: 'NIFTY', step: 50, entry: null, entryTime: 'open', expiry: null, expiryLocked: false, exitMode: 'expiry', exit: '', legs: [], width: 300, preset: 'bull-call', fromPreset: true, chainSteps: 'all', day: null, bt: null, hist: null, eodRange: 'ALL', eodMonth: '', eodPage: 0 };
const API = {
  index: sym => fetch('/api/index?sym=' + sym).then(r => r.json()),
  day: (sym, d, expiry, meta) => { const p = new URLSearchParams({ sym, date: d }); if (expiry) p.set('expiry', expiry); if (meta) p.set('meta', '1'); return fetch('/api/day?' + p).then(r => r.json()); },
  backtest: p => fetch('/api/backtest?' + new URLSearchParams(Object.assign({ sym: S.sym }, p))).then(r => r.json()),
  repeat: p => fetch('/api/repeat?' + new URLSearchParams(Object.assign({ sym: S.sym }, p))).then(r => r.json()),
  simRange: p => fetch('/api/sim/range?' + new URLSearchParams(Object.assign({ sym: S.sym }, p))).then(r => r.json()),
  simLive: p => fetch('/api/sim/live?' + new URLSearchParams(Object.assign({ sym: S.sym }, p))).then(r => r.json()),
};
const L = (t, k, s, q = 1) => ({ t, k, s, q });
const PRESETS = {
  'long-call': { name: 'Long Call (Bullish)', build: a => [L('CE', a, 1)] },
  'long-put': { name: 'Long Put (Bearish)', build: a => [L('PE', a, 1)] },
  'bull-call': { name: 'Bull Call Spread', build: (a, w) => [L('CE', a, 1), L('CE', a + w, -1)] },
  'bear-put': { name: 'Bear Put Spread', build: (a, w) => [L('PE', a, 1), L('PE', a - w, -1)] },
  'bull-put': { name: 'Bull Put Spread (Sell Put)', build: (a, w) => [L('PE', a, -1), L('PE', a - w, 1)] },
  'bear-call': { name: 'Bear Call Spread (Sell Call)', build: (a, w) => [L('CE', a, -1), L('CE', a + w, 1)] },
  'short-straddle': { name: 'Short Straddle (Sell ATM CE + PE)', build: a => [L('CE', a, -1), L('PE', a, -1)] },
  'long-straddle': { name: 'Long Straddle (Buy ATM CE + PE)', build: a => [L('CE', a, 1), L('PE', a, 1)] },
  'short-strangle': { name: 'Short Strangle (Sell OTM CE + PE)', build: (a, w) => [L('CE', a + w, -1), L('PE', a - w, -1)] },
  'iron-condor': { name: 'Iron Condor', build: (a, w) => [L('CE', a + 2 * w, 1), L('CE', a + w, -1), L('PE', a - w, -1), L('PE', a - 2 * w, 1)] },
  'iron-butterfly': { name: 'Iron Butterfly', build: (a, w) => [L('CE', a + 2 * w, 1), L('CE', a, -1), L('PE', a, -1), L('PE', a - 2 * w, 1)] },
  'custom': { name: 'Custom — chain se legs chuno', build: null },
};
const atmOf = spot => Math.round(spot / S.step) * S.step;

// ---------- strategy tab ----------
let loadSeq = 0;
let chainScrollToAtm = false;
async function loadEntryDay(remapAtm) {
  const seq = ++loadSeq; busy();
  try {
    let d = await API.day(S.sym, S.entry, null, true);
    if (seq !== loadSeq) return;
    if (d.error) { $('#chainMeta').textContent = d.error; return; }
    const sel = $('#expiry');
    sel.innerHTML = d.e.map(e => `<option value="${e}">${expLabel(e, d.d)}</option>`).join('');
    // default: the first expiry ~3+ weeks out that lists enough strikes to build a strategy
    if (!S.expiryLocked || !d.e.includes(S.expiry)) S.expiry = d.e.find((e, i) => dayDiff(d.d, e) >= 21 && d.ns[i] >= 40) || d.e.find(e => dayDiff(d.d, e) >= 21) || d.e[d.e.length - 1];
    sel.value = S.expiry; $('#expiryDate').value = S.expiry;
    d = await API.day(S.sym, S.entry, S.expiry);
    if (seq !== loadSeq) return;
    if (d.error) { $('#chainMeta').textContent = d.error; return; }
    S.day = d;
    if (remapAtm != null) { const a = atmOf(d.s); S.legs = S.legs.map(l => Object.assign({}, l, { k: l.k - remapAtm + a })); }
    $('#chainMeta').textContent = d.live ? `${S.sym} ${INR2.format(d.s)} · ${fmtDate(d.d)} · live (${clock(d.asof)} IST tak) · aaj ke modelled price` : `${S.sym} ${INR2.format(d.s)} · ${fmtDate(d.d)}`;
    const xi = $('#exitDate'); xi.min = d.d; xi.max = d.live ? d.d : (S.expiry <= IDX.last ? S.expiry : IDX.last);
    if (d.live) { xi.value = d.d; S.exit = d.d; }               // today: no calendar row yet, the exit is the live session itself
    else { const i0 = IDX.days.findIndex(r => r[0] === d.d), i1 = Math.max(i0, IDX.days.findIndex(r => r[0] === xi.max));
      xi.value = IDX.days[Math.min(i1, i0 + Math.ceil((i1 - i0) / 2))][0]; S.exit = xi.value; }
    chainScrollToAtm = true; syncLiveEntry();
    if (S.fromPreset) applyPreset(); else { renderChain(); renderLegs(); runBacktest(); }
  } finally { idle(); }
}
function applyPreset() {
  const p = PRESETS[S.preset]; const a = atmOf(S.day.s);
  if (p.build) { S.legs = p.build(a, S.width); S.fromPreset = true; }
  renderChain(); renderLegs(); runBacktest();
}
function chainMaps(d, expIdx) {
  const cm = new Map(), pm = new Map(), cpc = new Map(), ppc = new Map();
  d.c.forEach((r, i) => { if (r[0] === expIdx) { cm.set(r[1], r); cpc.set(r[1], d.pc[i]); } });
  d.p.forEach((r, i) => { if (r[0] === expIdx) { pm.set(r[1], r); ppc.set(r[1], d.pp[i]); } });
  return { cm, pm, cpc, ppc };
}
const legAt = (t, k) => S.legs.find(l => l.t === t && l.k === k);
const chgHtml = (row, prev) => { if (!row || prev == null) return '<td class="chg">—</td>'; const v = (row[5] / prev - 1) * 100; return `<td class="chg ${v >= 0 ? 'up' : 'dn'}">${fmtPct(v)}</td>`; };
function bsBtn(t, k, s, leg) {
  const on = leg && leg.s === s && leg.q > 0;
  return `<button class="${s > 0 ? 'b' : 's'} ${on ? 'on' : ''}" data-t="${t}" data-k="${k}" data-s="${s}">${on && leg.q > 1 ? leg.q : s > 0 ? 'B' : 'S'}</button>`;
}
function renderChain() {
  const d = S.day; const expIdx = d.e.indexOf(S.expiry); const a = atmOf(d.s);
  const { cm, pm, cpc, ppc } = chainMaps(d, expIdx);
  const strikes = [...new Set([...cm.keys(), ...pm.keys()])].sort((x, y) => x - y);
  const all = S.chainSteps === 'all', lo = a - S.chainSteps * S.step, hi = a + S.chainSteps * S.step;
  let html = '<table class="chain strategy"><thead><tr><th>Chg%</th><th>CE</th><th></th><th class="strike">Strike</th><th></th><th>PE</th><th>Chg%</th></tr></thead><tbody>';
  for (const k of strikes) {
    if (!all && (k < lo || k > hi)) continue;
    const c = cm.get(k), p = pm.get(k), cl = legAt('CE', k), pl = legAt('PE', k);
    html += `<tr class="${k === a ? 'atm' : ''}">${chgHtml(c, c ? cpc.get(k) : null)}<td class="px">${c ? fmtPx(c[5]) : '—'}</td><td><div class="bs">${bsBtn('CE', k, 1, cl)}${bsBtn('CE', k, -1, cl)}</div></td><td class="strike">${k}</td><td><div class="bs">${bsBtn('PE', k, 1, pl)}${bsBtn('PE', k, -1, pl)}</div></td><td class="px">${p ? fmtPx(p[5]) : '—'}</td>${chgHtml(p, p ? ppc.get(k) : null)}</tr>`;
  }
  $('#chainWrap').innerHTML = html + '</tbody></table>';
  if (chainScrollToAtm) { centerAtm($('#chainWrap')); chainScrollToAtm = false; }
}
function addLeg(t, k, s) {
  S.fromPreset = false; $('#preset').value = 'custom';
  const ex = legAt(t, k);
  if (!ex) S.legs.push({ t, k, s, q: 1 });
  else if (ex.s === s) ex.q++;
  else { ex.q--; if (ex.q <= 0) S.legs = S.legs.filter(l => l !== ex); }
  renderChain(); renderLegs(); runBacktest();
}
function renderLegs() {
  const bt = S.bt && !S.bt.error ? S.bt : null;
  const last = bt && bt.rows[bt.rows.length - 1];
  if (!S.legs.length) {
    $('#legsWrap').innerHTML = '<div class="empty">Abhi koi leg nahi hai.<br>Option chain mein <b>B</b> / <b>S</b> dabao ya ready-made strategy chuno.</div>';
    $('#legsSummary').innerHTML = ''; return;
  }
  let html = '<table class="legs"><thead><tr><th>Side</th><th>Type</th><th>Strike</th><th>Lots</th><th>Entry</th><th>P&amp;L</th><th></th></tr></thead><tbody>';
  S.legs.forEach((l, i) => {
    const bl = bt && bt.legs[i]; const e = bl ? bl.entry : null; const lp = last && last.p[i] != null ? last.p[i] : null;
    const pnl = bl && lp != null ? l.s * l.q * bt.lot * (lp - e) : null;
    html += `<tr><td><select data-i="${i}" data-f="s" class="sel-side"><option value="1" ${l.s > 0 ? 'selected' : ''}>Buy</option><option value="-1" ${l.s < 0 ? 'selected' : ''}>Sell</option></select></td><td><select data-i="${i}" data-f="t" class="sel-type"><option ${l.t === 'CE' ? 'selected' : ''}>CE</option><option ${l.t === 'PE' ? 'selected' : ''}>PE</option></select></td><td><input type="number" step="${S.step}" min="100" data-i="${i}" data-f="k" value="${l.k}"></td><td><input type="number" step="1" min="1" data-i="${i}" data-f="q" value="${l.q}"></td><td>${e == null ? '—' : fmtPx(e)}${bl && bl.model ? '<span class="muted">*</span>' : ''}</td><td>${pnl == null ? '—' : span(pnl, v => fmtMoney(v, true))}</td><td><button class="rm" data-i="${i}" title="Remove">×</button></td></tr>`;
  });
  $('#legsWrap').innerHTML = html + '</tbody></table>';
  const net = bt && bt.legs.length === S.legs.length ? bt.net : null;
  $('#legsSummary').innerHTML = `<span class="pill">Net premium: <b>${net == null ? '—' : fmtMoney(Math.abs(net))}</b> <span class="${net > 0 ? 'pos' : 'neg'}">${net > 0 ? 'Credit' : 'Debit'}</span></span><span class="pill">Lot size: <b>${bt ? bt.lot : '—'}</b></span>${bt && bt.capital ? `<span class="pill" title="${esc(bt.capitalNote)}">Capital (est.): <b>${fmtMoney(bt.capital)}</b></span>` : ''}${bt && bt.capitalHedgePremium > 0 ? `<span class="pill" title="Buy legs ka premium jo short legs ko hedge karta hai">Hedge ka premium: <b>${fmtMoney(bt.capitalHedgePremium)}</b></span>` : ''}${bt && bt.capitalUnhedged ? `<span class="pill" title="Agar short leg ke saath buy wali leg na hoti">Bina hedge ke short: <b>${fmtMoney(bt.capitalUnhedged)}</b></span>` : ''}<span class="pill">Expiry: <b>${fmtDate(S.expiry, false)}</b></span>${bt && bt.legs.some(l => l.model) ? '<span class="pill muted">* model price (contract ne us din trade nahi kiya)</span>' : ''}`;
}
let btSeq = 0;
function runBacktest() {
  clearTimeout(runBacktest.t);
  runBacktest.t = setTimeout(async () => {
    const seq = ++btSeq;
    if (!S.legs.length) { S.bt = null; renderBacktest(); renderPayoff(); renderLegs(); renderRepeat(null); return; }
    const p = { entry: S.entry, expiry: S.expiry, live: 1, legs: JSON.stringify(S.legs.map(l => ({ t: l.t, k: l.k, s: l.s, q: l.q }))) };
    if (S.day && S.day.live) p.etime = S.entryTime;   // live: follow an open position through today's session
    if (S.exitMode === 'custom' && S.exit) p.exit = S.exit;
    const r = await API.backtest(p);
    if (seq !== btSeq) return;
    S.bt = r; renderBacktest(); renderPayoff(); renderLegs(); runRepeat();
  }, 120);
}
const payoffAt = (spot, legs, lot) => legs.reduce((a, l) => a + l.s * l.q * lot * (Math.max(l.t === 'CE' ? spot - l.k : l.k - spot, 0) - l.entry), 0);
function renderBacktest() {
  const bt = S.bt;
  if (!bt || bt.error) {
    $('#btCards').innerHTML = ''; $('#btTableWrap').innerHTML = `<div class="empty">${bt && bt.error ? esc(bt.error) : 'Backtest yahan dikhega — pehle strategy banao.'}</div>`;
    $('#btMeta').textContent = ''; equityChart.setData({ x: [], series: [], empty: 'Strategy chuno' }); return;
  }
  const last = bt.rows[bt.rows.length - 1];
  $('#btMeta').textContent = bt.today
    ? `${fmtDate(bt.entry)} · aaj ka live session (${clock(bt.live.asof)} IST tak) · entry ${bt.openedAt === 555 ? 'market open (9:15)' : clock(bt.openedAt)} par · 1 lot = ${bt.lot}`
    : `${fmtDate(bt.entry)} → ${fmtDate(bt.exitDate)} · ${bt.expired ? 'expiry par settle' : bt.live ? `aaj ke live market ke saath (${clock(bt.live.asof)} IST tak)` : 'open (mark-to-market)'} · 1 lot = ${bt.lot}`;
  const cap = Math.abs(bt.net);
  const pct = v => cap ? (v / cap) * 100 : 0;
  $('#btCards').innerHTML = `
    <div class="card final"><div class="k">Final P&amp;L ${bt.expired ? '(expiry)' : bt.live ? '(abhi tak, live)' : '(MTM)'}</div><div class="v ${cls(last.pnl)}">${fmtMoney(last.pnl, true)}</div><div class="s">${bt.capital ? span(last.pnl / bt.capital * 100, fmtPct) + ' on capital' : ''}</div></div>
    <div class="card" title="${esc(bt.capitalNote || '')}"><div class="k">Capital required (est.)</div><div class="v">${fmtMoney(bt.capital)}</div><div class="s">${bt.capitalMode === 'premium' ? 'premium paid — sirf buy' : bt.capitalHedged ? 'max loss — short leg buy se hedged hai' : 'margin — bina hedge ke short'} · 1 lot</div></div>
    <div class="card"><div class="k">Max profit (hold mein)</div><div class="v pos">${fmtMoney(bt.maxProfit, true)}</div><div class="s">${bt.live ? 'aaj ke live session samet' : bt.days + ' din hold'}</div></div>
    <div class="card"><div class="k">Max loss (hold mein)</div><div class="v neg">${fmtMoney(bt.maxLoss, true)}</div><div class="s">drawdown ke waqt</div></div>
    <div class="card"><div class="k">${S.sym} entry → exit</div><div class="v">${INR.format(bt.rows[0].s)} → ${INR.format(last.s)}</div><div class="s">${span(last.s - bt.rows[0].s, v => fmtPts(v) + ' pts')}</div></div>
    <div class="card"><div class="k">Net premium</div><div class="v">${fmtMoney(Math.abs(bt.net))}</div><div class="s">${bt.net > 0 ? '<span class="pos">Credit (receive kiya)</span>' : '<span class="neg">Debit (pay kiya)</span>'} · ${bt.lot} per lot</div></div>`;
  equityChart.fmtL = v => fmtMoney(v);
  equityChart.setData({
    x: bt.rows.map(r => r.live ? clockShort(r.min) : fmtShort(r.d)), xt: i => `${fmtDate(bt.rows[i].d)}${bt.rows[i].live ? ' ' + clock(bt.rows[i].min) : ''}<br><span class="muted">${S.sym} ${INR2.format(bt.rows[i].s)} · VIX ${bt.rows[i].vix == null ? '—' : bt.rows[i].vix.toFixed(2)}</span>`,
    series: [
      { name: 'Cumulative P&L', y: bt.rows.map(r => r.pnl), color: '#60a5fa', fill: 'zero', fmt: v => fmtMoney(v, true) },
      { name: S.sym, y: bt.rows.map(r => r.s), color: '#f59e0b', axis: 'R', dash: [5, 4], width: 1.5, fmt: v => INR2.format(v) },
    ],
  });
  const legHead = bt.legs.map(l => `<th>${l.s > 0 ? 'B' : 'S'} ${l.t} ${l.k}</th>`).join('');
  let html = `<table class="bt"><thead><tr><th class="l">Date</th><th>${S.sym}</th><th>Day %</th>${legHead}<th>Day P&amp;L</th><th>Total P&amp;L</th></tr></thead><tbody>`;
  bt.rows.forEach((r, i) => {
    if (r.thin) return;                                    // live minutes: every 15th row in the table, all of them in the chart
    const prev = i ? bt.rows[i - 1] : null;
    const dayPnl = i ? r.pnl - prev.pnl : 0;
    html += `<tr><td class="l">${fmtDate(r.d)}${r.live ? ' ' + clock(r.min) + ' <span class="live-tag">live</span>' : ''}${r.m && !r.live ? '<span class="muted" title="Us din contract trade nahi hua — model price">*</span>' : ''}</td><td>${INR2.format(r.s)}</td><td>${prev ? span(r.s - prev.s, v => fmtPct(v / prev.s * 100)) : '—'}</td>${r.p.map(v => `<td>${fmtPx(v)}</td>`).join('')}<td>${i ? span(dayPnl, v => fmtMoney(v, true)) : '<span class="muted">entry</span>'}</td><td>${span(r.pnl, v => fmtMoney(v, true))}</td></tr>`;
  });
  $('#btTableWrap').innerHTML = html + '</tbody></table>';
  $('#btTableWrap').scrollTop = $('#btTableWrap').scrollHeight;
}
function renderPayoff() {
  const bt = S.bt;
  if (!bt || bt.error || !bt.legs.length) { payoffChart.setData({ x: [], series: [], empty: 'Payoff graph ke liye strategy chuno' }); $('#payoffStats').innerHTML = ''; $('#payoffMeta').textContent = ''; return; }
  const { legs, lot } = bt; const spot = S.day.s;
  const ks = legs.map(l => l.k);
  let lo = Math.floor((Math.min(spot, ...ks) - 30 * S.step) / S.step) * S.step, hi = Math.ceil((Math.max(spot, ...ks) + 30 * S.step) / S.step) * S.step;
  const N = 301, xs = [], ys = [], xTicks = [];
  for (let i = 0; i < N; i++) { xs.push(''); ys.push(payoffAt(lo + (hi - lo) * i / (N - 1), legs, lot)); }
  const tickStep = hi - lo > 6000 ? 1000 : 500;
  for (let m = Math.ceil(lo / tickStep) * tickStep; m <= hi; m += tickStep) { const i = Math.round((m - lo) / (hi - lo) * (N - 1)); xs[i] = INR.format(m); xTicks.push(i); }
  let maxP = Math.max(...ys), maxL = Math.min(...ys);
  const unboundedUp = ys[N - 1] > ys[N - 2] + 1e-6, unboundedDn = ys[0] < ys[1] - 1e-6;
  const bes = [];
  for (let i = 1; i < N; i++) { if (ys[i - 1] === 0) bes.push(lo + (hi - lo) * (i - 1) / (N - 1)); else if ((ys[i - 1] < 0) !== (ys[i] < 0)) { const f = ys[i - 1] / (ys[i - 1] - ys[i]); bes.push(lo + (hi - lo) * (i - 1 + f) / (N - 1)); } }
  const idxOf = v => Math.round((v - lo) / (hi - lo) * (N - 1));
  const markers = [{ i: idxOf(spot), color: '#60a5fa', label: 'Entry ' + INR.format(spot) }];
  const last = bt.rows[bt.rows.length - 1];
  if (last.s !== spot) markers.push({ i: idxOf(Math.max(lo, Math.min(hi, last.s))), color: '#f59e0b', label: 'Exit ' + INR.format(last.s) });
  for (const be of bes) markers.push({ i: idxOf(be), color: '#a78bfa', label: 'BE ' + INR.format(be) });
  markers.sort((a, b) => a.i - b.i).forEach((m, k) => { m.row = k % 2; });
  const lastM = markers[markers.length - 1]; if (lastM && lastM.i > N * 0.8) lastM.align = 'right';
  if (markers[0] && markers[0].i < N * 0.12) markers[0].align = 'left';
  payoffChart.setData({ x: xs, xTicks, xt: i => `${S.sym} expiry par ${INR.format(lo + (hi - lo) * i / (N - 1))}`, series: [{ name: 'P&L at expiry', y: ys, color: '#e6edf7', fill: 'zero', width: 2.2, fmt: v => fmtMoney(v, true) }], markers });
  $('#payoffMeta').textContent = `Expiry ${fmtDate(bt.expiry, false)} · ${legs.length} leg${legs.length > 1 ? 's' : ''} · lot ${lot}`;
  $('#payoffStats').innerHTML = `
    <div class="stat"><div class="k">Max profit</div><div class="v pos">${unboundedUp ? 'Unlimited' : fmtMoney(maxP)}</div></div>
    <div class="stat"><div class="k">Max loss</div><div class="v neg">${unboundedDn ? 'Unlimited' : fmtMoney(maxL)}</div></div>
    <div class="stat"><div class="k">Breakeven</div><div class="v">${bes.length ? bes.map(b => INR.format(b)).join(' / ') : '—'}</div></div>
    <div class="stat"><div class="k">Reward / Risk</div><div class="v">${unboundedUp || unboundedDn || maxL === 0 || maxP <= 0 ? '—' : (maxP / Math.abs(maxL)).toFixed(2) + 'x'}</div></div>`;
}

// ---------- repeat the same strategy on every historical date ----------
let rpSeq = 0;
async function runRepeat() {
  const seq = ++rpSeq;
  if (!S.legs.length) { renderRepeat(null); return; }
  const atm = atmOf(S.day.s);
  const p = { legs: JSON.stringify(S.legs.map(l => ({ t: l.t, off: l.k - atm, s: l.s, q: l.q }))), dte: dayDiff(S.entry, S.expiry), step: 2 };
  const r = await API.repeat(p);
  if (seq !== rpSeq) return;
  renderRepeat(r);
}
function renderRepeat(r) {
  if (!r) { $('#repeatCards').innerHTML = ''; $('#repeatMeta').textContent = ''; repeatChart.setData({ x: [], a: [] }); return; }
  if (r.error) { $('#repeatCards').innerHTML = `<div class="empty" style="grid-column:1/-1">${esc(r.error)}</div>`; $('#repeatMeta').textContent = ''; repeatChart.setData({ x: [], a: [] }); return; }
  const st = r.stats;
  $('#repeatMeta').textContent = `${st.n} trades · har 2nd trading day par entry (closing price) · expiry ≈ ${r.dte} din · strikes ATM se same door par · 1 lot`;
  $('#repeatCards').innerHTML = `
    <div class="card"><div class="k">Trades</div><div class="v">${st.n}</div><div class="s">${st.wins} profit · ${st.n - st.wins} loss</div></div>
    <div class="card"><div class="k">Win rate</div><div class="v ${st.winRate >= 50 ? 'pos' : 'neg'}">${st.winRate.toFixed(1)}%</div><div class="s">expiry tak hold karne par</div></div>
    <div class="card"><div class="k">Avg P&amp;L / trade</div><div class="v ${cls(st.avg)}">${fmtMoney(st.avg, true)}</div><div class="s">${st.avgRetCap != null ? `${span(st.avgRetCap, fmtPct)} on avg capital ${fmtMoney(st.avgCap)}` : `${span(st.avgRet, fmtPct)} avg return`}</div></div>
    <div class="card final"><div class="k">Total P&amp;L (sab trades)</div><div class="v ${cls(st.total)}">${fmtMoney(st.total, true)}</div><div class="s">best ${fmtMoney(st.best, true)} · worst ${fmtMoney(st.worst, true)}</div></div>
    <div class="card"><div class="k">Avg win / Avg loss</div><div class="v" style="font-size:15px"><span class="pos">${fmtMoney(st.avgWin, true)}</span> / <span class="neg">${fmtMoney(st.avgLoss, true)}</span></div><div class="s">profit factor: ${st.profitFactor == null ? (st.avgLoss === 0 ? '∞' : '—') : st.profitFactor.toFixed(2)}</div></div>`;
  repeatChart.setData({ x: r.trades.map(t => fmtShort(t.d)), a: r.trades.map(t => t.pnl), signed: true, trades: r.trades,
    onClick: i => { const t = r.trades[i]; const atmOld = atmOf(S.day.s); S.entry = t.d; $('#entryDate').value = t.d; S.expiryLocked = true; S.expiry = t.e; S.fromPreset = false; loadEntryDay(atmOld); } });
}

// ---------- EOD tab ----------
const eodRows = () => S.eodRange === 'ALL' ? IDX.days : IDX.days.slice(-{ '3M': 63, '6M': 126, '1Y': 252 }[S.eodRange]);
function renderEod() {
  const rows = eodRows();
  const first = rows[0], last = rows[rows.length - 1];
  const hi = rows.reduce((a, r) => Math.max(a, r[2]), -Infinity), lo = rows.reduce((a, r) => Math.min(a, r[3]), Infinity);
  const vix = rows.filter(r => r[5] != null); const avgVix = vix.reduce((a, r) => a + r[5], 0) / (vix.length || 1);
  eodChart.setData({
    x: rows.map(r => fmtShort(r[0])), xt: i => `${fmtDate(rows[i][0])}<br><span class="muted">O ${INR2.format(rows[i][1])} · H ${INR2.format(rows[i][2])} · L ${INR2.format(rows[i][3])} · VIX ${rows[i][5] == null ? '—' : rows[i][5].toFixed(2)}</span>`,
    series: [{ name: 'Close', y: rows.map(r => r[4]), color: '#60a5fa', fill: 'bottom', fmt: v => INR2.format(v) }],
  });
  const chg = (last[4] / first[4] - 1) * 100;
  $('#eodSummary').innerHTML = `
    <div class="stat"><div class="k">Period</div><div class="v" style="font-size:13px">${fmtDate(first[0], false)} → ${fmtDate(last[0], false)}</div></div>
    <div class="stat"><div class="k">Start close</div><div class="v">${INR2.format(first[4])}</div></div>
    <div class="stat"><div class="k">Latest close</div><div class="v">${INR2.format(last[4])}</div></div>
    <div class="stat"><div class="k">Change</div><div class="v ${cls(chg)}">${span(last[4] - first[4], v => fmtPts(v))}<br><span style="font-size:12px">${fmtPct(chg)}</span></div></div>
    <div class="stat"><div class="k">Period high / low</div><div class="v" style="font-size:13px">${INR.format(hi)} / ${INR.format(lo)}</div></div>
    ${vix.length ? `<div class="stat"><div class="k">Avg India VIX</div><div class="v">${avgVix.toFixed(2)}</div></div>` : `<div class="stat"><div class="k">Underlying</div><div class="v" style="font-size:13px">${IDX.name}</div></div>`}`;
  // table
  const months = [...new Set(IDX.days.map(r => r[0].slice(0, 7)))].reverse();
  const ms = $('#eodMonth');
  if (ms.options.length !== months.length + 1) { ms.innerHTML = '<option value="">All months</option>' + months.map(m => `<option value="${m}">${MONTHS[+m.slice(5) - 1]} ${m.slice(0, 4)}</option>`).join(''); ms.value = S.eodMonth; }
  let list = S.eodMonth ? IDX.days.filter(r => r[0].startsWith(S.eodMonth)) : IDX.days;
  list = list.slice().reverse();
  const PER = 40, pages = Math.max(1, Math.ceil(list.length / PER)); S.eodPage = Math.min(S.eodPage, pages - 1);
  const view = list.slice(S.eodPage * PER, S.eodPage * PER + PER);
  let html = '<table><thead><tr><th class="l">Date</th><th>Open</th><th>High</th><th>Low</th><th>Close</th><th>Change</th><th>Change %</th><th>India VIX</th></tr></thead><tbody>';
  view.forEach((r, i) => {
    const j = IDX.days.indexOf(r); const prev = j > 0 ? IDX.days[j - 1] : null;
    html += `<tr><td class="l">${fmtDate(r[0])}</td><td>${INR2.format(r[1])}</td><td>${INR2.format(r[2])}</td><td>${INR2.format(r[3])}</td><td><b>${INR2.format(r[4])}</b></td><td>${prev ? span(r[4] - prev[4], v => fmtPts(v)) : '—'}</td><td>${prev ? span(r[4] - prev[4], v => fmtPct(v / prev[4] * 100)) : '—'}</td><td>${r[5] == null ? '—' : r[5].toFixed(2)}</td></tr>`;
  });
  $('#eodCount').textContent = `${list.length} trading days · page ${S.eodPage + 1}/${pages}`;
  $('#eodTableWrap').innerHTML = html + '</tbody></table>';
  $('#eodPager').innerHTML = `<button class="ghost" data-p="-1" ${S.eodPage === 0 ? 'disabled' : ''}>‹ Prev</button><button class="ghost" data-p="1" ${S.eodPage >= pages - 1 ? 'disabled' : ''}>Next ›</button>`;
}

// ---------- historical chain tab ----------
let histSeq = 0;
async function loadHistDay(date, keepExpiry) {
  const seq = ++histSeq; busy('Option chain load ho raha hai…');
  try {
    const meta = await API.day(S.sym, date, null, true);
    if (seq !== histSeq) return;
    if (meta.error) { S.hist = meta; $('#histKpis').innerHTML = `<div class="empty" style="grid-column:1/-1">${esc(meta.error)}</div>`; return; }
    const sel = $('#histExpiry'), prev = keepExpiry ? +sel.value : 0;
    sel.innerHTML = meta.e.map((e, i) => `<option value="${i}">${expLabel(e, meta.d)}</option>`).join('');
    sel.value = String(keepExpiry && prev < meta.e.length ? prev : 0);
    const d = await API.day(S.sym, date, meta.e[+sel.value]);
    if (seq !== histSeq) return;
    S.hist = d;
    renderHist();
  } finally { idle(); }
}
function maxPain(cm, pm) {
  const strikes = [...new Set([...cm.keys(), ...pm.keys()])].sort((a, b) => a - b);
  let best = null, bestV = Infinity;
  for (const K of strikes) {
    let total = 0;
    for (const [k, r] of cm) total += r[7] * Math.max(K - k, 0);
    for (const [k, r] of pm) total += r[7] * Math.max(k - K, 0);
    if (total < bestV) { bestV = total; best = K; }
  }
  return best;
}
function renderHist() {
  const d = S.hist; if (!d || d.error) return;
  const expIdx = +$('#histExpiry').value; const a = atmOf(d.s);
  const { cm, pm, cpc, ppc } = chainMaps(d, expIdx);
  const strikes = [...new Set([...cm.keys(), ...pm.keys()])].sort((x, y) => x - y);
  const near = strikes.filter(k => Math.abs(k / d.s - 1) <= 0.10);
  const cOI = [...cm.values()].reduce((s, r) => s + r[7], 0), pOI = [...pm.values()].reduce((s, r) => s + r[7], 0);
  const mp = maxPain(cm, pm);
  $('#histKpis').innerHTML = `
    <div class="stat"><div class="k">${S.sym} close</div><div class="v">${INR2.format(d.s)}</div><div class="s">${fmtDate(d.d)}</div></div>
    <div class="stat"><div class="k">India VIX</div><div class="v">${d.vix == null ? '—' : d.vix.toFixed(2)}</div></div>
    <div class="stat"><div class="k">Expiry</div><div class="v" style="font-size:13px">${fmtDate(d.e[expIdx], false)}</div><div class="s">${dayDiff(d.d, d.e[expIdx])} din baaki · lot ${d.lot}</div></div>
    <div class="stat"><div class="k">Put / Call OI</div><div class="v">${cOI ? (pOI / cOI).toFixed(2) : '—'}</div><div class="s">${fmtOI(pOI)} / ${fmtOI(cOI)}</div></div>
    <div class="stat"><div class="k">Max pain strike</div><div class="v">${INR.format(mp)}</div></div>
    <div class="stat"><div class="k">Strategy test</div><div class="v" style="font-size:13px"><button class="ghost" id="useDate">Is date par backtest karo →</button></div></div>`;
  $('#useDate').onclick = () => { S.entry = d.d; $('#entryDate').value = d.d; S.fromPreset = false; S.expiryLocked = false; loadEntryDay(); switchTab('strategy'); window.scrollTo({ top: 0, behavior: 'smooth' }); };
  oiChart.setData({ x: near.map(String), a: near.map(k => cm.get(k)?.[7] || 0), b: near.map(k => pm.get(k)?.[7] || 0), aName: 'Call OI', bName: 'Put OI' });
  let html = '<table class="chain"><thead><tr><th>OI</th><th>Chg%</th><th>Vol</th><th>CE close</th><th class="strike">Strike</th><th>PE close</th><th>Vol</th><th>Chg%</th><th>OI</th></tr></thead><tbody>';
  for (const k of near) {
    const c = cm.get(k), p = pm.get(k);
    html += `<tr class="${k === a ? 'atm' : ''}"><td class="oi">${fmtOI(c ? c[7] : null)}</td>${chgHtml(c, c ? cpc.get(k) : null)}<td class="oi">${fmtOI(c ? c[8] : null)}</td><td class="px">${c ? fmtPx(c[5]) : '—'}</td><td class="strike">${k}</td><td class="px">${p ? fmtPx(p[5]) : '—'}</td><td class="oi">${fmtOI(p ? p[8] : null)}</td>${chgHtml(p, p ? ppc.get(k) : null)}<td class="oi">${fmtOI(p ? p[7] : null)}</td></tr>`;
  }
  $('#histChainWrap').innerHTML = html + '</tbody></table>';
}

function normCdf(x) { const t = 1 / (1 + 0.2316419 * Math.abs(x)); const d = 0.3989422804 * Math.exp(-x * x / 2); const p = d * t * (0.31938153 + t * (-0.356563782 + t * (1.781477937 + t * (-1.821255978 + t * 1.330274429)))); return x > 0 ? 1 - p : p; }
function bsPrice(S, K, T, r, sig, t, b = r) {
  if (T <= 0) return Math.max(t === 'CE' ? S - K : K - S, 0);
  const sq = sig * Math.sqrt(T), d1 = (Math.log(S / K) + (b + sig * sig / 2) * T) / sq, d2 = d1 - sq, df = Math.exp((b - r) * T);
  return t === 'CE' ? S * df * normCdf(d1) - K * Math.exp(-r * T) * normCdf(d2) : K * Math.exp(-r * T) * normCdf(-d2) - S * df * normCdf(-d1);
}
// ---------- live update status (the server adds each new trading day after market close) ----------
async function loadLiveStatus() {
  const el = $('#liveStatus'); if (!el) return;
  try {
    const st = await fetch('/api/update-status').then(r => r.json());
    fetch('/api/sim/live?' + new URLSearchParams({ sym: S.sym })).then(r => r.json()).then(lv => { if (lv && !lv.error && (!LV || lv.open !== LV.open || lv.today !== LV.today)) { LV = lv; syncLiveEntry(); } }).catch(() => {});
    const ist = st.lastRun ? new Date(Date.parse(st.lastRun) + 5.5 * 3600000).toISOString().slice(11, 16) + ' IST' : '';
    const known = (st.errors || []).filter(e => !/^CRUDEOIL.*HTTP 403/.test(e));     // MCX refuses non-browser clients: known limitation
    let text, cls = 'ok';
    if (st.running) { text = 'Naya data download ho raha hai…'; cls = 'busy'; }
    else if (known.length) { text = `Auto-update ON · naya data abhi available nahi (bhavcopy shaam 7:30 ke baad aata hai) · pichhla run ${ist}`; cls = 'warn'; }
    else if (st.added && st.added.length) text = `Auto-update ON · naya data juda: ${st.added.join(', ')} · pichhla run ${ist}`;
    else text = `Auto-update ON · data latest hai · pichhla run ${ist}`;
    el.className = 'live-status ' + cls; el.title = (st.errors || []).join('\n'); el.innerHTML = `<span class="dot"></span>${esc(text)}`;
    // a day that arrived after this page loaded: extend the calendar without disturbing the open tab
    const fresh = IDX ? (st.added || []).filter(x => x.startsWith(S.sym + ' ')).map(x => x.slice(S.sym.length + 1)).filter(d => d > IDX.last) : [];
    if (fresh.length) await refreshCalendar();
    clearTimeout(loadLiveStatus.t);
    loadLiveStatus.t = setTimeout(loadLiveStatus, st.running ? 10000 : 2 * 60 * 1000);   // poll quickly while a download is in progress
  } catch (e) { el.className = 'live-status warn'; el.innerHTML = '<span class="dot"></span>Auto-update status nahi mila'; }
  clearTimeout(loadLiveStatus.t);
  loadLiveStatus.t = setTimeout(loadLiveStatus, 60000);
}
// reload the trading calendar after the live updater added newer days
async function refreshCalendar() {
  const oldLast = IDX.last;
  IDX = await API.index(S.sym); IDX_CACHE[S.sym] = IDX;
  if (IDX.last <= oldLast) return;
  $('#dataBadge').textContent = `Real ${S.sym === 'NIFTY' ? 'NSE' : S.sym === 'SENSEX' ? 'BSE' : 'MCX'} closing data · ${fmtDate(IDX.first, false)} → ${fmtDate(IDX.last, false)} · ${IDX.count} trading days`;
  for (const id of ['#entryDate', '#histDate']) { const el = $(id); if (el) { el.max = IDX.last; } }
  if (S.day && S.expiry <= IDX.last) $('#exitDate').max = S.expiry;
  if (SIM.days.length && SIM.end === oldLast) { SIM.end = simMaxEnd(); simLoad(); }
}

// ---------- simulator: option chain + open interest for any back date / back-dated expiry ----------
const SIM = { start: null, end: null, expiry: null, tf: 60, speed: 3, days: [], ticks: [], cur: 0, timer: null, pos: [], lots: 1, range: 'all', expiries: [], live: false, seq: 0, target: null, stoploss: null, armed: true, note: '' };
const simSpotChart = new LineChart($('#simSpotChart')), itOiBar = new BarChart($('#itOiBar')), itOiLine = new LineChart($('#itOiLine'));
simSpotChart.fmtL = v => INR2.format(v); simSpotChart.fmtR = v => fmtMoney(v); itOiLine.fmtL = v => fmtOI(v); itOiLine.fmtR = v => v.toFixed(2);
const TFS = [[1, '1 min'], [5, '5 min'], [15, '15 min'], [30, '30 min'], [60, '1 hour'], ['D', '1 day']];
const nearestIdx = (arr, v) => { let b = 0, bd = Infinity; arr.forEach((x, j) => { const d = Math.abs(x - v); if (d < bd) { bd = d; b = j; } }); return b; };
// minute of day of bar i: every session runs from doc.so (open) to doc.sc (close), e.g. 9:15-15:30 for indices, 9:00-23:30 for MCX
const barMin = (doc, i) => doc.step === 0 ? (doc.sc || 15 * 60 + 30) : i >= doc.s.length - 1 ? (doc.live ? doc.asof : (doc.sc || 15 * 60 + 30)) : (doc.so || 9 * 60 + 15) + i * doc.step;
const clock = m => { const h = Math.floor(m / 60), mm = m % 60; return `${h % 12 || 12}:${String(mm).padStart(2, '0')} ${h < 12 ? 'AM' : 'PM'}`; };
const clockAmp = m => { const h = Math.floor(m / 60), mm = m % 60; return `${h % 12 || 12}:${String(mm).padStart(2, '0')}${h < 12 ? 'a' : 'p'}`; };
const clockShort = m => { const h = Math.floor(m / 60), mm = m % 60; return `${h % 12 || 12}:${String(mm).padStart(2, '0')}`; };
function simLabel(t) {
  const dt = parseDate(t.doc.d), m = barMin(t.doc, t.i);
  if (t.doc.step === 0) return `${WD[dt.getUTCDay()]} ${String(dt.getUTCDate()).padStart(2, '0')}-${MONTHS[dt.getUTCMonth()]}-${dt.getUTCFullYear()} · close`;
  return `${WD[dt.getUTCDay()]} ${String(dt.getUTCDate()).padStart(2, '0')}-${MONTHS[dt.getUTCMonth()]}-${dt.getUTCFullYear()} ${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
}
const simAvail = step => step === 0 ? ['D'] : step <= 1 ? [1, 5, 15, 30, 60, 'D'] : step <= 5 ? [5, 15, 30, 60, 'D'] : [60, 'D'];
const idxOfDate = d => IDX.days.findIndex(r => r[0] === d);
const expLabel = (e, ref) => `${fmtDate(e, false)} · ${dayDiff(ref, e)} din${e < IDX.last ? ' · beet chuki' : ''}`;
const daysOff = (a, b) => Math.round((parseDate(a) - parseDate(b)) / 86400000);
const simMaxEnd = () => SIM.live ? SIM.start : (SIM.expiry && SIM.expiry <= IDX.last ? SIM.expiry : IDX.last);
// today as an entry date is possible only while the live session is available
function syncLiveEntry() {
  const live = !!(LV && LV.open && LV.today);
  const inp = $('#entryDate'); if (inp) inp.max = live ? LV.today : IDX.last;
  const today = live && S.entry === LV.today;
  $('#todayBtn').classList.toggle('hidden', !live); $('#todayBtn').classList.toggle('on', today);
  $('#entryTimeWrap').classList.toggle('hidden', !today);
}
// switch the simulator to today's live session (index path from Yahoo, premiums at today's level)
async function simGoLive() {
  busy('Aaj ka live data load ho raha hai…');
  let r; try { r = await API.simLive({}); } finally { idle(); }
  if (!r || r.error || !r.open) { if (r && r.error) alert(r.error); return; }
  SIM.live = true; SIM.tfChosen = false; SIM.pos = []; SIM.start = SIM.end = r.today; SIM.expiries = r.expiries || [];
  SIM.expiry = SIM.expiries.includes(SIM.expiry) ? SIM.expiry : SIM.expiries[0];
  await simLoad();
}

async function simInit() {
  let lv = null;
  try { lv = await API.simLive({}); } catch (e) { /* offline: fall back to the back-dated view */ }
  LV = lv && !lv.error ? lv : null; syncLiveEntry();
  if (lv && lv.open && lv.expiries && lv.expiries.length) {
    SIM.live = true; SIM.tfChosen = false; SIM.start = SIM.end = lv.today; SIM.expiries = lv.expiries; SIM.expiry = SIM.expiries[0];
    await simLoad();
    return;
  }
  SIM.live = false;
  SIM.start = IDX.days[Math.max(0, IDX.days.length - 38)][0];
  await simStartChanged();
}
async function simStartChanged() {
  SIM.live = false;
  busy('Expiry list load ho raha hai…');
  let d;
  try { d = await API.day(S.sym, SIM.start, null, true); } finally { idle(); }
  SIM.expiries = d.error ? [] : d.e;
  SIM.expiry = SIM.expiries.find(e => dayDiff(SIM.start, e) >= 5) || SIM.expiries[0];
  if (!SIM.expiry) { $('#simChainWrap').innerHTML = `<div class="empty">${esc(d.error || 'Is date par koi expiry nahi mili')}</div>`; return; }
  SIM.end = simMaxEnd(); SIM.cur = 0;
  await simLoad();
}
async function simLoad(keep) {
  stopSim(); if (!keep) busy('Simulator data load ho raha hai…');
  try {
    const wasEnd = SIM.ticks.length > 0 && SIM.cur >= SIM.ticks.length - 1;
    const r = SIM.live ? await API.simLive({ expiry: SIM.expiry }) : await API.simRange({ start: SIM.start, end: SIM.end, expiry: SIM.expiry });
    if (r.error) {
      SIM.days = []; SIM.ticks = []; mountSimControls();
      $('#simChainWrap').innerHTML = `<div class="empty">${esc(r.error)}</div>`;
      $('#oiKpis').innerHTML = `<div class="empty" style="grid-column:1/-1">${esc(r.error)}</div>`;
      return;
    }
    if (SIM.live) { SIM.expiries = r.expiries || SIM.expiries; SIM.start = SIM.end = r.today; }
    SIM.days = r.days; if (!keep) { SIM.pos = []; SIM.cur = 0; }
    const avail = simAvail(SIM.days[0].step);
    if (!avail.includes(SIM.tf)) SIM.tf = avail[0];
    if (SIM.live && !SIM.tfChosen && avail.includes(1)) SIM.tf = 1;          // live view: minute by minute
    simBuildTicks();
    if (SIM.live && !keep) SIM.cur = SIM.ticks.length - 1;                   // live view opens on the latest minute
    if (keep) SIM.cur = wasEnd ? SIM.ticks.length - 1 : Math.min(SIM.cur, SIM.ticks.length - 1);
    mountSimControls(); renderSim();
    centerAtm($('#simChainWrap'));
  } finally { if (!keep) idle(); }
}
function simBuildTicks() {
  const ticks = [];
  SIM.days.forEach((doc, di) => {
    const n = doc.s.length;
    if (SIM.tf === 'D') { ticks.push({ di, i: n - 1 }); return; }
    for (let i = 0; i < n; i++) {
      if (doc.step === 0 || doc.step >= SIM.tf || (barMin(doc, i) - (doc.so || 9 * 60 + 15)) % SIM.tf === 0 || i === n - 1) ticks.push({ di, i });
    }
  });
  for (const t of ticks) { t.doc = SIM.days[t.di]; t.ms = parseDate(t.doc.d).getTime() + barMin(t.doc, t.i) * 60000; }
  SIM.ticks = ticks;
}
function simIv(doc, ki, typ, i) { const v = doc.v; return Math.max(0.03, doc.x[typ === 'CE' ? 'ce' : 'pe'][ki] * (v[i] / v[v.length - 1])); }
function simT(doc, i) { return doc.dte / 365 + (doc.s.length - 1 - i) * doc.step / 1440 / 365; }
// The forward implied by the day's real ATM call / put prices moves in line with the index path
const simFwd = (doc, i) => doc.f + (doc.s[i] - doc.s[doc.s.length - 1]);
function simPx(doc, ki, typ, i) {
  if (i >= doc.s.length - 1) { const c = typ === 'CE' ? doc.x.cce[ki] : doc.x.cpe[ki]; if (c > 0) return c; }
  return bsPrice(simFwd(doc, i), doc.k[ki], simT(doc, i), 0.065, simIv(doc, ki, typ, i), typ, 0);
}
function simDelta(doc, ki, typ, i) {
  const T = simT(doc, i), F = simFwd(doc, i), K = doc.k[ki];
  if (T <= 0) return (typ === 'CE' ? F > K : F < K) ? (typ === 'CE' ? 1 : -1) : 0;
  const sig = simIv(doc, ki, typ, i), d1 = (Math.log(F / K) + sig * sig / 2 * T) / (sig * Math.sqrt(T));
  return typ === 'CE' ? normCdf(d1) : normCdf(d1) - 1;
}
function simOi(doc, ki, typ, i) {
  const f = doc.s.length > 1 && doc.step > 0 ? i / (doc.s.length - 1) : 1, o = doc.x[typ === 'CE' ? 'oce' : 'ope'][ki], p = doc.x[typ === 'CE' ? 'poce' : 'pope'][ki];
  return Math.round(p + (o - p) * f);
}
function mountSimControls() {
  const avail = simAvail(SIM.days.length ? SIM.days[0].step : 0);
  $$('[data-sim-controls]').forEach(el => {
    el.innerHTML = `<button class="tbtn live-btn${SIM.live ? ' on' : ''}" data-sim="livebtn" title="Aaj ka live market: index ka asli path Yahoo se (lagbhag 1 minute delayed), premiums aaj ke level par">● Aaj · live</button>
      <label>Start date <input type="date" data-sim="start" min="${IDX.first}" max="${SIM.live ? SIM.start : IDX.last}" value="${SIM.start}"></label>
      <label>Payoff date <input type="date" data-sim="end" min="${SIM.start}" max="${simMaxEnd()}" value="${SIM.end}"></label>
      <label>Expiry <select data-sim="expiry">${SIM.expiries.map(e => `<option value="${e}" ${e === SIM.expiry ? 'selected' : ''}>${expLabel(e, SIM.start)}</option>`).join('')}</select></label>
      <label>Strikes <select data-sim="range"><option value="all" ${SIM.range === 'all' ? 'selected' : ''}>All strikes</option>${[6, 8, 12, 16].map(n => `<option value="${n}" ${n === SIM.range ? 'selected' : ''}>±${n}</option>`).join('')}</select></label>
      ${'pos' in el.dataset ? `<label>Lots per click <input type="number" min="1" style="width:62px" data-sim="lots" value="${SIM.lots}"></label>` : ''}`;
    el.onchange = e => { const c = e.target.closest('[data-sim]'); if (!c) return; stopSim();
      if (c.dataset.sim === 'start') { SIM.live = false; SIM.start = c.value; simStartChanged(); }
      else if (c.dataset.sim === 'end') { if (c.value) { SIM.end = c.value; simLoad(); } }
      else if (c.dataset.sim === 'expiry') { SIM.expiry = c.value; SIM.end = simMaxEnd(); simLoad(true); }
      else if (c.dataset.sim === 'range') { SIM.range = c.value === 'all' ? 'all' : +c.value; renderSim(); }
      else if (c.dataset.sim === 'lots') { SIM.lots = Math.max(1, Math.round(+c.value) || 1); } };
  });
  $$('[data-sim-transport]').forEach(el => {
    el.innerHTML = `<div class="sim-row">
        <button class="tbtn nav" data-nav="first" title="Start par jao">|◀</button>
        <button class="tbtn nav" data-nav="prev" title="Pichhla tick">◀</button>
        <button class="tbtn play" data-nav="play">▶ Play</button>
        <button class="tbtn nav" data-nav="next" title="Agla tick">▶</button>
        <button class="tbtn nav" data-nav="last" title="End par jao">▶|</button>
        <span class="sep"></span><span class="lbl">Timeframe</span>
        ${TFS.map(([v, n]) => `<button class="tbtn tf ${v === SIM.tf ? 'on' : ''}" data-tf="${v}" ${avail.includes(v) ? '' : `disabled title="Yahoo par itna purana ${n} data nahi hai"`}>${n}</button>`).join('')}
        <span class="sep"></span><span class="lbl">Speed</span>
        ${[1, 3, 5].map(x => `<button class="tbtn spd ${x === SIM.speed ? 'on' : ''}" data-speed="${x}">${x}s</button>`).join('')}
        <span class="sep"></span><span class="lbl" title="Play ke dauraan jab positions ka total P&L is rakam tak pahunch jaye to autoplay pause ho jata hai">Auto-pause</span>
        <span class="lbl">Target ₹</span><input type="number" class="sim-num" data-sim="target" value="${SIM.target == null ? '' : SIM.target}" placeholder="—">
        <span class="lbl">Stoploss ₹</span><input type="number" class="sim-num" data-sim="stoploss" value="${SIM.stoploss == null ? '' : SIM.stoploss}" placeholder="—">
      </div>
      <div class="sim-row"><span class="lbl">Jump</span>
        ${[['-1D', '← 1 day'], ['-30', '← 30 min'], ['-15', '← 15 min'], ['-5', '← 5 min'], ['-1', '← 1 min']].map(([v, n]) => `<button class="tbtn" data-jump="${v}">${n}</button>`).join('')}
        <span style="flex:1"></span>
        ${[['1', '1 min →'], ['5', '5 min →'], ['15', '15 min →'], ['30', '30 min →'], ['1D', '1 day →']].map(([v, n]) => `<button class="tbtn" data-jump="${v}">${n}</button>`).join('')}
      </div>`;
    el.onclick = e => { if (e.target.closest('[data-sim=livebtn]')) simGoLive(); };
    el.oninput = e => {
      const c = e.target.closest('[data-sim=target], [data-sim=stoploss]'); if (!c) return;
      const v = c.value === '' ? null : +c.value;
      if (c.dataset.sim === 'target') SIM.target = v; else SIM.stoploss = v;
      SIM.armed = true; SIM.note = '';
      $$(`[data-sim="${c.dataset.sim}"]`).forEach(x => { if (x !== c) x.value = c.value; });
    };
    el.onclick = e => {
      const b = e.target.closest('button'); if (!b || b.disabled) return;
      if (b.dataset.nav === 'play') { toggleSim(); return; }
      if (b.dataset.nav) { stopSim(); const n = SIM.ticks.length; if (b.dataset.nav === 'first') SIM.cur = 0; else if (b.dataset.nav === 'last') SIM.cur = n - 1; else if (b.dataset.nav === 'prev') SIM.cur = Math.max(0, SIM.cur - 1); else if (b.dataset.nav === 'next') SIM.cur = Math.min(n - 1, SIM.cur + 1); else if (b.dataset.nav === 'play') { toggleSim(); return; } renderSim(); }
      else if (b.dataset.tf) { stopSim(); SIM.tf = b.dataset.tf === 'D' ? 'D' : +b.dataset.tf; SIM.tfChosen = true; SIM.cur = 0; simBuildTicks(); renderSim(); }
      else if (b.dataset.speed) { SIM.speed = +b.dataset.speed; if (SIM.timer) { stopSim(); toggleSim(); } renderSim(); }
      else if (b.dataset.jump) simJump(b.dataset.jump);
    };
  });
  syncSimControls();
}
function syncSimControls() {
  const playing = !!SIM.timer;
  $$('[data-sim-controls] [data-sim=start]').forEach(el => el.value = SIM.start);
  $$('[data-sim-controls] [data-sim=end]').forEach(el => { el.min = SIM.start; el.max = simMaxEnd(); el.value = SIM.end; });
  $$('[data-sim-controls] [data-sim=expiry]').forEach(el => el.value = SIM.expiry);
  $$('[data-sim-controls] [data-sim=range]').forEach(el => el.value = SIM.range);
  $$('[data-sim-transport] [data-nav=play]').forEach(el => el.textContent = playing ? '❚❚ Pause' : '▶ Play');
  $$('[data-sim-transport] .tf').forEach(el => el.classList.toggle('on', (el.dataset.tf === 'D' ? 'D' : +el.dataset.tf) === SIM.tf));
  $$('[data-sim-transport] .spd').forEach(el => el.classList.toggle('on', +el.dataset.speed === SIM.speed));
}
function stopSim() { if (SIM.timer) { clearInterval(SIM.timer); SIM.timer = null; } }
function toggleSim() {
  if (SIM.timer) { stopSim(); syncSimControls(); return; }
  if (SIM.cur >= SIM.ticks.length - 1) SIM.cur = 0;
  SIM.note = ''; SIM.armed = true;
  SIM.timer = setInterval(() => {
    if (SIM.cur >= SIM.ticks.length - 1) { stopSim(); renderSim(); return; }
    SIM.cur++; simCheckAuto(); renderSim();
  }, SIM.speed * 1000);
  syncSimControls();
}
// while playing: pause automatically when the positions' P&L touches the target or the stop-loss
function simCheckAuto() {
  if (!SIM.armed || !SIM.pos.length || (SIM.target == null && SIM.stoploss == null)) return;
  const t = SIM.ticks[SIM.cur], v = simPosPnl(t.doc, t.i);
  let msg = null;
  if (SIM.target != null && v >= SIM.target) msg = `Target ${fmtMoney(SIM.target)} mil gaya — ${simLabel(t)} par pause hua`;
  else if (SIM.stoploss != null && v <= SIM.stoploss) msg = `Stoploss ${fmtMoney(SIM.stoploss)} lag gaya — ${simLabel(t)} par pause hua`;
  if (msg) { stopSim(); SIM.armed = false; SIM.note = msg; }
}
// Estimated capital for a position — same approximation as the server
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
  // (b) short legs that no long leg caps: own worst shock, or a floor of 3.5 % of notional that fades with distance from the money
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
  return { capital: Math.round(risk + exposure), mode: 'margin', risk: Math.round(risk), exposure: Math.round(exposure), hedged: open.length === 0 };
}
// total P&L of all positions if the market were at bar i of that day's document
function simPosPnl(doc, i) {
  let total = 0;
  for (const p of SIM.pos) { const ki = doc.k.indexOf(p.k); if (ki >= 0) total += p.s * p.q * p.lot * (simPx(doc, ki, p.t, i) - p.px); }
  return total;
}
const simFirstEntryMs = () => SIM.pos.length ? Math.min(...SIM.pos.map(p => p.ms)) : Infinity;
function simPeakMarkers(vals) {
  let hi = -1, lo = -1;
  vals.forEach((v, i) => { if (v == null) return; if (hi < 0 || v > vals[hi]) hi = i; if (lo < 0 || v < vals[lo]) lo = i; });
  return hi >= 0 && hi !== lo ? [{ i: hi, color: '#22c55e', label: 'Max profit', row: 1 }, { i: lo, color: '#ef4444', label: 'Max loss', row: 0 }] : [];
}
// capital detail for the positions: total, the hedge's own cost, the short margin that remains after
// the hedge, and what the same legs would need without any hedge benefit
function simCapitalBreakdown(cur) {
  const cd = cur.doc, spot = cd.s[cur.i];
  const ivOf = p => { const ki = cd.k.indexOf(p.k); return ki >= 0 ? simIv(cd, ki, p.t, cur.i) : 0.15; };
  const total = estCapital(SIM.pos, spot, ivOf, cd.dte).capital;
  const hedge = SIM.pos.filter(p => p.s > 0).reduce((a, p) => a + p.q * p.lot * p.px, 0);
  const hasShort = SIM.pos.some(p => p.s < 0);
  const alone = SIM.pos.reduce((a, p) => a + estCapital([p], spot, ivOf, cd.dte).capital, 0);
  const box = (k, v, strong) => `<div class="cap-box${strong ? ' strong' : ''}"><div class="k">${k}</div><div class="v">${v}</div></div>`;
  return `<div class="cap-grid">${box('Total capital (est.)', fmtMoney(total), true)}${box('Hedge ka premium (buy legs)', hedge ? fmtMoney(hedge) : '—')}${box('Short ka margin, hedge ke saath', hasShort ? fmtMoney(Math.max(0, total - hedge)) : '—')}${hasShort ? box('Sell se mila premium', fmtMoney(SIM.pos.filter(p => p.s < 0).reduce((a, p) => a + p.q * p.lot * p.px, 0))) : box('Buy ka premium', fmtMoney(total))}${box('Bina hedge ke (sab akele)', fmtMoney(alone))}</div>`;
}
// highest and lowest total P&L over the whole simulation (from the first entry onwards)
function simExtremePills() {
  if (!SIM.pos.length) return '';
  const start = simFirstEntryMs(); let hi = -1, lo = -1; const vals = [];
  SIM.ticks.forEach((t, k) => { vals.push(t.ms < start ? null : simPosPnl(t.doc, t.i)); });
  vals.forEach((v, k) => { if (v == null) return; if (hi < 0 || v > vals[hi]) hi = k; if (lo < 0 || v < vals[lo]) lo = k; });
  if (hi < 0) return '';
  const when = k => SIM.ticks[k].doc.step === 0 ? fmtDate(SIM.ticks[k].doc.d, false) + ' close' : simLabel(SIM.ticks[k]);
  return `<span class="pill">Max profit: <b class="pos">${fmtMoney(vals[hi], true)}</b> · ${when(hi)} <a href="#" class="goto" data-goto="${hi}">is waqt par jao</a></span>` +
         `<span class="pill">Max loss: <b class="neg">${fmtMoney(vals[lo], true)}</b> · ${when(lo)} <a href="#" class="goto" data-goto="${lo}">is waqt par jao</a></span>`;
}
function simJump(v) {
  const t = SIM.ticks[SIM.cur]; if (!t) return; stopSim();
  let j = SIM.cur;
  if (v === '1D' || v === '-1D') {
    const dir = v === '1D' ? 1 : -1;
    if (dir > 0) { while (j + 1 < SIM.ticks.length && SIM.ticks[j + 1].di === t.di) j++; j = Math.min(SIM.ticks.length - 1, j + 1); }
    else { while (j - 1 >= 0 && SIM.ticks[j - 1].di === t.di) j--; j = Math.max(0, j - 1); }
  } else {
    const target = t.ms + Number(v) * 60000;
    if (Number(v) > 0) { while (j + 1 < SIM.ticks.length && SIM.ticks[j + 1].ms <= target) j++; j = Math.min(SIM.ticks.length - 1, j === SIM.cur ? j + 1 : j); }
    else { while (j - 1 >= 0 && SIM.ticks[j - 1].ms >= target) j--; j = Math.max(0, j === SIM.cur ? j - 1 : j); }
  }
  SIM.cur = j; renderSim();
}
function renderSim() {
  if (!SIM.ticks.length) return;
  syncSimControls();
  const t = SIM.ticks[SIM.cur], doc = t.doc, i = t.i, x = doc.x, ks = doc.k, s = doc.s[i], a = nearestIdx(ks, atmOf(s));
  const chg = s - doc.pc, ivA = (simIv(doc, a, 'CE', i) + simIv(doc, a, 'PE', i)) / 2, fut = simFwd(doc, i);
  $$('[data-sim-note]').forEach(el => el.textContent = SIM.note || '');
  $$('[data-sim-datetime]').forEach(el => el.textContent = simLabel(t) + (SIM.tf === 'D' && doc.step !== 0 ? '  ·  close' : ''));
  $$('[data-sim-chips]').forEach(el => el.innerHTML = `<span class="chip green">Spot <b>${INR2.format(s)}</b></span><span class="chip ${chg >= 0 ? 'green' : 'amber'}">Change <b>${span(chg, v => fmtPts(v))} ${span(chg, v => fmtPct(v / doc.pc * 100))}</b></span><span class="chip amber" title="Asli ATM call–put premium se nikla forward">Futures (implied) <b>${INR.format(fut)}</b></span><span class="chip">Lot size <b>${doc.lot}</b></span><span class="chip blue">${S.sym} IV <b>${(ivA * 100).toFixed(2)}</b></span>${IDX.hasVix === false ? '' : '<span class="chip">India VIX <b>' + doc.v[i].toFixed(2) + '</b></span>'}${doc.live ? `<span class="chip livechip" title="Index ka path aaj ka asli hai (Yahoo, lagbhag 1 minute delayed). Option premiums aaj ke index/VIX level par pichhle closing IV se ginte hain — exchange ke live premium nahi.">● LIVE · ${clock(doc.asof)} IST tak</span>` : ''}${doc.est ? '<span class="chip amber" title="MCX intraday history public nahi hai — path us din ke asli Open, High, Low, Close se banaya gaya andaza hai">Intraday path: andaza (OHLC se)</span>' : ''}`);
  $$('[data-sim-expiry-label]').forEach(el => el.textContent = `${fmtDate(doc.d, false)} · expiry ${fmtDate(SIM.expiry, false)} (${doc.dte} din baaki)`);
  const active = $('.tab.active').dataset.tab;
  if (active === 'itchain') renderSimChain(t); else if (active === 'itoi') renderSimOi(t);
}
function renderSimChain(t) {
  const doc = t.doc, x = doc.x, ks = doc.k, s = doc.s[t.i], atm = atmOf(s), n = doc.s.length;
  // spot chart: current day for intraday timeframes, whole range for 1 day
  let d;
  const startMs = simFirstEntryMs(), pnlOf = (r, i) => parseDate(r.d).getTime() + barMin(r, i) * 60000 < startMs ? null : simPosPnl(r, i);
  let pnlSeries = [], pnlMarks = [];
  if (SIM.pos.length) {
    const pnlY = SIM.tf === 'D' ? SIM.days.map(r => pnlOf(r, r.s.length - 1)) : doc.s.map((_, j) => pnlOf(doc, j));
    pnlSeries = [{ name: 'Position P&L', y: pnlY, color: '#a78bfa', axis: 'R', width: 1.8, fmt: v => fmtMoney(v, true) }];
    pnlMarks = simPeakMarkers(pnlY);
  }
  if (SIM.tf === 'D') {
    d = { x: SIM.days.map(r => fmtShort(r.d)), xt: j => `${fmtDate(SIM.days[j].d)} · close ${INR2.format(SIM.days[j].s[SIM.days[j].s.length - 1])}`, series: [{ name: S.sym + ' close', y: SIM.days.map(r => r.s[r.s.length - 1]), color: '#60a5fa', fill: 'bottom', fmt: v => INR2.format(v) }, ...pnlSeries], markers: [{ i: t.di, color: 'rgba(255,255,255,0.6)' }, ...pnlMarks], onClick: j => { stopSim(); const k = SIM.ticks.findIndex(q => q.di === j); SIM.cur = k < 0 ? SIM.cur : k; renderSim(); } };
  } else {
    const x = [], ticks = [], labStep = n > 500 ? 120 : 30;
    for (let j = 0; j < n; j++) { const lab = (barMin(doc, j) - (doc.so || 9 * 60 + 15)) % labStep === 0; x.push(lab ? (n > 500 ? clockAmp(barMin(doc, j)) : clockShort(barMin(doc, j))) : ''); if (lab) ticks.push(j); }
    d = { x, xTicks: ticks, xt: j => `${clock(barMin(doc, j))} · ${S.sym} ${INR2.format(doc.s[j])} · VIX ${doc.v[j].toFixed(2)}`, series: [{ name: S.sym, y: doc.s, color: '#60a5fa', fill: 'bottom', fmt: v => INR2.format(v) }, ...pnlSeries], markers: [{ i: t.i, color: 'rgba(255,255,255,0.6)' }, ...pnlMarks], onClick: j => { stopSim(); let k = -1, bd = Infinity; SIM.ticks.forEach((q, qi) => { if (q.di !== t.di) return; const dd = Math.abs(q.i - j); if (dd < bd) { bd = dd; k = qi; } }); SIM.cur = k < 0 ? SIM.cur : k; renderSim(); } };
  }
  $$('#tab-itchain [data-sim-chart-title]').forEach(el => el.textContent = SIM.tf === 'D' ? `${S.sym} close — ${fmtDate(SIM.days[0].d, false)} se ${fmtDate(SIM.days[SIM.days.length - 1].d, false)}` : `${S.sym} — ${fmtDate(doc.d)}`);
  simSpotChart.setData(d);
  // positions
  const cur = SIM.ticks[SIM.cur], cd = cur.doc;
  let total = 0, rows = '';
  SIM.pos.forEach((p, m) => {
    const ki = cd.k.indexOf(p.k); const now = ki >= 0 ? simPx(cd, ki, p.t, cur.i) : null; const pnl = now == null ? null : p.s * p.q * p.lot * (now - p.px);
    if (pnl != null) total += pnl;
    rows += `<tr><td>${m + 1}</td><td class="l">${p.time}</td><td class="${p.s > 0 ? 'side-b' : 'side-s'}">${p.s > 0 ? 'Buy' : 'Sell'}</td><td>${p.t}</td><td>${INR.format(p.k)}</td><td>${p.q}</td><td>${fmtPx(p.px)}</td><td>${now == null ? '—' : fmtPx(now)}</td><td>${pnl == null ? '—' : span(pnl, v => fmtMoney(v, true))}</td><td><button class="rm" data-pos="${m}" title="Remove">×</button></td></tr>`;
  });
  $('#simPositions').innerHTML = SIM.pos.length ? `<table><thead><tr><th>#</th><th class="l">Entry time</th><th>Side</th><th>Type</th><th>Strike</th><th>Lots</th><th>Entry ₹</th><th>Now ₹</th><th>P&amp;L</th><th></th></tr></thead><tbody>${rows}</tbody></table><div class="legs-summary"><span class="pill">Total P&amp;L: <b>${span(total, v => fmtMoney(v, true))}</b></span><span class="pill">Positions: <b>${SIM.pos.length}</b></span>${(() => { const c = estCapital(SIM.pos, cd.s[cur.i], p => { const ki = cd.k.indexOf(p.k); return ki >= 0 ? simIv(cd, ki, p.t, cur.i) : 0.15; }, cd.dte); return c.capital > 0 ? `<span class="pill" title="${c.mode === 'premium' ? 'Sirf buy kiya hai — capital = premium' : 'Shock loss + 2% exposure margin ka andaza — broker ke SPAN se alag ho sakta hai'}">Capital (est.): <b>${fmtMoney(c.capital)}</b></span><span class="pill">P&amp;L on capital: <b>${span(total / c.capital * 100, fmtPct)}</b></span>` : ''; })()}${simExtremePills()}</div>${simCapitalBreakdown(cur)}` : '<div class="empty">Abhi koi position nahi. Option chain mein kisi strike ke bagal mein <b>B</b> (buy) ya <b>S</b> (sell) dabao — entry is waqt ke price par hoga.</div>';
  // chain
  const all = SIM.range === 'all', lo = atm - SIM.range * S.step, hi = atm + SIM.range * S.step, real = t.i >= n - 1;
  let html = `<table class="chain"><thead><tr><th></th><th>Call OI</th><th>Call LTP</th><th>Call IV</th><th>Call Delta</th><th class="strike">Strike</th><th>Put Delta</th><th>Put IV</th><th>Put LTP</th><th>Put OI</th><th></th></tr></thead><tbody>`;
  ks.forEach((k, j) => {
    if (!all && (k < lo || k > hi)) return;
    const cp = simPx(doc, j, 'CE', t.i), pp = simPx(doc, j, 'PE', t.i);
    html += `<tr class="${k === atm ? 'atm' : ''}"><td class="bs-cell"><div class="bs"><button class="b" data-sim-buy="B:CE:${k}" title="Buy ${k} CE abhi">B</button><button class="s" data-sim-buy="S:CE:${k}" title="Sell ${k} CE abhi">S</button></div></td><td class="oi">${fmtOI(simOi(doc, j, 'CE', t.i))}</td><td class="ltp" title="${real ? 'Real closing premium' : 'Model price: real closing IV + real index path'}">${fmtPx(cp)}</td><td class="oi">${(simIv(doc, j, 'CE', t.i) * 100).toFixed(1)}</td><td class="oi">${simDelta(doc, j, 'CE', t.i).toFixed(2)}</td><td class="strike">${k}</td><td class="oi">${simDelta(doc, j, 'PE', t.i).toFixed(2)}</td><td class="oi">${(simIv(doc, j, 'PE', t.i) * 100).toFixed(1)}</td><td class="ltp" title="${real ? 'Real closing premium' : 'Model price: real closing IV + real index path'}">${fmtPx(pp)}</td><td class="oi">${fmtOI(simOi(doc, j, 'PE', t.i))}</td><td class="bs-cell"><div class="bs"><button class="b" data-sim-buy="B:PE:${k}" title="Buy ${k} PE abhi">B</button><button class="s" data-sim-buy="S:PE:${k}" title="Sell ${k} PE abhi">S</button></div></td></tr>`;
  });
  $('#simChainWrap').innerHTML = html + '</tbody></table>';
  const wrap = $('#simChainWrap'), row = wrap.querySelector('tr.atm');
  if (row && (row.offsetTop < wrap.scrollTop || row.offsetTop > wrap.scrollTop + wrap.clientHeight - 40)) centerAtm(wrap);
}
function renderSimOi(t) {
  const doc = t.doc, x = doc.x, ks = doc.k, n = doc.s.length;
  const ce = ks.map((_, j) => simOi(doc, j, 'CE', t.i)), pe = ks.map((_, j) => simOi(doc, j, 'PE', t.i));
  const sum = a => a.reduce((p, v) => p + v, 0);
  const ceT = sum(ce), peT = sum(pe), ceP = sum(x.poce), peP = sum(x.pope);
  let mp = null, best = Infinity;
  ks.forEach(K => { let tot = 0; ks.forEach((k, j) => { tot += ce[j] * Math.max(K - k, 0) + pe[j] * Math.max(k - K, 0); }); if (tot < best) { best = tot; mp = K; } });
  $('#oiKpis').innerHTML = `<div class="stat"><div class="k">Time</div><div class="v">${simLabel(t)}</div></div>
    <div class="stat"><div class="k">Total CE OI</div><div class="v">${fmtOI(ceT)}</div><div class="s">${doc.live ? '<span class="muted">pichhle closing ka OI — aaj ka shaam ko aata hai</span>' : span(ceT - ceP, v => (v >= 0 ? '+' : '−') + fmtOI(Math.abs(v))) + ' <span class="muted">pichhle close se</span>'}</div></div>
    <div class="stat"><div class="k">Total PE OI</div><div class="v">${fmtOI(peT)}</div><div class="s">${doc.live ? '<span class="muted">pichhle closing ka OI — aaj ka shaam ko aata hai</span>' : span(peT - peP, v => (v >= 0 ? '+' : '−') + fmtOI(Math.abs(v))) + ' <span class="muted">pichhle close se</span>'}</div></div>
    <div class="stat"><div class="k">Put / Call OI</div><div class="v">${ceT ? (peT / ceT).toFixed(2) : '—'}</div></div>
    <div class="stat"><div class="k">Max pain strike</div><div class="v">${INR.format(mp)}</div></div>
    <div class="stat"><div class="k">${S.sym}</div><div class="v">${INR2.format(doc.s[t.i])}</div><div class="s">${span(doc.s[t.i] - doc.pc, v => fmtPct(v / doc.pc * 100))}</div></div>`;
  $('#oiTimeLabel').textContent = simLabel(t);
  const c = atmOf(doc.s[t.i]), sel = ks.map((k, j) => ({ k, j })).filter(o => Math.abs(o.k - c) <= 20 * S.step);
  itOiBar.setData({ x: sel.map(o => String(o.k)), a: sel.map(o => ce[o.j]), b: sel.map(o => pe[o.j]), aName: 'Call OI', bName: 'Put OI' });
  let d;
  if (SIM.tf === 'D') {
    const ceS = SIM.days.map(r => sum(r.x.oce)), peS = SIM.days.map(r => sum(r.x.ope));
    d = { x: SIM.days.map(r => fmtShort(r.d)), xt: j => `${fmtDate(SIM.days[j].d)} · close`, series: [{ name: 'Total CE OI', y: ceS, color: '#22c55e', fmt: fmtOI }, { name: 'Total PE OI', y: peS, color: '#ef4444', fmt: fmtOI }, { name: 'Put/Call OI', y: ceS.map((v, j) => v ? peS[j] / v : 0), color: '#f59e0b', axis: 'R', dash: [5, 4], width: 1.5, fmt: v => v.toFixed(2) }], markers: [{ i: t.di, color: 'rgba(255,255,255,0.6)' }], onClick: j => { stopSim(); const k = SIM.ticks.findIndex(q => q.di === j); SIM.cur = k < 0 ? SIM.cur : k; renderSim(); } };
  } else {
    const x = [], ticks = [], ceS = [], peS = [], pcrS = [];
    for (let j = 0; j < n; j++) {
      const lab = (barMin(doc, j) - (doc.so || 9 * 60 + 15)) % (n > 500 ? 120 : 30) === 0; x.push(lab ? (n > 500 ? clockAmp(barMin(doc, j)) : clockShort(barMin(doc, j))) : ''); if (lab) ticks.push(j);
      let a = 0, b = 0; ks.forEach((_, m) => { a += simOi(doc, m, 'CE', j); b += simOi(doc, m, 'PE', j); }); ceS.push(a); peS.push(b); pcrS.push(a ? b / a : 0);
    }
    d = { x, xTicks: ticks, xt: j => `${clock(barMin(doc, j))} · ${S.sym} ${INR2.format(doc.s[j])}`, series: [{ name: 'Total CE OI', y: ceS, color: '#22c55e', fmt: fmtOI }, { name: 'Total PE OI', y: peS, color: '#ef4444', fmt: fmtOI }, { name: 'Put/Call OI', y: pcrS, color: '#f59e0b', axis: 'R', dash: [5, 4], width: 1.5, fmt: v => v.toFixed(2) }], markers: [{ i: t.i, color: 'rgba(255,255,255,0.6)' }], onClick: j => { stopSim(); let k = -1, bd = Infinity; SIM.ticks.forEach((q, qi) => { if (q.di !== t.di) return; const dd = Math.abs(q.i - j); if (dd < bd) { bd = dd; k = qi; } }); SIM.cur = k < 0 ? SIM.cur : k; renderSim(); } };
  }
  itOiLine.setData(d);
}

// ---------- tabs / wiring ----------
function switchTab(name) {
  $$('.tab').forEach(b => b.classList.toggle('active', b.dataset.tab === name));
  $$('.tabpane').forEach(p => p.classList.toggle('active', p.id === 'tab-' + name));
  if (name === 'eod') renderEod();
  if (name === 'chain') renderHist();
  if (name === 'itchain' || name === 'itoi') renderSim();
}
async function init() {
  const inp = $('#entryDate'), hd = $('#histDate');
  $$('.tab').forEach(b => b.onclick = () => switchTab(b.dataset.tab));
  $('#symSwitch').onclick = e => { const b = e.target.closest('button[data-sym]'); if (!b || b.dataset.sym === S.sym) return; activateSymbol(b.dataset.sym); };
  const presets = $('#preset'); presets.innerHTML = Object.entries(PRESETS).map(([k, p]) => `<option value="${k}">${p.name}</option>`).join(''); presets.value = S.preset;
  $('#quickDates').innerHTML = '<button id="todayBtn" class="hidden" title="Aaj ki entry — live market ke price par">● Aaj</button>' + [['1W', 5], ['2W', 10], ['1M', 22], ['3M', 66], ['6M', 132], ['1Y', 252]].map(([n, k]) => `<button data-k="${k}">${n} ago</button>`).join('');
  $('#simChainWrap').onclick = e => { const b = e.target.closest('[data-sim-buy]'); if (!b) return; const [side, typ, k] = b.dataset.simBuy.split(':'); const t = SIM.ticks[SIM.cur]; if (!t) return;
    const ki = t.doc.k.indexOf(Number(k)); if (ki < 0) return; SIM.pos.push({ id: ++SIM.seq, ms: t.ms, t: typ, k: Number(k), s: side === 'B' ? 1 : -1, q: SIM.lots, px: simPx(t.doc, ki, typ, t.i), lot: t.doc.lot, time: simLabel(t) }); renderSimChain(t); };
  $('#simPositions').onclick = e => { const g = e.target.closest('[data-goto]'); if (g) { e.preventDefault(); stopSim(); SIM.cur = +g.dataset.goto; renderSim(); return; } const b = e.target.closest('[data-pos]'); if (!b) return; SIM.pos.splice(+b.dataset.pos, 1); renderSim(); };
  $('#simClear').onclick = () => { SIM.pos = []; renderSim(); };
  inp.onchange = () => { if (!inp.value) return; S.entry = inp.value; S.expiryLocked = false; loadEntryDay(); };
  $('#todayBtn').onclick = () => { if (!LV) return; S.entry = LV.today; inp.value = S.entry; S.expiryLocked = false; loadEntryDay(); };
  $('#entryTime').onchange = e => { S.entryTime = e.target.value; runBacktest(); };
  $('#quickDates').onclick = e => { const b = e.target.closest('button[data-k]'); if (!b) return; S.entry = IDX.days[Math.max(0, IDX.days.length - 1 - +b.dataset.k)][0]; inp.value = S.entry; S.expiryLocked = false; loadEntryDay(); };
  $('#expiry').onchange = e => { S.expiry = e.target.value; S.expiryLocked = true; loadEntryDay(); };
  // pick any past expiry directly: if it does not exist on the entry date (or lies before it), the entry moves ~30 days before that expiry
  $('#expiryDate').onchange = e => {
    const v = e.target.value; if (!v) return;
    if (S.day && S.day.e.includes(v)) { S.expiry = v; S.expiryLocked = true; loadEntryDay(); return; }
    const i = IDX.days.findIndex(r => daysOff(r[0], v) >= -30);
    if (i < 0) return;
    S.entry = IDX.days[i][0]; $('#entryDate').value = S.entry; S.expiry = v; S.expiryLocked = true; loadEntryDay();
  };
  presets.onchange = e => { S.preset = e.target.value; applyPreset(); };
  $('#width').onchange = e => { S.width = +e.target.value; if (PRESETS[S.preset].build) applyPreset(); };
  $('#exitMode').onchange = e => { S.exitMode = e.target.value; $('#exitDateWrap').classList.toggle('hidden', S.exitMode !== 'custom'); runBacktest(); };
  $('#exitDate').onchange = e => { S.exit = e.target.value; runBacktest(); };
  $('#chainRange').onchange = e => { S.chainSteps = e.target.value === 'all' ? 'all' : +e.target.value; chainScrollToAtm = true; renderChain(); };
  $('#clearLegs').onclick = () => { S.legs = []; S.fromPreset = false; $('#preset').value = 'custom'; renderChain(); renderLegs(); runBacktest(); };
  $('#chainWrap').onclick = e => { const b = e.target.closest('button[data-t]'); if (b) addLeg(b.dataset.t, +b.dataset.k, +b.dataset.s); };
  $('#legsWrap').onchange = e => {
    const el = e.target.closest('[data-i]'); if (!el) return; const l = S.legs[+el.dataset.i]; if (!l) return;
    const f = el.dataset.f, v = el.value;
    if (f === 's') l.s = +v; else if (f === 't') l.t = v; else if (f === 'k') l.k = Math.max(S.step, Math.round(+v / S.step) * S.step); else if (f === 'q') l.q = Math.max(1, Math.round(+v) || 1);
    S.fromPreset = false; $('#preset').value = 'custom'; renderChain(); renderLegs(); runBacktest();
  };
  $('#legsWrap').onclick = e => { const b = e.target.closest('.rm'); if (!b) return; S.legs.splice(+b.dataset.i, 1); renderChain(); renderLegs(); runBacktest(); };
  $('#eodRange').onclick = e => { const b = e.target.closest('button'); if (!b) return; S.eodRange = b.dataset.r; $$('#eodRange button').forEach(x => x.classList.toggle('active', x === b)); S.eodPage = 0; renderEod(); };
  $('#eodMonth').onchange = e => { S.eodMonth = e.target.value; S.eodPage = 0; renderEod(); };
  const pg = document.createElement('div'); pg.className = 'pager'; pg.id = 'eodPager'; $('.eod-tools').appendChild(pg);
  pg.onclick = e => { const b = e.target.closest('button[data-p]'); if (!b || b.disabled) return; S.eodPage += +b.dataset.p; renderEod(); };
  hd.onchange = () => { if (hd.value) loadHistDay(hd.value); };
  $('#histExpiry').onchange = () => { if (S.hist && S.hist.d) loadHistDay(S.hist.d, true); };
  const first = $('[data-sim-controls]'); if (first) first.dataset.pos = '1';
  loadLiveStatus();
  setInterval(() => { if (SIM.live && !SIM.timer && document.visibilityState !== 'hidden') simLoad(true); }, 60000);   // live view follows the market
  setInterval(() => { if (S.bt && S.bt.live && !document.hidden && $('.tab.active').dataset.tab === 'strategy') runBacktest(); }, 60000);   // an open backtest follows today's market
  await activateSymbol('NIFTY');
}
// Load one instrument (NIFTY or SENSEX) and reset every tab to its defaults
async function activateSymbol(sym) {
  S.sym = sym; LV = null;
  $$('#symSwitch button').forEach(b => b.classList.toggle('active', b.dataset.sym === sym));
  busy(sym + ' ka data load ho raha hai…');
  IDX = IDX_CACHE[sym] || (IDX_CACHE[sym] = await API.index(sym));
  if (IDX.error) { S.sym = 'NIFTY'; stopSim(); $$('#symSwitch button').forEach(b => b.classList.toggle('active', b.dataset.sym === 'NIFTY')); alert(IDX.error + ': ' + sym); IDX = IDX_CACHE.NIFTY; }
  S.step = IDX.step || 50;
  stopSim();
  $('#dataBadge').textContent = `Real ${sym === 'NIFTY' ? 'NSE' : sym === 'SENSEX' ? 'BSE' : 'MCX'} closing data · ${fmtDate(IDX.first, false)} → ${fmtDate(IDX.last, false)} · ${IDX.count} trading days`;
  $('#eodTitle').textContent = `${IDX.name} — market close ke baad price kya tha?`;
  const inp = $('#entryDate'), hd = $('#histDate'); inp.min = hd.min = IDX.first; inp.max = hd.max = IDX.last; hd.value = IDX.last;
  S.entry = IDX.days[Math.max(0, IDX.days.length - 36)][0]; inp.value = S.entry;
  S.expiry = null; S.expiryLocked = false; S.exitMode = 'expiry'; $('#exitMode').value = 'expiry'; $('#exitDateWrap').classList.add('hidden');
  S.bt = null; S.legs = []; S.fromPreset = true; S.preset = 'bull-call'; $('#preset').value = S.preset; S.day = null;
  S.eodMonth = ''; S.eodPage = 0; $('#eodMonth').innerHTML = '';
  SIM.pos = []; SIM.ticks = []; SIM.days = []; SIM.expiry = null;
  try { await loadEntryDay(); renderEod(); loadHistDay(IDX.last); await simInit(); } finally { idle(); }
}
init();
