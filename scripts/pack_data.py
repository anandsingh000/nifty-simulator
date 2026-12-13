"""Pack the per-day data files into a few gzipped bundles.

GitHub's web upload accepts at most 100 files at a time and 25 MB per file, while the datasets hold
thousands of small per-day files. This packs them into JSON Lines bundles (one day per line, gzip):

    data/nifty/index.json, days-<year>.jsonl.gz, paths.jsonl.gz
    data/sensex/index.json, days.jsonl.gz, paths.jsonl.gz
    data/crude/index.json, days.jsonl.gz

server.js reads these bundles directly. The per-day folders are removed after packing, so the
repository stays small; the fetch / build scripts still write per-day files first — run this
script afterwards.

Usage: python3 -I pack_data.py [project_dir]
"""
import gzip, json, os, shutil, sys

ROOT = os.path.normpath(sys.argv[1]) if len(sys.argv) > 1 else os.path.join(os.path.dirname(os.path.abspath(__file__)), '..')
DATA = os.path.join(ROOT, 'data')


def pack(src_dir, out_file, by_year=False):
    files = sorted(f for f in os.listdir(src_dir) if f.endswith('.json') and f[0].isdigit())
    groups = {}
    for f in files:
        groups.setdefault(f[:4] if by_year else 'all', []).append(f)
    outs = []
    for key, fs in sorted(groups.items()):
        out = out_file.replace('<year>', key) if by_year else out_file
        os.makedirs(os.path.dirname(out), exist_ok=True)
        with gzip.open(out, 'wt', compresslevel=9) as fh:
            for f in fs:
                fh.write(json.dumps(json.load(open(os.path.join(src_dir, f))), separators=(',', ':')) + '\n')
        outs.append((out, len(fs), os.path.getsize(out)))
    shutil.rmtree(src_dir)
    return outs


def move(src, dst):
    os.makedirs(os.path.dirname(dst), exist_ok=True)
    shutil.move(src, dst)


def main():
    total = []
    move(os.path.join(DATA, 'index.json'), os.path.join(DATA, 'nifty', 'index.json'))
    total += pack(os.path.join(DATA, 'days'), os.path.join(DATA, 'nifty', 'days-<year>.jsonl.gz'), by_year=True)
    total += pack(os.path.join(DATA, 'intraday_path'), os.path.join(DATA, 'nifty', 'paths.jsonl.gz'))
    shutil.rmtree(os.path.join(DATA, 'intraday'), ignore_errors=True)
    total += pack(os.path.join(DATA, 'sensex', 'days'), os.path.join(DATA, 'sensex', 'days.jsonl.gz'))
    total += pack(os.path.join(DATA, 'sensex', 'intraday_path'), os.path.join(DATA, 'sensex', 'paths.jsonl.gz'))
    total += pack(os.path.join(DATA, 'crude', 'days'), os.path.join(DATA, 'crude', 'days.jsonl.gz'))
    for out, n, size in total:
        print(f'{os.path.relpath(out, ROOT):45s} {n:5d} days {size / 1e6:6.2f} MB')


if __name__ == '__main__':
    main()
