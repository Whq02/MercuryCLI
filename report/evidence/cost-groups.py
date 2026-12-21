#!/usr/bin/env python3
"""cost-groups.py: the cost of one task in each group of 12 runs, from the cost-runs logs.

Arms (cost-runner.py): A is OMP 19.8.6, F is opencode 2.6.6, T and S are two earlier builds of Mercury 2.0
(T: the tool mark and the layout; S: these and the lean head), 0 is the build of the main branch.
Group 1 of A and F is log s1 (8 tasks) with log h1 (the 4 more complex tasks).
The lines of log h1 say `solved False` for the task `rename` in five arms. That was the first judgement:
one test of that library fails before any change. R2's recheck.py judged the runs again and each passed
(scoreboard.md, part 3: 36 of 36).
"""
import collections, os, re

HERE = os.path.dirname(os.path.abspath(__file__))
PASSES = {
    "A": [("s1", "h1"), ("r2",), ("r3",)],
    "F": [("s1", "h1"), ("r2",), ("r3",)],
    "T": [("g1",), ("g2",), ("g3",)],
    "S": [("g1",), ("g2",), ("g3",)],
    "0": [("m1",)],
}
cost = collections.defaultdict(list)
for name in os.listdir(HERE):
    stage = re.match(r"cost-runs-(\w+)\.log$", name)
    if not stage:
        continue
    for line in open(os.path.join(HERE, name)):
        row = re.match(r"^(\S+)\s+\S+\s+\S+\s+\d+s exit \d+ solved \w+ .*\$(\d+\.\d+)", line)
        if row:
            cost[(row.group(1), stage.group(1))].append(float(row.group(2)))
print("arm | USD for one task in each group of 12 runs | all runs | USD for one task, all runs")
for arm, passes in PASSES.items():
    each, total, runs = [], 0.0, 0
    for stages in passes:
        values = [v for s in stages for v in cost[(arm, s)]]
        each.append("%.4f (%d runs)" % (sum(values) / len(values), len(values)))
        total += sum(values)
        runs += len(values)
    print("%s | %s | %d | %.4f" % (arm, ", ".join(each), runs, total / runs))
