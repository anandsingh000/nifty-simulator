# NIFTY / SENSEX / CRUDEOIL Option Strategy Builder, Backtester & Simulator

Sensibull / Opstra-style option strategy builder, backtester and intraday simulator for **NIFTY 50** (NSE), **SENSEX** (BSE) and **CRUDEOIL** (MCX) options, with an instrument switch in the header. Everything is served from files in this folder — the app makes no network requests of its own at run time, so it runs on Render (or any Node host) as is.
Entry and exit happen at the **real NSE closing premium** of every trading day, so you can see
what the market looked like after the close on any date and what a strategy would have made or lost.

## Run

```bash
cd nifty-option-backtester
npm start              # same as: node server.js  → http://localhost:3000 (no npm dependencies)
```

The port comes from `PORT` (defaults to 3000) and the server binds to `0.0.0.0`, so it runs as is on any host.

## Deploy

**Render (free plan) — permanent hosting**

1. Push this folder to a GitHub repository (the `data/` folder, ~45 MB, is part of the repo):
   ```bash
   git init && git add . && git commit -m "NIFTY option backtester"
   git remote add origin <your GitHub repo URL> && git push -u origin main
   ```
2. On Render: **New → Blueprint**, select the repository, **Apply**. `render.yaml` configures everything (Node runtime, `node server.js`, health check `/api/index`).
   Manual alternative: **New → Web Service** → repository → Runtime *Node* → Build Command `npm install --omit=dev` → Start Command `node server.js`.
3. The free plan sleeps after 15 minutes of inactivity; the first request afterwards takes up to a minute.

### Daily automatic update

The server keeps itself current without any scheduled task: on start-up, every 30 minutes while running, and whenever a request arrives after a quiet period, it checks for trading days that are missing from the dataset. For each missing weekday (today only after 7:30 PM IST, when the exchanges have published their bhavcopies) it downloads the NSE / BSE bhavcopy, the index bars and the 1-minute intraday path from Yahoo Finance and adds the day to the dataset. The header shows the status.

Newly downloaded days are appended under `data/live/` (not part of the repository). That folder is a rolling window of the newest 250 trading days: when a new day is added and the window is full, the oldest live day is removed, so it never grows beyond roughly 20 MB. The bundled history in `data/nifty`, `data/sensex` and `data/crude` is never touched.

- On Render's free plan the disk is ephemeral: `data/live/` is lost whenever the service restarts and those days are simply downloaded again on the next wake-up, so the app is still up to date.
- With a persistent disk (paid plan) the live store survives restarts.
- To fold new days into the repository itself, run the fetch scripts and `pack_data.py` from time to time and push.
- CRUDEOIL cannot be refreshed automatically — MCX refuses non-browser clients — so it stays a snapshot until `fetch_mcx.py` is run again.

### Updating the data

The datasets are snapshots (2 Jan 2024 → 11 Dec 2026). The scripts write per-day files first; run `scripts/pack_data.py` afterwards to rebuild the bundles, then commit and push (Render redeploys automatically).

| Step | Command | Needs |
|---|---|---|
| 1. NIFTY end-of-day | `python3 -I scripts/fetch_fo.py` | internet (NSE archives, Yahoo) |
| 1. SENSEX end-of-day | `python3 -I scripts/fetch_bse.py` | internet (BSE, Yahoo) |
| 1. Intraday paths | `python3 -I scripts/build_paths.py [--sym SENSEX] <raw_dir>` | Yahoo `nsei_*` / `bsesn_*` 1m / 5m / 60m downloads (and matching `vix_*` files) in `<raw_dir>` |
| 1. CRUDEOIL | `scripts/fetch_mcx.py <raw_dir>` then `python3 -I scripts/build_crude.py <raw_dir>` | a Python venv with `curl_cffi` (MCX blocks plain HTTP clients) |
| 2. Pack | `python3 -I scripts/pack_data.py` | — |

Caches are bounded on purpose, so the free 512 MB Render plan is enough.

**Temporary public link (no account)** — while the app runs locally:

```bash
cloudflared tunnel --url http://localhost:3000
```

prints a public `https://….trycloudflare.com` URL that works as long as the tunnel process runs.

## Tabs

| Tab | What it does |
|---|---|
| **Strategy & Backtest** | Pick an entry date, expiry (dropdown of the expiries listed on that date, past ones marked as such, or type any past expiry date in the *Expiry date* field — the entry date then moves about 30 days before it), ready-made strategy (or click B / S on the option chain). Shows payoff at expiry, day-by-day P&L, cumulative P&L vs NIFTY, and the same strategy repeated on every historical date (win rate, average P&L, total P&L). Exit at expiry or on a custom date. |
| **Market Close Data** | NIFTY 50 open / high / low / close / change / India VIX for every trading day, with a price chart and month filter. |
| **Historical Option Chain** | Closing premium, change, volume and open interest for every strike and expiry on any date, OI-by-strike chart, put/call OI ratio and max-pain strike. |
| **Option Chain Simulator** | Opstra-style replay for any back date: pick a start date, payoff date and any expiry that existed on that date (including long-expired ones), then step or play through time with 1 min / 5 min / 15 min / 30 min / 1 hour / 1 day timeframes (whichever Yahoo has for that date). Shows spot, change, implied futures, lot size, ATM IV, VIX, the full chain (OI, LTP, IV, delta per strike) and lets you buy / sell strikes at the simulated time with live position P&L. |
| **Open Interest Simulator** | Same controls: CE / PE open interest by strike, total CE OI, PE OI, put/call ratio and max-pain strike at any simulated time, plus the day's (or range's) OI and PCR lines. |

## Data

The app only reads files in `data/` — there are no run-time network calls. To keep the repository easy to upload (GitHub's web upload allows 100 files and 25 MB per request), the per-day records are packed into a few gzipped JSON Lines bundles (one day per line) that `server.js` reads directly:

| File | Contents |
|---|---|
| `data/nifty/index.json` | NIFTY 50 trading days with open / high / low / close and India VIX (Yahoo Finance) |
| `data/nifty/days-<year>.jsonl.gz` | NIFTY index options per day from the NSE F&O bhavcopy (UDiFF): `[expiryIndex, strike, open, high, low, close, settle, openInterest, volume]`, expiries up to 120 days out, strikes within ±18 % of spot, lot size per expiry |
| `data/nifty/paths.jsonl.gz` | Intraday NIFTY / India VIX path per day: 1-minute bars for the last ~30 days, 5-minute for ~60, 60-minute for ~2 years |
| `data/sensex/…` | The same for SENSEX: BSE equity-derivatives bhavcopy, SENSEX index bars from Yahoo (`^BSESN`, India VIX as the volatility proxy) |
| `data/crude/…` | MCX crude oil options (`OPTFUT`) with the near-month futures as underlying (lot size 100, no volatility index, no intraday path) |

Coverage: 2 Jan 2024 → 11 Dec 2026, 722 trading days per instrument.

## Methodology

- Entry price = closing premium on the entry date; P&L is marked at each day's closing premium until exit.
- On expiry day the option is valued at intrinsic value against the closing spot (NSE settlement).
- If a contract did not trade on a day, the bhavcopy only carries a stale settlement price; the backtest instead marks it with Black-Scholes using the contract's last observed implied volatility (India VIX as the initial fallback). Such days are flagged with `*`.
- "Repeat on every date" uses strikes at the same distance from each day's ATM strike and the expiry closest in DTE to the current one, entering every second trading day with 1 lot.
- Excludes brokerage, taxes, slippage and margin. Educational use only — not investment advice.
