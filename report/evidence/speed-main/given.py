#!/usr/bin/env python3
"""given.py RUN_A RUN_B: the first request of two runs part by part: system blocks, each tool, each block of the first user message."""
import difflib, glob, json, os, re, sys
HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.join(HERE, "pylib"))
import tiktoken
E = tiktoken.get_encoding("o200k_base")
n = lambda s: len(E.encode(s, disallowed_special=()))


def first(run):
    reqs = [json.load(open(f)) for f in sorted(glob.glob(os.path.join(HERE, "runs", run, "cap", "req-*.json")))]
    return [r for r in reqs if r.get("kind") == "main"][0]["body"]


def system(body):
    s = body.get("system")
    return [s] if isinstance(s, str) else [b.get("text", "") for b in s or []]


def user(body):
    c = body["messages"][0]["content"]
    return [c] if isinstance(c, str) else [b.get("text", json.dumps(b)) for b in c]


def scrub(text):
    text = re.sub(r"/Volumes/BIWIN/quicksilver-scratch/tmp/R2/score/(runs|homes)/[A-Za-z0-9_-]+", "<RUN>", text)
    text = re.sub(r"/private/tmp/[^\s'\"]+|/var/folders/[^\s'\"]+", "<TMP>", text)
    return text


def diff(a, b, limit=40):
    out = []
    for line in difflib.unified_diff(scrub(a).split("\n"), scrub(b).split("\n"), "A", "B", lineterm="", n=0):
        if line.startswith(("---", "+++", "@@")):
            continue
        out.append("    " + line[:260])
        if len(out) >= limit:
            out.append("    ...")
            break
    return out


a, b = first(sys.argv[1]), first(sys.argv[2])
print("# what the model is given, first request: A = %s, B = %s" % (sys.argv[1], sys.argv[2]))
sa, sb = system(a), system(b)
print("\n## system prompt: A %d blocks %d tokens, B %d blocks %d tokens" % (len(sa), sum(map(n, sa)), len(sb), sum(map(n, sb))))
for i in range(max(len(sa), len(sb))):
    x, y = (sa[i] if i < len(sa) else ""), (sb[i] if i < len(sb) else "")
    same = scrub(x) == scrub(y)
    print("- block %d: A %d, B %d tokens, %s" % (i + 1, n(x), n(y), "equal" if same else "DIFFERS"))
    if not same:
        print("\n".join(diff(x, y)))
ta = {t["name"]: t for t in a.get("tools") or []}
tb = {t["name"]: t for t in b.get("tools") or []}
print("\n## tools loaded: A %d (%d tokens), B %d (%d tokens)" % (len(ta), sum(n(json.dumps(t)) for t in ta.values()), len(tb), sum(n(json.dumps(t)) for t in tb.values())))
print("- order A: %s" % ", ".join(ta))
print("- order B: %s" % ", ".join(tb))
print("| tool | A tokens | B tokens | A description | B description | A schema | B schema |")
print("|---|---|---|---|---|---|---|")
for name in list(ta) + [k for k in tb if k not in ta]:
    x, y = ta.get(name), tb.get(name)
    d = lambda t: n(t.get("description", "")) if t else 0
    s = lambda t: n(json.dumps(t.get("input_schema", {}))) if t else 0
    w = lambda t: n(json.dumps(t)) if t else 0
    print("| %s | %s | %s | %s | %s | %s | %s |" % (name, w(x) or "absent", w(y) or "absent", d(x), d(y), s(x), s(y)))
ua, ub = user(a), user(b)
print("\n## first user message: A %d blocks %d tokens, B %d blocks %d tokens" % (len(ua), sum(map(n, ua)), len(ub), sum(map(n, ub))))
head = lambda t: scrub(t)[:70].replace("\n", " ")
for i in range(max(len(ua), len(ub))):
    x, y = (ua[i] if i < len(ua) else ""), (ub[i] if i < len(ub) else "")
    same = scrub(x) == scrub(y)
    print("- block %d: A %d, B %d tokens, %s | A: %s | B: %s" % (i + 1, n(x), n(y), "equal" if same else "DIFFERS", head(x), head(y)))
    if not same and "--full" in sys.argv:
        print("\n".join(diff(x, y, 60)))
for k in sorted(set(a) | set(b)):
    if k in ("system", "tools", "messages"):
        continue
    if a.get(k) != b.get(k):
        print("- request field %s: A %s | B %s" % (k, json.dumps(a.get(k))[:160], json.dumps(b.get(k))[:160]))
