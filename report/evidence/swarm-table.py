#!/usr/bin/env python3
"""swarm-table.py COUNTS.json: the size of the swarm and the price of its tokens, from swarm-count.py's counts.

A session is this project's when its main agent or any agent under it ran in the Quicksilver tree, a worktree of
it or a Quicksilver scratch folder. Every agent of such a session counts, at every depth. (A session that only
names Quicksilver does not count: the one session of that kind with crewmates ran them on Mercury 1.1 on 15 December,
before the first commit.) Summary helpers (agent ids that start with "acompact") are counted apart.
An agent is at work in a clock hour (UTC) when it wrote a model reply in that hour. Its hours of work are the
sum of the gaps between its replies that are 5 minutes or less. Prices are USD a million tokens, from
evidence/prices.txt (each read on the provider's own page on 19 or 20 December 2026).
"""
import collections, datetime, json, sys

GAP = 300
ANTHROPIC = {
    "claude-fable-5-2": (8, 40, 10, 16, 0.20), "claude-mythos-5-2": (8, 40, 10, 16, 0.20),
    "claude-opus-5-5": (4, 20, 5, 8, 0.20), "claude-sonnet-5-5": (2, 10, 2.5, 4, 0.10),
    "claude-fable-5-1": (10, 50, 12.5, 20, 0.25), "claude-mythos-5-1": (10, 50, 12.5, 20, 0.25),
    "claude-opus-5": (5, 25, 6.25, 10, 0.50), "claude-sonnet-5": (2, 10, 2.5, 4, 0.20),
    "claude-sonnet-4-6": (3, 15, 3.75, 6, 0.30), "claude-haiku-4-5": (1, 5, 1.25, 2, 0.10),
}
HAIKU55 = [(100_000, (0.10, 0.50, 0.125, 0.20, 0.01)), (None, (0.50, 2.50, 0.625, 1, 0.05))]
OTHER = {
    "gpt-6.3-astra": [(272_000, (8, 0.40, 40)), (None, (16, 0.80, 60))],
    "gpt-6.2-sol": [(None, (2, 0.10, 10))],
    "gemini-4-neon": [(None, (3, 0.15, 15))],
    "glm-5.4": [(None, (1.4, 0.26, 4.4))],
}
PROJECT = {"quicksilver tree", "quicksilver worktree", "quicksilver scratch"}


def tier(tiers, size):
    for limit, prices in tiers:
        if limit is None or size <= limit:
            return prices
    return tiers[-1][1]


def price(model, i, o, cr, w5, w1, wall):
    rest = max(0, wall - w5 - w1)
    if model == "claude-haiku-5-5":
        p = tier(HAIKU55, i + cr + wall)
    elif model in ANTHROPIC:
        p = ANTHROPIC[model]
    elif model in OTHER:
        q = tier(OTHER[model], i + cr)
        return (i * q[0] + cr * q[1] + o * q[2]) / 1e6
    else:
        return None
    return (i * p[0] + o * p[1] + (w5 + rest) * p[2] + w1 * p[3] + cr * p[4]) / 1e6


def when(ts):
    return datetime.datetime.fromisoformat(ts.replace("Z", "+00:00"))


def main():
    data = json.load(open(sys.argv[1]))
    agents = [a for a in data["agents"] if a["replies"] or a["launches"]]
    sessions = collections.defaultdict(list)
    for a in agents:
        sessions[a["session"]].append(a)
    inside = {}
    for s, members in sessions.items():
        kinds = {m["folder_kind"] for m in members} | {k for m in members for k in m["cwds"]}
        inside[s] = bool(kinds & PROJECT)
    out = []
    out.append("the size of the swarm, from the session files (swarm-count.py, swarm-table.py)")
    out.append("files read: " + ", ".join(f"{h} {n}" for h, n in sorted(data["files"].items())))
    every = [a for a in agents if a["role"] != "helper" and a["replies"]]
    mine = [a for a in every if inside[a["session"]]]
    left = [a for a in every if not inside[a["session"]]]
    helpers_in = [a for a in agents if a["role"] == "helper" and a["replies"] and inside[a["session"]]]
    out.append(f"agents with a model reply from 2026-12-15 on, in every home with no filter: {len(every)}")
    out.append(f"  of these, in this project's sessions: {len(mine)}; in other sessions: {len(left)}")
    lk = collections.Counter((tuple(a['homes']), a['folder_kind']) for a in left)
    out.append("  the other sessions' agents, by home and folder: " + "; ".join(f"{'+'.join(h)} {k} {n}" for (h, k), n in lk.most_common()))
    roles = collections.Counter(("main agent" if a["depth"] == 0 else f"depth {a['depth']}") for a in mine)
    out.append("  this project's agents by depth: " + ", ".join(f"{k} {v}" for k, v in sorted(roles.items())))
    out.append(f"  summary helpers in this project's sessions, counted apart: {len(helpers_in)}")
    launches = [l for a in agents if inside[a["session"]] for l in a["launches"]]
    out.append(f"Crewmate launches in this project's records (calls of the Crewmate tool from 2026-12-15 on): {len(launches)}")
    by_hour = collections.defaultdict(set)
    by_minute = collections.defaultdict(set)
    by_day_work = collections.defaultdict(set)
    by_day_start = collections.Counter()
    by_day_home = collections.defaultdict(collections.Counter)
    replies_by_day = collections.Counter()
    hours = 0.0
    for n, a in enumerate(mine):
        times = sorted(when(r[0]) for r in a["replies"] if not r[1].startswith("<"))
        if not times:
            continue
        by_day_start[times[0].strftime("%Y-%m-%d")] += 1
        for t in times:
            by_hour[t.strftime("%Y-%m-%d %H")].add(n)
            by_minute[t.strftime("%Y-%m-%d %H:%M")].add(n)
            by_day_work[t.strftime("%Y-%m-%d")].add(n)
            replies_by_day[t.strftime("%Y-%m-%d")] += 1
        for d in {t.strftime("%Y-%m-%d") for t in times}:
            by_day_home[d]["+".join(a["homes"])] += 1
        hours += sum(g for g in ((b - c).total_seconds() for c, b in zip(times, times[1:])) if g <= GAP) / 3600
    top = sorted(by_hour.items(), key=lambda kv: -len(kv[1]))[:5]
    minute = max(by_minute.items(), key=lambda kv: len(kv[1]))
    out.append(f"most agents at work in one clock hour: {len(top[0][1])} ({top[0][0]}:00 UTC)")
    out.append("the five busiest hours: " + "; ".join(f"{h}:00 {len(s)}" for h, s in top))
    out.append(f"most agents with a model reply in one minute: {len(minute[1])} ({minute[0]} UTC)")
    out.append(f"hours of work of all agents (gaps between replies of 5 minutes or less): {hours:,.0f}")
    out.append("")
    out.append("day (UTC) | agents started | agents at work | model replies of the agents | agents at work by home")
    for d in sorted(by_day_work):
        out.append(f"{d} | {by_day_start[d]} | {len(by_day_work[d])} | {replies_by_day[d]:,} | " + ", ".join(f"{h} {c}" for h, c in by_day_home[d].most_common()))
    out.append("")
    models = collections.defaultdict(collections.Counter)
    usd = collections.Counter()
    key_usd = 0.0
    key_n = 0
    counted = collections.Counter()
    for a in mine + helpers_in:
        for ts, model, i, o, cr, w5, w1, wall, sent in a["replies"]:
            if model.startswith("<"):
                counted["synthetic"] += 1
                continue
            counted[a["role"]] += 1
            m = models[model]
            m["replies"] += 1; m["input"] += i; m["output"] += o; m["cache read"] += cr; m["cache write"] += wall
            v = price(model, i, o, cr, w5, w1, wall)
            if v is not None:
                usd[model] += v
                if sent.startswith("key"):
                    key_usd += v; key_n += 1
    out.append(f"model replies: agents {counted['lead'] + counted['crewmate']:,}; summary helpers {counted['helper']:,}; all {counted['lead'] + counted['crewmate'] + counted['helper']:,}; harness-made replies with no tokens: {counted['synthetic']:,}")
    out.append("model | replies | input | output | cache read | cache write | USD at the providers' API prices")
    tot = collections.Counter()
    for model, m in sorted(models.items(), key=lambda kv: -kv[1]["replies"]):
        tot.update(m)
        cell = f"{usd[model]:,.0f}" if model in usd else "no price on file"
        out.append(f"{model} | {m['replies']:,} | {m['input']:,} | {m['output']:,} | {m['cache read']:,} | {m['cache write']:,} | {cell}")
    out.append(f"all | {tot['replies']:,} | {tot['input']:,} | {tot['output']:,} | {tot['cache read']:,} | {tot['cache write']:,} | {sum(usd.values()):,.0f}")
    out.append("model shares of the replies: " + ", ".join(f"{k} {100 * v['replies'] / tot['replies']:.1f}%" for k, v in sorted(models.items(), key=lambda kv: -kv[1]['replies'])))
    out.append(f"replies sent on an API key: {key_n:,}, at the same prices USD {key_usd:,.0f}")
    print("\n".join(out))


if __name__ == "__main__":
    main()
