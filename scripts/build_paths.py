"""Build data/intraday_path/YYYY-MM-DD.json : the finest available intraday NIFTY / India VIX
path per trading day (1-minute, else 5-minute, else 60-minute bars from Yahoo Finance).

Usage: python3 -I build_paths.py [--sym NIFTY|SENSEX] <raw_dir> [<raw_dir> ...]
Each raw_dir may contain nsei_1m*.json / nsei_5m*.json / nsei_60m*.json (bsesn_* for SENSEX) and vix_* equivalents.
1-minute bars already stored in data/intraday/ are reused as well.
"""
import json, os, sys, glob, datetime, collections

HERE = os.path.dirname(os.path.abspath(__file__))
DATA = os.path.join(HERE, '..', 'data')
OUT = os.path.join(DATA, 'intraday_path')
IST = datetime.timedelta(hours=5, minutes=30)


def bars(raw_dirs, prefix, pattern):
    out = {}
    for d in raw_dirs:
        for f in glob.glob(os.path.join(d, pattern)):
            res = json.load(open(f))['chart'].get('result')
            if not res:
                continue
            q = res[0]['indicators']['quote'][0]
            for t, c in zip(res[0]['timestamp'], q['close']):
                if c is not None:
                    out[t] = c
    return out


def by_day(bars):
    days = collections.defaultdict(dict)
    for t, c in bars.items():
        dt = datetime.datetime.utcfromtimestamp(t) + IST
        if 9 * 60 + 15 <= dt.hour * 60 + dt.minute <= 15 * 60 + 29:
            days[dt.date()][t] = c
    return days


def main():
    args = sys.argv[1:]
    sym, out_dir = 'NIFTY', OUT
    if args and args[0] == '--sym':
        sym = args[1]
        if sym == 'SENSEX':
            out_dir = os.path.join(DATA, 'sensex', 'intraday_path')
        args = args[2:]
    raw = args
    prefix = 'nsei' if sym == 'NIFTY' else 'bsesn'
    os.makedirs(out_dir, exist_ok=True)
    src = {}
    for step in (1, 5, 60):
        src[step] = (by_day(bars(raw, prefix, f'{prefix}_{step}m*.json')), by_day(bars(raw, 'vix', f'vix_{step}m*.json')))
    # reuse 1-minute paths already built in data/intraday
    for f in (glob.glob(os.path.join(DATA, 'intraday', '2*.json')) if sym == 'NIFTY' else []):
        j = json.load(open(f))
        if j.get('step') == 1 and len(j.get('s', [])) >= 300:
            base = datetime.date.fromisoformat(j['d'])
            start = datetime.datetime(base.year, base.month, base.day, 9, 15) - IST
            epoch = datetime.datetime(1970, 1, 1)
            src[1][0][base] = {int((start + datetime.timedelta(minutes=i) - epoch).total_seconds()): v for i, v in enumerate(j['s'])}
            if len(j.get('v', [])) == len(j['s']):
                src[1][1][base] = {int((start + datetime.timedelta(minutes=i) - epoch).total_seconds()): v for i, v in enumerate(j['v'])}

    all_days = set()
    for step in src:
        all_days |= set(src[step][0])
    index = []
    for d in sorted(all_days):
        chosen = None
        for step in (1, 5, 60):
            sp = src[step][0].get(d)
            if sp and len(sp) >= (375 if step == 1 else 75 if step == 5 else 6):
                chosen = step
                break
        if not chosen:
            continue
        sp = sorted(src[chosen][0][d].items())
        vx = src[chosen][1].get(d, {})
        s = [round(c, 2) for _, c in sp]
        v, last = [], None
        for t, _ in sp:
            if t in vx:
                last = vx[t]
            v.append(round(last, 2) if last is not None else None)
        if any(x is None for x in v):
            v = [x if x is not None else (next((y for y in v if y is not None), 15)) for x in v]
        doc = {'d': str(d), 'step': chosen, 's': s, 'v': v}
        with open(os.path.join(out_dir, str(d) + '.json'), 'w') as f:
            json.dump(doc, f, separators=(',', ':'))
        index.append({'d': str(d), 'step': chosen, 'n': len(s)})
    json.dump({'days': index}, open(os.path.join(out_dir, 'index.json'), 'w'), separators=(',', ':'))
    c = collections.Counter(r['step'] for r in index)
    print('days', len(index), 'by step', dict(c), 'range', index[0]['d'], '->', index[-1]['d'])


if __name__ == '__main__':
    main()
