#!/usr/bin/python3
"""idlecalc.py RUN WATCH: from the drive's %mem moments (RUN/{o,t}.json.memory.jsonl) and sessionwatch's samples (WATCH):
each side's footprint at each moment (all processes), its peak, and the cpu seconds each process used between `%mem settled`
and `%mem idle10` (ten idle minutes) and between `settled` and `idle60` (the hour)."""
import json, sys
W = '/Volumes/BIWIN/quicksilver-scratch'
run, watch = sys.argv[1], sys.argv[2]
rows = [json.loads(l) for l in open(watch)]
def moment(side, label):
    for l in open(f'{W}/drive/runs/{run}/{side}.json.memory.jsonl'):
        m = json.loads(l)
        if m['after'] == f'%mem {label}':
            return m
def near(t):
    return min(rows, key=lambda r: abs(r['time'] - t))
def role(p, mem):
    pid = int(p)
    if mem and pid == mem.get('daemon_pid'):
        return 'daemon'
    return None
for side, label in (('t', "today's"), ('o', 'ours')):
    marks = {name: moment(side, name) for name in ('start', 'crew', 'settled', 'idle10', 'idle60')}
    print(f"== {label}")
    for name, m in marks.items():
        if m:
            r = near(m['wall'])[side]
            rss = m['mem']; total_rss = (rss['window'] or 0) + (rss['daemon'] or 0) + sum(rss['runner'])
            print(f"  {name:8} footprint {r['mb']:7.1f} MB ({len(r['procs'])} processes); resident: window {rss['window']} daemon {rss['daemon']} runner {rss['runner']} = {total_rss:.1f} MB")
    peak = max(rows, key=lambda r: r[side]['mb'])[side]['mb']
    print(f"  peak footprint over the run {peak:.1f} MB")
    for a, b in (('settled', 'idle10'), ('settled', 'idle60')):
        if marks[a] and marks[b]:
            r0, r1 = near(marks[a]['wall'])[side]['procs'], near(marks[b]['wall'])[side]['procs']
            span = marks[b]['wall'] - marks[a]['wall']
            used, parts = 0.0, []
            for pid, p in r1.items():
                c0 = r0.get(pid, {}).get('cpu', 0.0)
                d = p['cpu'] - c0
                used += d
                if d > 0.05:
                    parts.append(f"{p['name']} {p['arg'][:24]} {d:.2f}")
            print(f"  cpu {a}->{b} ({span/60:.1f} min): {used:.2f} s, {100*used/span:.2f}% of a core: " + '; '.join(sorted(parts, key=lambda s: -float(s.split()[-1]))))
