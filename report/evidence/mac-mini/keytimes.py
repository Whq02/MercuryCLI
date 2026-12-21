#!/usr/bin/python3
"""keytimes.py RUN [RUN...]: from drive --clock runs of twenty %tap keys, `hello` and Enter: each side's key to the first
byte drawn over every key (median, p90), and Enter to the first paint of a row above the composer (y < 30), each run."""
import json, statistics as st, sys
W = '/Volumes/BIWIN/quicksilver-scratch'
for side, label in (('t', "today's"), ('o', 'ours')):
    firsts, rows = [], []
    for run in sys.argv[1:]:
        shots = json.load(open(f'{W}/drive/runs/{run}/{side}.json'))['shots']
        firsts += [s['ms']['first'] for s in shots if s['after'].startswith('%tap') and 'ms' in s and s['ms'].get('first') is not None]
        ms = [s for s in shots if s['after'] == '\\r' and 'ms' in s][-1]['ms']
        rows.append(next((at for at, hit in zip(ms['paints'], ms['rows']) if any(y < 30 for y in hit)), None))
    q = sorted(firsts)
    print(f"{label}: key to the first byte drawn over {len(q)} keys: median {st.median(q):.1f} ms, p90 {q[int(len(q) * 0.9) - 1]:.1f} ms; "
          f"Enter to the first paint above the composer, each run: {rows} ms, median {st.median([r for r in rows if r is not None]):.1f}")
