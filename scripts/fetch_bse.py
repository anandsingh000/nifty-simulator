"""Build the SENSEX dataset: BSE equity-derivatives bhavcopy (SENSEX index options) + SENSEX index
daily OHLC from Yahoo Finance.

Output: <out>/days/YYYY-MM-DD.json  (same compact format as the NIFTY dataset)
        <out>/index.json           (trading days: [date, open, high, low, close, indiaVix])

Usage: python3 -I fetch_bse.py [out_dir] [nifty_index_json]
The trading calendar is taken from the NIFTY index file (NSE and BSE holidays are the same).
"""
import csv, io, json, os, sys, time, datetime, urllib.request, urllib.error
import concurrent.futures as cf

OUT = sys.argv[1] if len(sys.argv) > 1 else os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', 'data', 'sensex')
NIFTY_INDEX = sys.argv[2] if len(sys.argv) > 2 else os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', 'data', 'index.json')
UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36'
MAX_DTE, BAND = 120, 0.18


def fetch(url):
    req = urllib.request.Request(url, headers={'User-Agent': UA, 'Referer': 'https://www.bseindia.com/markets/marketinfo/bhavcopy'})
    with urllib.request.urlopen(req, timeout=60) as r:
        return r.read()


def num(x):
    try:
        return round(float(x), 2)
    except Exception:
        return 0.0


def build_day(rec, rows, spot_bhav):
    day, d0 = rec['d'], datetime.date.fromisoformat(rec['d'])
    spot = spot_bhav or rec['c']
    exps = sorted({r[0] for r in rows if 0 <= (datetime.date.fromisoformat(r[0]) - d0).days <= MAX_DTE})
    keep = [r for r in rows if r[0] in exps and abs(r[1] / spot - 1) <= BAND]
    eidx = {e: i for i, e in enumerate(exps)}
    # BSE sets the lot size per expiry: keep it for each expiry, nearest expiry is the default
    le = [max({r[10] for r in keep if r[0] == e and r[10] > 0} or {20}) for e in exps]
    lot = le[0]
    calls, puts = [], []
    for r in keep:
        row = [eidx[r[0]], int(r[1]), r[3], r[4], r[5], r[6], r[7], r[8], r[9]]
        (calls if r[2] == 'CE' else puts).append(row)
    return {'d': day, 's': round(spot, 2), 'o': rec['o'], 'h': rec['h'], 'l': rec['l'], 'vix': rec['vix'], 'lot': lot, 'le': le, 'e': exps, 'c': calls, 'p': puts}


def process(rec):
    day, dt = rec['d'], datetime.date.fromisoformat(rec['d'])
    path = os.path.join(OUT, 'days', day + '.json')
    if os.path.exists(path):
        return day, 'skip'
    url = f'https://www.bseindia.com/download/BhavCopy/Derivative/BhavCopy_BSE_FO_0_0_0_{dt.strftime("%Y%m%d")}_F_0000.CSV'
    data = None
    for attempt in range(5):
        try:
            data = fetch(url)
            if not data.startswith(b'TradDt'):
                raise ValueError('not a bhavcopy')
            break
        except Exception as e:
            if attempt == 4:
                return day, f'ERR {e}'
            time.sleep(3 * (attempt + 1))
    rows, spot = [], None
    for x in csv.DictReader(io.StringIO(data.decode('utf-8', errors='replace'))):
        if x.get('TckrSymb') != 'SENSEX' or x.get('FinInstrmTp') != 'IDO' or not x.get('StrkPric'):
            continue
        spot = float(x['UndrlygPric'] or 0) or spot
        rows.append((x['XpryDt'], float(x['StrkPric']), x['OptnTp'], num(x['OpnPric']), num(x['HghPric']), num(x['LwPric']),
                     num(x['ClsPric']), num(x['SttlmPric']), int(float(x['OpnIntrst'] or 0)), int(float(x['TtlTradgVol'] or 0)),
                     int(float(x.get('NewBrdLotQty') or 0))))
    if not rows:
        return day, 'empty'
    with open(path, 'w') as f:
        json.dump(build_day(rec, rows, spot), f, separators=(',', ':'))
    return day, f'{len(rows)}->{len(json.load(open(path))["c"]) + len(json.load(open(path))["p"])}'


def main():
    os.makedirs(os.path.join(OUT, 'days'), exist_ok=True)
    # SENSEX index daily bars from Yahoo, aligned to the NIFTY trading calendar
    req = urllib.request.Request('https://query1.finance.yahoo.com/v8/finance/chart/%5EBSESN?range=3y&interval=1d', headers={'User-Agent': UA})
    d = json.load(urllib.request.urlopen(req, timeout=60))['chart']['result'][0]
    q = d['indicators']['quote'][0]
    ist = datetime.timedelta(hours=5, minutes=30)
    pos = {}
    for i, t in enumerate(d['timestamp']):
        if q['close'][i] is not None:
            pos[str((datetime.datetime.utcfromtimestamp(t) + ist).date())] = i
    recs = []
    for r in json.load(open(NIFTY_INDEX))['days']:
        i = pos.get(r['d'])
        if i is None:
            continue
        recs.append({'d': r['d'], 'o': q['open'][i], 'h': q['high'][i], 'l': q['low'][i], 'c': q['close'][i], 'vix': r['vix']})
    print('calendar days', len(recs), recs[0]['d'], '->', recs[-1]['d'], flush=True)
    done, errors, ok = 0, [], []
    with cf.ThreadPoolExecutor(max_workers=4) as ex:
        for day, status in ex.map(process, recs):
            done += 1
            if status.startswith('ERR') or status == 'empty':
                errors.append((day, status))
            elif status != 'skip':
                ok.append(day)
            if done % 100 == 0:
                print(f'[{done}/{len(recs)}] {day} {status}', flush=True)
    have = sorted(f[:-5] for f in os.listdir(os.path.join(OUT, 'days')) if f.endswith('.json'))
    keep = [r for r in recs if r['d'] in set(have)]
    json.dump({'days': keep}, open(os.path.join(OUT, 'index.json'), 'w'), separators=(',', ':'))
    print('DONE. days with data', len(keep), keep[0]['d'] if keep else '-', '->', keep[-1]['d'] if keep else '-', '| errors', len(errors), errors[:8], flush=True)


if __name__ == '__main__':
    main()
