"""Regenerate data/ : download NSE F&O bhavcopies for every trading day and keep only NIFTY index options.

Usage: python3 -I fetch_fo.py  (output goes to ../data relative to this script)


Output: <out>/days/YYYY-MM-DD.json (compact per-day option data)
        <out>/index.json (trading dates + NIFTY OHLC + India VIX)
"""
import json, zipfile, io, csv, sys, os, time, datetime, urllib.request, urllib.error
import concurrent.futures as cf

RAW = os.path.join(os.path.dirname(os.path.abspath(__file__)), 'rawdata')
OUT = sys.argv[1] if len(sys.argv) > 1 else os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', 'data')
UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36'
MAX_DTE = 120          # keep expiries up to ~4 months out
STRIKE_BAND = 0.18     # keep strikes within +/-18% of spot
OLD_LOT = 25           # NIFTY lot size before Nov 2024 (old bhavcopy format has no lot column)


def fetch(url):
    req = urllib.request.Request(url, headers={'User-Agent': UA, 'Referer': 'https://www.nseindia.com/', 'Accept': '*/*'})
    with urllib.request.urlopen(req, timeout=60) as r:
        return r.read()


def ensure(name, symbol):
    p = os.path.join(RAW, name)
    if not os.path.exists(p):
        os.makedirs(RAW, exist_ok=True)
        req = urllib.request.Request(f'https://query1.finance.yahoo.com/v8/finance/chart/{symbol}?range=3y&interval=1d', headers={'User-Agent': UA})
        with urllib.request.urlopen(req, timeout=60) as r, open(p, 'wb') as f:
            f.write(r.read())


def trading_dates():
    ensure('nsei.json', '%5ENSEI'); ensure('vix.json', '%5EINDIAVIX')
    d = json.load(open(os.path.join(RAW, 'nsei.json')))['chart']['result'][0]
    ts = d['timestamp']; q = d['indicators']['quote'][0]
    vix = json.load(open(os.path.join(RAW, 'vix.json')))['chart']['result'][0]
    vmap = {t: c for t, c in zip(vix['timestamp'], vix['indicators']['quote'][0]['close'])}
    out = []
    for i, t in enumerate(ts):
        day = (datetime.datetime.utcfromtimestamp(t) + datetime.timedelta(hours=5, minutes=30)).date()
        if q['close'][i] is None:
            continue
        out.append({'d': str(day), 'o': q['open'][i], 'h': q['high'][i], 'l': q['low'][i], 'c': q['close'][i],
                    'vix': vmap.get(t)})
    return out


def num(x):
    try:
        f = float(x)
    except Exception:
        return 0.0
    return round(f, 2)


def parse_new(lines, day):
    r = csv.DictReader(lines)
    rows = [x for x in r if x['TckrSymb'] == 'NIFTY' and x['FinInstrmTp'] == 'IDO']
    spot = None
    out = []
    for x in rows:
        spot = float(x['UndrlygPric'] or 0) or None
        out.append((x['XpryDt'], float(x['StrkPric']), x['OptnTp'], num(x['OpnPric']), num(x['HghPric']), num(x['LwPric']),
                    num(x['ClsPric']), num(x['SttlmPric']), int(float(x['OpnIntrst'] or 0)), int(float(x['TtlTradgVol'] or 0)),
                    int(float(x['NewBrdLotQty'] or 0))))
    return out, spot


def parse_old(lines, day):
    r = csv.DictReader(lines)
    rows = [x for x in r if x.get('SYMBOL') == 'NIFTY' and x.get('INSTRUMENT') == 'OPTIDX']
    out = []
    for x in rows:
        exp = datetime.datetime.strptime(x['EXPIRY_DT'], '%d-%b-%Y').strftime('%Y-%m-%d')
        out.append((exp, float(x['STRIKE_PR']), x['OPTION_TYPE'], num(x['OPEN']), num(x['HIGH']), num(x['LOW']),
                    num(x['CLOSE']), num(x['SETTLE_PR']), int(float(x['OPEN_INT'] or 0)), int(float(x['CONTRACTS'] or 0)), OLD_LOT))
    return out, None


def build_day(rec, rows, spot_from_bhav):
    day = rec['d']
    d0 = datetime.date.fromisoformat(day)
    spot = spot_from_bhav or rec['c']
    exps = sorted({r[0] for r in rows if
                   0 <= (datetime.date.fromisoformat(r[0]) - d0).days <= MAX_DTE})
    keep = [r for r in rows if r[0] in exps and abs(r[1] / spot - 1) <= STRIKE_BAND]
    lot = max({r[10] for r in keep if r[10] > 0} or {OLD_LOT})
    eidx = {e: i for i, e in enumerate(exps)}
    calls, puts = [], []
    for r in keep:
        row = [eidx[r[0]], int(r[1]), r[3], r[4], r[5], r[6], r[7], r[8], r[9]]
        (calls if r[2] == 'CE' else puts).append(row)
    return {'d': day, 's': round(spot, 2), 'o': rec['o'], 'h': rec['h'], 'l': rec['l'], 'c': rec['c'],
            'vix': rec['vix'], 'lot': lot, 'e': exps, 'c': calls, 'p': puts}


def process(rec):
    day = rec['d']
    path = os.path.join(OUT, 'days', day + '.json')
    if os.path.exists(path):
        return day, 'skip'
    dt = datetime.date.fromisoformat(day)
    new_url = f'https://nsearchives.nseindia.com/content/fo/BhavCopy_NSE_FO_0_0_0_{dt.strftime("%Y%m%d")}_F_0000.csv.zip'
    old_url = f'https://nsearchives.nseindia.com/content/historical/DERIVATIVES/{dt.strftime("%Y")}/{dt.strftime("%b").upper()}/fo{dt.strftime("%d%m%Y")}bhav.csv.zip'
    data = None; fmt = None
    for attempt in range(4):
        try:
            try:
                data = fetch(new_url); fmt = 'new'
            except urllib.error.HTTPError as e:
                if e.code != 404:
                    raise
                data = fetch(old_url); fmt = 'old'
            break
        except Exception as e:
            if attempt == 3:
                return day, f'ERR {e}'
            time.sleep(2 * (attempt + 1))
    z = zipfile.ZipFile(io.BytesIO(data))
    lines = z.read(z.namelist()[0]).decode('utf-8', errors='replace').splitlines()
    rows, spot = (parse_new if fmt == 'new' else parse_old)(lines, day)
    if not rows:
        return day, 'empty'
    doc = build_day(rec, rows, spot)
    with open(path, 'w') as f:
        json.dump(doc, f, separators=(',', ':'))
    return day, f'{fmt} {len(rows)}->{len(doc["c"]) + len(doc["p"])}'


def main():
    os.makedirs(os.path.join(OUT, 'days'), exist_ok=True)
    recs = trading_dates()
    json.dump({'days': recs}, open(os.path.join(OUT, 'index.json'), 'w'), separators=(',', ':'))
    print('trading days', len(recs), recs[0]['d'], '->', recs[-1]['d'], flush=True)
    done = 0; errors = []
    with cf.ThreadPoolExecutor(max_workers=6) as ex:
        for day, status in ex.map(process, recs):
            done += 1
            if status.startswith('ERR') or status == 'empty':
                errors.append((day, status))
            if done % 50 == 0 or status.startswith('ERR') or status == 'empty':
                print(f'[{done}/{len(recs)}] {day} {status}', flush=True)
    print('DONE. errors:', errors, flush=True)


if __name__ == '__main__':
    main()
