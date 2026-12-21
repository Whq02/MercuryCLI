#!/usr/bin/env python3
"""mythos-rule.py OUT.json: the agent count of 2026-12-18 16:48 UTC, by its own rule, then and now.

The rule (the Eval cell of session d1e0284f in ~/.mercury-mythos, 2026-12-18 16:48:51 UTC): read every .jsonl
file in the folder -Users-user-Developer-quicksilver-ecc55016 of each Mercury home; keep each line with
"kind":"output"; drop a record whose recordId is already seen; an agent is a distinct (sessionId, threadId).
That cell read the homes on this machine. Two of its folders moved to an outside drive on 2026-12-20, so this
script reads the moved copy too. In a history part with an index it reads a record of more than 1 MB only when
its first bytes show an output record. It keeps, for each agent, the time of each output record and its model.
"""
import collections, json, os, re, sys
from concurrent.futures import ProcessPoolExecutor, as_completed

FOLDER = "-Users-user-Developer-quicksilver-ecc55016"
ROOTS = [os.path.join("/Users/user", h, "projects", FOLDER) for h in (".mercury", ".mercury-mythos", ".mercury2", ".mercury3", ".mercury4", ".mercury5")]
ROOTS.append(os.path.join("/Volumes/drive/copy-2026-12-20/dot-mercury3-projects", FOLDER))
BIG = 1_000_000
REC = re.compile(rb'"recordId":"([^"]+)"')
SID = re.compile(rb'"sessionId":"([^"]+)"')
TID = re.compile(rb'"threadId":"([^"]+)"')
MOD = re.compile(rb'"model":"([^"]+)"')
AT = re.compile(rb'"occurredAt":"([^"]+)"')


def lines(path):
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
            if not isinstance(e[3], int):
                continue
            f.seek(e[2])
            if e[3] <= BIG:
                yield f.read(e[3])
            else:
                peek = f.read(1024)
                if b'"payload":{"kind":"output"' in peek:
                    f.seek(e[2])
                    yield f.read(e[3])


def read(path):
    out = []
    try:
        for line in lines(path):
            if b'"kind":"output"' not in line:
                continue
            m = REC.search(line)
            if not m:
                continue
            sid = SID.search(line); tid = TID.search(line); mod = MOD.search(line); at = AT.search(line)
            out.append((m.group(1).decode(), sid.group(1).decode() if sid else "", tid.group(1).decode() if tid else "",
                        mod.group(1).decode() if mod else "?", at.group(1).decode() if at else ""))
    except OSError as e:
        return path, out, str(e)[:80]
    return path, out, ""


def main():
    files = []
    for root in ROOTS:
        if not os.path.isdir(root):
            continue
        for d, ds, fs in os.walk(root):
            for fn in fs:
                if fn.endswith(".jsonl"):
                    files.append(os.path.join(d, fn))
    files.sort(key=lambda p: -os.path.getsize(p))
    seen = set()
    agents = collections.defaultdict(lambda: {"times": [], "models": collections.Counter(), "roots": set()})
    errors = []
    with ProcessPoolExecutor(max_workers=1) as slow, ProcessPoolExecutor(max_workers=8) as fast:
        futs = [(slow if p.startswith("/Volumes/") else fast).submit(read, p) for p in files]
        for fut in as_completed(futs):
            path, recs, err = fut.result()
            if err:
                errors.append(err)
            root = next(r for r in ROOTS if path.startswith(r))
            for rid, sid, tid, model, at in recs:
                if rid in seen:
                    continue
                seen.add(rid)
                a = agents[(sid, tid)]
                a["times"].append(at)
                a["models"][model] += 1
                a["roots"].add(root.split("/")[3] if root.startswith("/Users/") else "seagate-mercury3")
    rows = [{"session": s, "thread": t, "times": sorted(a["times"]), "models": dict(a["models"]), "roots": sorted(a["roots"])} for (s, t), a in agents.items()]
    json.dump({"files": len(files), "records": len(seen), "errors": errors, "agents": rows}, open(sys.argv[1], "w"))
    print("files", len(files), "output records", len(seen), "agents", len(rows), "errors", len(errors))


if __name__ == "__main__":
    main()
