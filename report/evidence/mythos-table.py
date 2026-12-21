#!/usr/bin/env python3
"""mythos-table.py RULE.json: the counts of mythos-rule.py, at the time of the count of 2026-12-18 and now.

An agent is a distinct (sessionId, threadId) with an output record. A thread whose id starts with
"agent:acompact" is a summary helper; another thread whose id starts with "agent:" is a crewmate; the rest are
main agents. An agent is at work in a clock hour (UTC) when it has an output record in that hour."""
import collections, json, sys

CUT = "2026-12-18T16:48:51"


def kind(thread):
    if thread.startswith("agent:acompact"):
        return "helper"
    if thread.startswith("agent:"):
        return "crewmate"
    return "main"


def summary(agents, label):
    k = collections.Counter(kind(a["thread"]) for a in agents)
    hours = collections.defaultdict(set)
    hours_no_helper = collections.defaultdict(set)
    for n, a in enumerate(agents):
        for t in a["times"]:
            if not t:
                continue
            hours[t[:13]].add(n)
            if kind(a["thread"]) != "helper":
                hours_no_helper[t[:13]].add(n)
    top = max(hours.items(), key=lambda kv: len(kv[1])) if hours else ("-", set())
    top2 = max(hours_no_helper.items(), key=lambda kv: len(kv[1])) if hours_no_helper else ("-", set())
    recs = sum(len(a["times"]) for a in agents)
    print(f"{label}: agents {len(agents)} (main {k['main']}, crewmates {k['crewmate']}, summary helpers {k['helper']}); output records {recs:,}")
    print(f"  busiest hour: {len(top[1])} agents ({top[0]}:00 UTC); without the helpers: {len(top2[1])} ({top2[0]}:00 UTC)")


def main():
    data = json.load(open(sys.argv[1]))
    print(f"files read {data['files']}, output records {data['records']:,}, read errors {len(data['errors'])}")
    every = data["agents"]
    then = []
    for a in every:
        early = [t for t in a["times"] if t and t <= CUT]
        if early:
            then.append({**a, "times": early})
    summary(then, f"to {CUT} UTC, the time of the count of 2026-12-18")
    first = min(t for a in then for t in a["times"])
    print(f"  first record {first}")
    m = collections.Counter()
    for a in then:
        for model in a["models"]:
            m[model] += 1
    print("  agents by model (an agent counts once for each model it used): " + ", ".join(f"{k} {v}" for k, v in m.most_common(6)))
    summary(every, "to the last record now")
    print(f"  last record {max(t for a in every for t in a['times'] if t)}")
    print()
    print("day (UTC) | agents started | agents at work | of them summary helpers at work | output records")
    start = collections.Counter(); work = collections.defaultdict(set); helpers = collections.defaultdict(set); recs = collections.Counter()
    for n, a in enumerate(every):
        ts = [t for t in a["times"] if t]
        if not ts:
            continue
        start[ts[0][:10]] += 1
        for t in ts:
            work[t[:10]].add(n); recs[t[:10]] += 1
            if kind(a["thread"]) == "helper":
                helpers[t[:10]].add(n)
    for d in sorted(work):
        print(f"{d} | {start[d]} | {len(work[d])} | {len(helpers[d])} | {recs[d]:,}")
    roots = collections.Counter(r for a in every for r in a["roots"])
    print("agents by home folder read: " + ", ".join(f"{k} {v}" for k, v in roots.most_common()))


if __name__ == "__main__":
    main()
