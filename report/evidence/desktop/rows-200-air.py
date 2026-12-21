#!/usr/bin/env python3
"""rows-200-air.py RUNS: the five paired 200-row runs on the MacBook with 8 GB, from their request logs.

For each pair, the time from the first to the last model request of each version (loop-t.jsonl is Mercury 1.1.10,
loop-o.jsonl is Mercury 2.0 at 25d89cdbf; each line has the time "t" of a request to the local model server).
It also writes rows-200-air-requests.tsv: each request's time from the first request of its run."""
import glob, json, os, statistics, sys

RUNS = sys.argv[1] if len(sys.argv) > 1 else "/Volumes/BIWIN/quicksilver-scratch/tmp/R4/air200"
OUT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "rows-200-air-requests.tsv")


def times(path):
    out = []
    with open(path, "rb") as f:
        for line in f:
            try:
                t = json.loads(line).get("t")
            except Exception:
                continue
            if t is not None:
                out.append(t)
    return out


old, new, ratio, rows = [], [], [], ["pair\tversion\trequest\tseconds_from_first"]
for n in range(1, 6):
    run = glob.glob(os.path.join(RUNS, str(n), "drive", "runs", "R4-air-timing-*"))[0]
    t = times(os.path.join(run, "loop-t.jsonl"))
    o = times(os.path.join(run, "loop-o.jsonl"))
    for side, ts in (("Mercury 1.1", t), ("Mercury 2.0", o)):
        rows += [f"{n}\t{side}\t{i + 1}\t{x - ts[0]:.3f}" for i, x in enumerate(ts)]
    a, b = t[-1] - t[0], o[-1] - o[0]
    print(f"pair {n}: Mercury 1.1 {a:.2f} s ({len(t)} requests), Mercury 2.0 {b:.3f} s ({len(o)} requests), ratio {a / b:.1f}")
    old.append(a); new.append(b); ratio.append(a / b)
open(OUT, "w").write("\n".join(rows) + "\n")
print(f"medians: Mercury 1.1 {statistics.median(old):.2f} s, Mercury 2.0 {statistics.median(new):.3f} s, median paired ratio {statistics.median(ratio):.1f}; ratios {min(ratio):.1f} to {max(ratio):.1f}")
