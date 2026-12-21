#!/usr/bin/env python3
"""summarise.py: the median and the range of each row of results.txt (wall seconds, peak memory of the root process)."""
import collections, re, statistics

wall = collections.defaultdict(list)
peak = collections.defaultdict(list)
head = []
for line in open("results.txt"):
    row = re.match(r"^(\w+) (\d+) (\w+) \w+: ([\d.]+)s exit (\d+) rss (\d+) MB", line)
    if row:
        wall[(row.group(1), row.group(3))].append(float(row.group(4)))
        peak[(row.group(1), row.group(3))].append(int(row.group(6)))
    else:
        head.append(line.rstrip())
print("\n".join(head))
print("task | harness | runs | wall seconds, median (least-most) | peak memory MB, median (least-most)")
for key in wall:
    w = sorted(wall[key]); p = sorted(peak[key])
    print("%s | %s | %d | %.2f (%.2f-%.2f) | %d (%d-%d)" % (key[0], key[1], len(w), statistics.median(w), w[0], w[-1], statistics.median(p), p[0], p[-1]))
