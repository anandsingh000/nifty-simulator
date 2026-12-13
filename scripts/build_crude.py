"""Turn the MCX CRUDEOIL cache written by fetch_mcx.py into the app's dataset.

Output: <out>/days/YYYY-MM-DD.json  and  <out>/index.json  — same compact format as NIFTY / SENSEX.
The underlying is the near-month CRUDEOIL futures contract; the lot size (100 barrels) is fixed by
MCX and is not part of the bhavcopy.

Usage: python3 -I build_crude.py <raw_dir> [out_dir]
"""
import json, os, sys, datetime

RAW = sys.argv[1]
OUT = sys.argv[2] if len(sys.argv) > 2 else os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', 'data', 'crude')
LOT, MAX_DTE, BAND = 100, 120, 0.30


def main():
    os.makedirs(os.path.join(OUT, 'days'), exist_ok=True)
    files = sorted(f for f in os.listdir(os.path.join(RAW, 'days')) if f.endswith('.json'))
    keep, prev_close = [], None
    for f in files:
        j = json.load(open(os.path.join(RAW, 'days', f)))
        d = j['d']; d0 = datetime.date.fromisoformat(d)
        # near-month futures with actual trading, else the nearest listed
        fut = sorted(j['fut'], key=lambda r: r[0])
        near = next((r for r in fut if r[6] > 0), fut[0] if fut else None)
        if not near or not near[4]:
            continue
        spot = near[4]
        exps = sorted({r[0] for r in j['opt'] if 0 <= (datetime.date.fromisoformat(r[0]) - d0).days <= MAX_DTE})
        eidx = {e: i for i, e in enumerate(exps)}
        calls, puts = [], []
        for r in j['opt']:
            if r[0] not in eidx or abs(r[1] / spot - 1) > BAND:
                continue
            row = [eidx[r[0]], r[1], r[2], r[3], r[4], r[5], r[6], r[6], r[9], r[8]]   # settle = close on MCX
            (calls if r[2] == 'CE' else puts).append(row)
        if not calls and not puts:
            continue
        doc = {'d': d, 's': round(spot, 2), 'o': near[1], 'h': near[2], 'l': near[3], 'vix': None, 'lot': LOT, 'le': [LOT] * len(exps), 'e': exps, 'c': calls, 'p': puts}
        with open(os.path.join(OUT, 'days', d + '.json'), 'w') as fh:
            json.dump(doc, fh, separators=(',', ':'))
        keep.append({'d': d, 'o': near[1], 'h': near[2], 'l': near[3], 'c': spot, 'vix': None})
    json.dump({'days': keep}, open(os.path.join(OUT, 'index.json'), 'w'), separators=(',', ':'))
    print('crude days', len(keep), keep[0]['d'] if keep else '-', '->', keep[-1]['d'] if keep else '-')


if __name__ == '__main__':
    main()
