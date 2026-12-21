#!/usr/bin/env python3
"""analyze.py RUN...: what one task costs on the wire, from the requests the stand-in saved.

Tokens are counted with the o200k_base table (tiktoken) over each part's JSON: the same ruler for every harness,
not the provider's own count. The cache is worked out by Anthropic's rule for the Messages wire: a request reads
the longest prefix (tools, then system, then messages) that an earlier request of the task wrote at a
cache_control mark, looked for at each of its own marks and up to 20 blocks before it; what lies between that
and its last mark is written; the rest is plain input. Cost units: input 1, cache write 1.25, cache read 0.1,
output 5 (the price ratios of the Claude models).
"""
import glob, hashlib, json, os, sys

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.join(HERE, "pylib"))
import tiktoken

ENC = tiktoken.get_encoding("o200k_base")


def count(text):
    return len(ENC.encode(text, disallowed_special=()))


def bare(block):
    return {k: v for k, v in block.items() if k != "cache_control"} if isinstance(block, dict) else block


def blocks_of(body):
    """[(part, text, marked)] in the order the cache reads them"""
    out = []
    for tool in body.get("tools") or []:
        out.append(("tools", json.dumps(bare(tool), ensure_ascii=False), isinstance(tool, dict) and "cache_control" in tool))
    system = body.get("system")
    if isinstance(system, str):
        out.append(("system", system, False))
    else:
        for block in system or []:
            out.append(("system", block.get("text", "") if isinstance(block, dict) else str(block), isinstance(block, dict) and "cache_control" in block))
    for message in body.get("messages") or []:
        content = message.get("content")
        if isinstance(content, str):
            out.append(("messages", message.get("role", "") + ":" + content, False))
            continue
        for block in content or []:
            out.append(("messages", message.get("role", "") + ":" + json.dumps(bare(block), ensure_ascii=False), isinstance(block, dict) and "cache_control" in block))
    if body.get("cache_control") and out:
        part, text, _ = out[-1]
        out[-1] = (part, text, True)
    return out


def task(run):
    info = json.load(open(os.path.join(run, "run.json")))
    reqs = [json.load(open(f)) for f in sorted(glob.glob(os.path.join(run, "cap", "req-*.json")))]
    posts = [r for r in reqs if r.get("method") == "POST" and r.get("kind") in ("main", "aux")]
    store = {}
    rows = []
    for r in posts:
        body = r["body"]
        blocks = blocks_of(body)
        sizes = [count(text) for _, text, _ in blocks]
        prefix, running, digest = [], 0, hashlib.sha256((body.get("model") or "").encode())
        for (part, text, marked), size in zip(blocks, sizes):
            running += size
            digest.update(b"\x00" + part.encode() + b"\x00" + text.encode())
            prefix.append((running, digest.hexdigest(), marked))
        marks = [i for i, p in enumerate(prefix) if p[2]]
        read = 0
        for i in marks:
            for back in range(i, max(-1, i - 20), -1):
                if prefix[back][1] in store and prefix[back][0] > read:
                    read = prefix[back][0]
                    break
        written_to = prefix[marks[-1]][0] if marks else 0
        write = max(0, written_to - read)
        total = running
        plain = total - max(read, written_to)
        for i in marks:
            store[prefix[i][1]] = True
        by = {"tools": 0, "system": 0, "messages": 0}
        for (part, _, _), size in zip(blocks, sizes):
            by[part] += size
        out = count(json.dumps(r.get("answer") or [], ensure_ascii=False))
        rows.append({"kind": r["kind"], "step": r.get("step"), "bytes": r["bytes"], "model": body.get("model"), "total": total, **by, "marks": len(marks), "read": read, "write": write, "plain": plain, "out": out})
    return info, rows


def units(rows):
    return sum(r["plain"] + 1.25 * r["write"] + 0.1 * r["read"] + 5 * r["out"] for r in rows)


def show(run):
    info, rows = task(run)
    name = os.path.basename(run.rstrip("/"))
    print("== %s (%s, %s): %d requests, wall %.2fs" % (name, info["harness"], info["script"], len(rows), info["wall"]))
    print("   %-4s %-4s %7s %7s %7s %7s %7s | %5s %7s %7s %7s | %5s" % ("kind", "step", "bytes", "input", "system", "tools", "msgs", "marks", "read", "write", "plain", "out"))
    for r in rows:
        print("   %-4s %-4s %7d %7d %7d %7d %7d | %5d %7d %7d %7d | %5d" % (r["kind"], "-" if r["step"] is None else r["step"], r["bytes"], r["total"], r["system"], r["tools"], r["messages"], r["marks"], r["read"], r["write"], r["plain"], r["out"]))
    t = {k: sum(r[k] for r in rows) for k in ("total", "read", "write", "plain", "out")}
    print("   sum: input %d = read %d + write %d + plain %d; output %d; cost units %.0f (no cache: %.0f)" % (t["total"], t["read"], t["write"], t["plain"], t["out"], units(rows), t["total"] + 5 * t["out"]))
    return info, rows


if __name__ == "__main__":
    for run in sys.argv[1:]:
        show(run if os.path.isdir(run) else os.path.join(HERE, "runs", run))
