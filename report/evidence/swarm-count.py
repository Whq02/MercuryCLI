#!/usr/bin/env python3
"""swarm-count.py OUT.json: count every agent in the session files of each Mercury home, with no project filter.

For each agent (a main session, a crewmate at any depth, or a summary helper) it keeps: the home, the kind of
folder its session started in, its parent agent, the folders it ran in (as classes), how often its records name
Quicksilver, its Crewmate launches, and the time, model and tokens of each model reply from 2026-12-15 on.
It writes counts only: no text and no path leaves a record; session and agent ids leave only as short hashes.
In a history part with an index it reads only the records of BIG bytes or less, since a model reply is far smaller.
"""
import collections, hashlib, json, os, re, sys
from concurrent.futures import ProcessPoolExecutor, as_completed

HOMES = {
    "mercury": "/Users/user/.mercury/projects",
    "mercury-mythos": "/Users/user/.mercury-mythos/projects",
    "mercury2": "/Users/user/.mercury2/projects",
    "mercury3": "/Users/user/.mercury3/projects",
    "mercury4": "/Users/user/.mercury4/projects",
    "mercury5": "/Users/user/.mercury5/projects",
    "quicksilver": "/Users/user/.quicksilver/projects",
    "seagate-mercury": "/Volumes/drive/copy-2026-12-20/dot-mercury-projects",
    "seagate-mercury3": "/Volumes/drive/copy-2026-12-20/dot-mercury3-projects",
}
SINCE = "2026-12-15T00:00:00"
BIG = 1_000_000


def short(text):
    return hashlib.sha256(text.encode()).hexdigest()[:12]


def folder_kind(name):
    if re.match(r"^-Users-user-Developer-quicksilver($|-[0-9a-f]{8}$)", name):
        return "quicksilver tree"
    if name.startswith("-Users-user-Developer-quicksilver--"):
        return "quicksilver worktree"
    if re.match(r"^-Users-user(-[0-9a-f]{8})?$", name):
        return "home folder"
    if "quicksilver" in name.lower():
        return "quicksilver scratch"
    if name.startswith("-Users-user-Developer-mercury"):
        return "mercury tree"
    return "other"


def cwd_kind(cwd):
    if cwd.startswith("/Users/user/Developer/quicksilver"):
        return "quicksilver tree"
    if "quicksilver" in cwd.lower():
        return "quicksilver scratch"
    if cwd.startswith("/Users/user/Developer/mercury"):
        return "mercury tree"
    if cwd.rstrip("/") == "/Users/user":
        return "home folder"
    return "other"


def chain_of(rel):
    """(session, [agent ids from the session down]) for a path under a project folder, or None."""
    parts = rel.split(os.sep)
    if len(parts) == 1:
        return (parts[0][:-6], []) if parts[0].endswith(".jsonl") else None
    session = parts[0]
    agents = []
    for i, p in enumerate(parts[1:], 1):
        m = re.match(r"agent-([^./]+)", p)
        if m and (parts[i - 1] == "subagents"):
            agents.append(m.group(1))
    if parts[1] == "history" and len(parts) == 3:
        return session, []
    if "subagents" in parts and agents:
        return session, agents
    return None


def records(path):
    index = path + ".index"
    with open(path, "rb") as f:
        if not os.path.exists(index):
            yield from f
            return
        with open(index) as ix:
            head = json.loads(ix.readline())
            entries = [json.loads(l) for l in ix if l.strip()]
        first = head[1] if len(head) > 1 and isinstance(head[1], int) else 0
        done = 0
        while done < first:
            line = f.readline()
            if not line:
                break
            done += len(line)
            yield line
        for e in entries:
            if isinstance(e[3], int) and e[3] <= BIG:
                f.seek(e[2])
                yield f.read(e[3])


def num(u, k):
    v = u.get(k)
    return int(v) if isinstance(v, (int, float)) else 0


def read_file(job):
    path = job[0]
    out = {"msgs": {}, "named": 0, "cwds": collections.Counter(), "launches": [], "bytes": 0}
    try:
        out["bytes"] = os.path.getsize(path)
        for line in records(path):
            if b"quicksilver" in line:
                out["named"] += 1
            if b'"kind":"output"' not in line:
                continue
            try:
                r = json.loads(line)
            except Exception:
                continue
            p = r.get("payload") or {}
            if p.get("kind") != "output":
                continue
            a = r.get("annotations") or {}
            ts = a.get("timestamp") or r.get("occurredAt") or ""
            cwd = a.get("cwd") or ""
            if cwd:
                out["cwds"][cwd_kind(cwd)] += 1
            if not ts or ts < SINCE:
                continue
            u = p.get("usage") or {}
            cc = u.get("cacheCreation") or {}
            model = p.get("model") or (r.get("actor") or {}).get("model") or "?"
            mid = p.get("providerMessageId") or a.get("requestId") or (ts + model)
            for c in p.get("content") or []:
                if c.get("kind") == "tool-use" and c.get("name") == "Crewmate":
                    out["launches"].append((c.get("callId") or mid + str(len(out["launches"])), ts, (c.get("input") or {}).get("model") or ""))
            rec = (ts, model, num(u, "inputTokens"), num(u, "outputTokens"), num(u, "cacheReadInputTokens"),
                   num(cc, "ephemeral5mInputTokens"), num(cc, "ephemeral1hInputTokens"), num(u, "cacheCreationInputTokens"), a.get("sentOn") or "")
            old = out["msgs"].get(mid)
            out["msgs"][mid] = rec if old is None else (min(old[0], rec[0]), old[1]) + tuple(max(x, y) for x, y in zip(old[2:8], rec[2:8])) + old[8:]
    except OSError as e:
        out["error"] = str(e)[:80]
    return job, out


def main():
    jobs = []
    for home, root in HOMES.items():
        if not os.path.isdir(root):
            continue
        for folder in sorted(os.listdir(root)):
            base = os.path.join(root, folder)
            if not os.path.isdir(base):
                continue
            kind = folder_kind(folder)
            for d, ds, fs in os.walk(base):
                for fn in fs:
                    if not fn.endswith(".jsonl") or fn.endswith(".receipts.jsonl"):
                        continue
                    p = os.path.join(d, fn)
                    who = chain_of(os.path.relpath(p, base))
                    if who is None:
                        continue
                    jobs.append((p, home, kind, folder, who[0], tuple(who[1])))
    jobs.sort(key=lambda j: -os.path.getsize(j[0]))
    agents = {}
    msgs = {}
    files = collections.Counter()
    nbytes = collections.Counter()
    with ProcessPoolExecutor(max_workers=2) as slow, ProcessPoolExecutor(max_workers=8) as fast:
        futs = [(slow if j[0].startswith("/Volumes/") else fast).submit(read_file, j) for j in jobs]
        for fut in as_completed(futs):
            (path, home, kind, folder, session, chain), out = fut.result()
            files[home] += 1
            nbytes[home] += out["bytes"]
            key = (session, chain)
            a = agents.setdefault(key, {"homes": set(), "kind": kind, "folder": short(folder), "named": 0, "cwds": collections.Counter(), "launches": {}, "msgs": set()})
            a["homes"].add(home)
            a["named"] += out["named"]
            a["cwds"].update(out["cwds"])
            for cid, ts, model in out["launches"]:
                a["launches"][cid] = (ts, model)
            for mid, rec in out["msgs"].items():
                old = msgs.get(mid)
                msgs[mid] = rec if old is None else (min(old[0], rec[0]), old[1]) + tuple(max(x, y) for x, y in zip(old[2:8], rec[2:8])) + old[8:]
                a["msgs"].add(mid)
    owner = {}
    rows = []
    for (session, chain), a in sorted(agents.items(), key=lambda kv: (len(kv[0][1]), kv[0])):
        mine = sorted({m for m in a["msgs"] if owner.setdefault(m, (session, chain)) == (session, chain)})
        role = "lead" if not chain else ("helper" if chain[-1].startswith("acompact") else "crewmate")
        rows.append({
            "session": short(session), "agent": short(session + "/" + "/".join(chain)), "parent": short(session + "/" + "/".join(chain[:-1])) if chain else "",
            "depth": len(chain), "role": role, "homes": sorted(a["homes"]), "folder_kind": a["kind"], "folder": a["folder"],
            "named": a["named"], "cwds": dict(a["cwds"]), "launches": sorted(a["launches"].values()),
            "replies": [list(msgs[m]) for m in mine],
        })
    json.dump({"since": SINCE, "files": files, "bytes": nbytes, "agents": rows}, open(sys.argv[1], "w"))
    print("files", sum(files.values()), "agents", len(rows), "replies", sum(len(r["replies"]) for r in rows))


if __name__ == "__main__":
    main()
