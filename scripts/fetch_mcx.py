"""Download MCX CRUDEOIL end-of-day data (options on futures + futures) for every trading day.

MCX sits behind a bot filter, so this needs a browser-impersonating HTTP client:
    python3 -m venv /tmp/mcxvenv && /tmp/mcxvenv/bin/pip install curl_cffi
    /tmp/mcxvenv/bin/python -I fetch_mcx.py <raw_out_dir> [nifty_index_json]

The result is a per-day cache (<raw_out_dir>/days/YYYY-MM-DD.json) holding only CRUDEOIL rows:
    opt: [expiryISO, strike, CE/PE, open, high, low, close, prevClose, volume, openInterest]
    fut: [expiryISO, open, high, low, close, prevClose, volume, openInterest]
`build_crude.py` turns that cache into data/crude/. The script resumes: existing days are skipped.
"""
import json, os, sys, time, datetime, threading
import concurrent.futures as cf

RAW = sys.argv[1]
NIFTY_INDEX = sys.argv[2] if len(sys.argv) > 2 else os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', 'data', 'index.json')
H = {'Accept': 'application/json, text/plain, */*', 'Referer': 'https://www.mcxindia.com/market-data/bhavcopy', 'X-Requested-With': 'XMLHttpRequest'}
local = threading.local()


def session():
    if not hasattr(local, 's'):
        from curl_cffi import requests as cr
        local.s = cr.Session(impersonate='chrome')
        local.s.get('https://www.mcxindia.com/market-data/bhavcopy', timeout=30)
    return local.s


def iso(exp):
    return datetime.datetime.strptime(exp.strip(), '%d%b%Y').strftime('%Y-%m-%d')


def process(d):
    out = os.path.join(RAW, 'days', d + '.json')
    if os.path.exists(out):
        return d, 'skip'
    dt = datetime.date.fromisoformat(d)
    q = f'InstrumentName=ALL&fromDate={dt.strftime("%d/%m/%Y")}'   # MCX expects DD/MM/YYYY
    for attempt in range(5):
        try:
            r = session().get('https://www.mcxindia.com/market-data/bhavcopy/GetDateWiseBhavCopy?' + q, timeout=120, headers=H)
            j = r.json()
            rows = j.get('Data')
            if rows is None:
                return d, 'no data' if j.get('IsSuccess') is False else f'ERR {str(j)[:60]}'
            # for dates it does not have, MCX silently returns the latest day: verify the day
            got = datetime.datetime.strptime(rows[0]['DateDisplay'], '%d %b %Y').date()
            if got != dt:
                return d, f'wrong day returned ({got})'
            opt, fut = [], []
            for x in rows:
                if x.get('Symbol', '').strip() != 'CRUDEOIL':
                    continue
                if x.get('InstrumentName') == 'OPTFUT' and x.get('StrikePrice') not in (None, '', 0, '0'):
                    opt.append([iso(x['ExpiryDate']), float(x['StrikePrice']), x['OptionType'], x['Open'], x['High'], x['Low'], x['Close'], x['PreviousClose'], x['Volume'], x['OpenInterest']])
                elif x.get('InstrumentName') == 'FUTCOM':
                    fut.append([iso(x['ExpiryDate']), x['Open'], x['High'], x['Low'], x['Close'], x['PreviousClose'], x['Volume'], x['OpenInterest']])
            if not opt or not fut:
                return d, 'empty'
            json.dump({'d': d, 'opt': opt, 'fut': fut}, open(out, 'w'), separators=(',', ':'))
            return d, f'{len(opt)} opt {len(fut)} fut'
        except Exception as e:
            if attempt == 4:
                return d, f'ERR {str(e)[:70]}'
            time.sleep(5 * (attempt + 1))


def main():
    os.makedirs(os.path.join(RAW, 'days'), exist_ok=True)
    days = [r['d'] for r in json.load(open(NIFTY_INDEX))['days']]
    done = 0
    with cf.ThreadPoolExecutor(max_workers=2) as ex:
        for d, st in ex.map(process, days):
            done += 1
            if done % 25 == 0 or st.startswith('ERR'):
                print(f'[{done}/{len(days)}] {d} {st}', flush=True)
    print('DONE', flush=True)


if __name__ == '__main__':
    main()
