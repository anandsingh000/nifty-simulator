"""Build intraday replay files from 1-minute NIFTY / India VIX bars (Yahoo Finance).

For every trading day that has EOD option data (data/days), this writes
data/intraday/YYYY-MM-DD.json containing the minute-by-minute index path plus, for each
nearby expiry and strike, the real end-of-day premium, implied volatility and open interest
of today and the previous day. The browser prices the chain at any minute of the session.

Usage: python3 -I build_intraday.py [raw_dir_with_yahoo_json] [project_data_dir]
"""
import json, os, sys, glob, math, datetime, collections

HERE = os.path.dirname(os.path.abspath(__file__))
RAW = sys.argv[1] if len(sys.argv) > 1 else os.path.join(HERE, 'rawdata')
DATA = sys.argv[2] if len(sys.argv) > 2 else os.path.join(HERE, '..', 'data')
OUT = os.path.join(DATA, 'intraday')
IST = datetime.timedelta(hours=5, minutes=30)
MAX_DTE = 45
BAND = 0.10
R = 0.065


def load_bars(pattern):
    bars = {}
    for f in glob.glob(os.path.join(RAW, pattern)):
        res = json.load(open(f))['chart'].get('result')
        if not res:
            continue
        q = res[0]['indicators']['quote'][0]
        for t, c in zip(res[0]['timestamp'], q['close']):
            if c is not None:
                bars[t] = c
    return bars


def norm_cdf(x):
    return 0.5 * math.erfc(-x / math.sqrt(2))


def bs(S, K, T, sig, t):
    if T <= 0:
        return max(S - K, 0) if t == 'CE' else max(K - S, 0)
    sq = sig * math.sqrt(T)
    d1 = (math.log(S / K) + (R + sig * sig / 2) * T) / sq
    d2 = d1 - sq
    if t == 'CE':
        return S * norm_cdf(d1) - K * math.exp(-R * T) * norm_cdf(d2)
    return K * math.exp(-R * T) * norm_cdf(-d2) - S * norm_cdf(-d1)


def implied_vol(px, S, K, T, t):
    lo, hi = 0.01, 3.0
    if px <= bs(S, K, T, lo, t) or px >= bs(S, K, T, hi, t):
        return None
    for _ in range(50):
        mid = (lo + hi) / 2
        if bs(S, K, T, mid, t) > px:
            hi = mid
        else:
            lo = mid
    return round((lo + hi) / 2, 4)


def rows_by_strike(day, exp_idx, typ):
    rows = day['c'] if typ == 'CE' else day['p']
    return {r[1]: r for r in rows if r[0] == exp_idx}


def fill_iv(ivs, strikes, vix):
    """Replace missing IVs with the nearest strike that has one (same type/expiry)."""
    valid = [i for i, v in enumerate(ivs) if v is not None]
    if not valid:
        return [vix / 100] * len(ivs)
    out = []
    for i in range(len(ivs)):
        if ivs[i] is not None:
            out.append(ivs[i])
        else:
            j = min(valid, key=lambda j: abs(strikes[j] - strikes[i]))
            out.append(ivs[j])
    return out


def main():
    os.makedirs(OUT, exist_ok=True)
    spot_bars, vix_bars = load_bars('nsei_1m*.json'), load_bars('vix_1m*.json')
    s5, v5 = load_bars('nsei_5m*.json'), load_bars('vix_5m*.json')
    idx = json.load(open(os.path.join(DATA, 'index.json')))['days']
    dates = [r['d'] for r in idx]
    prev_close = {r['d']: (idx[i - 1]['c'] if i else None) for i, r in enumerate(idx)}

    per_day = collections.defaultdict(dict)
    for t, c in spot_bars.items():
        per_day[(datetime.datetime.utcfromtimestamp(t) + IST).date()][t] = c
    vix_day = collections.defaultdict(dict)
    for t, c in vix_bars.items():
        vix_day[(datetime.datetime.utcfromtimestamp(t) + IST).date()][t] = c
    per_day5 = collections.defaultdict(dict)
    for t, c in s5.items():
        per_day5[(datetime.datetime.utcfromtimestamp(t) + IST).date()][t] = c
    vix_day5 = collections.defaultdict(dict)
    for t, c in v5.items():
        vix_day5[(datetime.datetime.utcfromtimestamp(t) + IST).date()][t] = c

    built = []
    for d in sorted(set(per_day) | set(per_day5)):
        ds = str(d)
        day_path = os.path.join(DATA, 'days', ds + '.json')
        if not os.path.exists(day_path) or ds not in prev_close:
            continue
        day = json.load(open(day_path))
        prev = json.load(open(os.path.join(DATA, 'days', dates[dates.index(ds) - 1] + '.json'))) if dates.index(ds) > 0 else None
        # 1-minute bars where available, else 5-minute bars; grid starts 09:15, gaps are forward-filled
        if len(per_day.get(d, {})) >= 300:
            src, vsrc, step, nmin = per_day[d], vix_day[d], 1, 375
        elif len(per_day5.get(d, {})) >= 60:
            src, vsrc, step, nmin = per_day5[d], vix_day5[d], 5, 75
        else:
            continue
        base = datetime.datetime(d.year, d.month, d.day, 9, 15) - IST
        grid = [int((base + datetime.timedelta(minutes=m * step) - datetime.datetime(1970, 1, 1)).total_seconds()) for m in range(nmin)]
        spot, last = [], None
        for g in grid:
            if g in src:
                last = src[g]
            if last is not None:
                spot.append(round(last, 2))
        if len(spot) < nmin * 0.8:
            continue
        vix, lastv = [], None
        for g in grid:
            if g in vsrc:
                lastv = vsrc[g]
            if lastv is not None:
                vix.append(round(lastv, 2))
        if len(vix) < nmin * 0.8:
            vix = [day['vix']] * len(spot)
        vix = vix[:len(spot)]
        d0 = datetime.date.fromisoformat(ds)
        exps = [e for e in day['e'] if (datetime.date.fromisoformat(e) - d0).days <= MAX_DTE]
        hi_s = max(spot)
        strikes = sorted({r[1] for r in day['c'] + day['p'] if r[0] < len(exps) and abs(r[1] / hi_s - 1) <= BAND})
        x = []
        for ei, e in enumerate(exps):
            T = (datetime.date.fromisoformat(e) - d0).days / 365
            rec = {}
            for typ, key in (('CE', 'ce'), ('PE', 'pe')):
                m = rows_by_strike(day, ei, typ)
                pm = rows_by_strike(prev, prev['e'].index(e), typ) if prev and e in prev['e'] else {}
                close = [m[k][5] if k in m else 0 for k in strikes]
                ivs = [implied_vol(c, day['s'], k, T, typ) if c > 0.05 else None for k, c in zip(strikes, close)]
                rec[key] = fill_iv(ivs, strikes, day['vix'])
                rec['c' + key] = close
                rec['o' + key] = [m[k][7] if k in m else 0 for k in strikes]
                rec['po' + key] = [pm[k][7] if k in pm else 0 for k in strikes]
                rec['pc' + key] = [pm[k][5] if k in pm else 0 for k in strikes]
            x.append(rec)
        doc = {'d': ds, 'step': step, 'n': len(spot), 's': spot, 'v': vix, 'pc': round(prev_close[ds], 2), 'lot': day['lot'], 'e': exps, 'k': strikes, 'x': x}
        with open(os.path.join(OUT, ds + '.json'), 'w') as f:
            json.dump(doc, f, separators=(',', ':'))
        built.append({'d': ds, 'n': len(spot), 'step': step})
        print(ds, len(spot), 'bars', 'step', step, len(exps), 'expiries', len(strikes), 'strikes')
    json.dump({'days': built}, open(os.path.join(OUT, 'index.json'), 'w'), separators=(',', ':'))
    print('built', len(built), 'days')


if __name__ == '__main__':
    main()
