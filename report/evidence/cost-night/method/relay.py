#!/usr/bin/env python3
"""relay.py PORT OUTDIR: a recording relay in front of api.anthropic.com for one run.

The harness holds a dummy key; the relay puts the real one (RELAY_KEY_FILE) on what it forwards and keeps it
out of everything it writes. Each request is saved as OUTDIR/req-NNN.json: path, headers without the key, the
body as the harness sent it, the answer (text, tool calls, the size of thinking), the provider's own usage and
its cost. RELAY_LEDGER holds the spend of every run under a file lock; once it reaches RELAY_CEILING dollars
the relay answers 400 and forwards nothing. RELAY_HEADFIRST=user|system forwards the request as headfirst.py
lays it out, RELAY_TEXTS=paths|steer forwards it with one tool text changed (the body the harness sent stays in
"body", the body forwarded is "sent").
"""
import fcntl, http.client, json, os, sys, threading, time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

PORT, OUT = int(sys.argv[1]), sys.argv[2]
UPSTREAM = "api.anthropic.com"
KEY = open(os.environ["RELAY_KEY_FILE"]).read().strip()
LEDGER = os.environ["RELAY_LEDGER"]
CEILING = float(os.environ.get("RELAY_CEILING", "46"))
FOLD = os.environ.get("RELAY_FOLD") == "1"
HEADFIRST = os.environ.get("RELAY_HEADFIRST", "")
TEXTS = [t for t in os.environ.get("RELAY_TEXTS", "").split(",") if t]
os.makedirs(OUT, exist_ok=True)
LOCK = threading.Lock()
COUNT = [0]
SECRET = ("x-api-key", "authorization", "proxy-authorization", "cookie")
HOP = ("host", "content-length", "accept-encoding", "connection", "keep-alive", "transfer-encoding") + SECRET
# dollars a million tokens: plain input, output, 5-minute write, 1-hour write, cache read
PRICES = {
    "claude-opus-5-5": (4, 20, 5, 8, 0.20),
    "claude-sonnet-5-5": (2, 10, 2.5, 4, 0.10),
    "claude-haiku-5-5": (1, 5, 1.25, 2, 0.05),
}
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
if FOLD:
    import fold
if HEADFIRST:
    import headfirst


def retext(body):
    """one arm's change to a tool's text: paths (the file tools take a relative path), steer (Bash names the file
    tools), edit (Edit says an exact-text edit needs no Read first, which is what the tool does)"""
    out = dict(body)
    tools = []
    for tool in body.get("tools") or []:
        tool = json.loads(json.dumps(tool))
        if "paths" in TEXTS and tool.get("name") in ("Read", "Edit", "Write"):
            field = tool["input_schema"]["properties"].get("file_path")
            if field and field.get("description") == "The absolute file path.":
                field["description"] = "The file path, absolute or relative to the working directory."
        if "edit" in TEXTS and tool.get("name") == "Edit":
            before = "Read the affected lines first, except for append."
            if before not in tool["description"]:
                raise SystemExit("relay: the Edit description has no sentence to change")
            tool["description"] = tool["description"].replace(before, "Exact text needs no Read first: the result shows the changed lines. Line hunks need the lines from a Read.")
        if "order" in TEXTS and tool.get("name") == "Bash":
            tool["description"] += " Tool calls in one message run in the order you write them, so an Edit and the command that checks it can go in one message."
        if "steer" in TEXTS and tool.get("name") == "Bash":
            tool["description"] += " Prefer Read, Grep and Glob to shell commands that read, search or list files."
        tools.append(tool)
    out["tools"] = tools
    if "sysrule" in TEXTS and isinstance(body.get("system"), list):
        system = json.loads(json.dumps(body["system"]))
        marked = [b for b in system if "cache_control" in b]
        if marked and marked[-1]["text"].startswith("You are Mercury"):
            marked[-1]["text"] += "\n\nPrefer the file tools to the shell: Edit to change a file, Read and Grep to read and search. Use the shell to run programs."
            out["system"] = system
    return out


def price(model, usage):
    rate = PRICES["claude-opus-5-5"]
    for name, value in PRICES.items():
        if (model or "").startswith(name):
            rate = value
    written = usage.get("cache_creation_input_tokens") or 0
    split = usage.get("cache_creation") or {}
    hour = split.get("ephemeral_1h_input_tokens") or 0
    five = written - hour
    return (
        (usage.get("input_tokens") or 0) * rate[0]
        + (usage.get("output_tokens") or 0) * rate[1]
        + five * rate[2]
        + hour * rate[3]
        + (usage.get("cache_read_input_tokens") or 0) * rate[4]
    ) / 1e6


def ledger(add=0.0):
    with open(LEDGER, "a+") as f:
        fcntl.flock(f, fcntl.LOCK_EX)
        f.seek(0)
        text = f.read().strip()
        total = float(text) if text else 0.0
        if add:
            total += add
            f.seek(0)
            f.truncate()
            f.write("%.6f" % total)
        return total


def parse(raw, kind):
    """(usage, answer blocks, stop reason, error) from an SSE stream or a JSON body"""
    usage, blocks, stop, error = {}, [], None, None
    text = raw.decode("utf-8", "replace")
    if kind == "json":
        try:
            obj = json.loads(text)
        except ValueError:
            return usage, blocks, stop, text[:2000]
        if obj.get("type") == "error":
            return usage, blocks, stop, obj.get("error")
        usage = obj.get("usage") or {}
        for b in obj.get("content") or []:
            if b.get("type") == "text":
                blocks.append({"type": "text", "text": b.get("text", "")})
            elif b.get("type") == "tool_use":
                blocks.append({"type": "tool_use", "name": b.get("name"), "input": b.get("input")})
            else:
                blocks.append({"type": b.get("type"), "chars": len(json.dumps(b))})
        return usage, blocks, obj.get("stop_reason"), None
    open_blocks = {}
    for event in text.split("\n\n"):
        data = "".join(line[5:].lstrip() for line in event.split("\n") if line.startswith("data:"))
        if not data:
            continue
        try:
            obj = json.loads(data)
        except ValueError:
            continue
        kind_ = obj.get("type")
        if kind_ == "message_start":
            usage.update((obj.get("message") or {}).get("usage") or {})
        elif kind_ == "message_delta":
            for k, v in (obj.get("usage") or {}).items():
                if v is not None:
                    usage[k] = v
            stop = (obj.get("delta") or {}).get("stop_reason") or stop
        elif kind_ == "content_block_start":
            b = obj.get("content_block") or {}
            open_blocks[obj.get("index")] = {"type": b.get("type"), "name": b.get("name"), "text": b.get("text", ""), "json": "", "chars": 0}
        elif kind_ == "content_block_delta":
            b = open_blocks.get(obj.get("index"))
            d = obj.get("delta") or {}
            if b is None:
                continue
            if d.get("type") == "text_delta":
                b["text"] += d.get("text", "")
            elif d.get("type") == "input_json_delta":
                b["json"] += d.get("partial_json", "")
            else:
                b["chars"] += len(d.get("thinking", "") or d.get("signature", "") or "")
        elif kind_ == "content_block_stop":
            b = open_blocks.pop(obj.get("index"), None)
            if b is None:
                continue
            if b["type"] == "text":
                blocks.append({"type": "text", "text": b["text"]})
            elif b["type"] == "tool_use":
                try:
                    value = json.loads(b["json"] or "{}")
                except ValueError:
                    value = {"undecoded": b["json"]}
                blocks.append({"type": "tool_use", "name": b["name"], "input": value})
            else:
                blocks.append({"type": b["type"], "chars": b["chars"]})
        elif kind_ == "error":
            error = obj.get("error")
    return usage, blocks, stop, error


class Handler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def log_message(self, *a):
        pass

    def refuse(self, code, message):
        raw = json.dumps({"type": "error", "error": {"type": "invalid_request_error", "message": message}}).encode()
        self.send_response(code)
        self.send_header("content-type", "application/json")
        self.send_header("content-length", str(len(raw)))
        self.end_headers()
        self.wfile.write(raw)

    def relay(self, method):
        came = time.time()
        raw = self.rfile.read(int(self.headers.get("content-length") or 0)) if method == "POST" else b""
        with LOCK:
            COUNT[0] += 1
            n = COUNT[0]
        record = {"n": n, "method": method, "path": self.path, "headers": {k: v for k, v in self.headers.items() if k.lower() not in SECRET}, "bytes": len(raw), "t": came}
        body = None
        if raw:
            try:
                body = json.loads(raw)
            except ValueError:
                body = None
        path = self.path.split("?")[0]
        messages = method == "POST" and path.endswith("/messages") and isinstance(body, dict)
        if messages:
            record["kind"] = "main" if body.get("tools") else "aux"
            record["body"] = body
        elif method == "POST":
            record["kind"] = "count" if path.endswith("/count_tokens") else "other"
        else:
            record["kind"] = "get"
        out = os.path.join(OUT, "req-%03d.json" % n)
        if messages and ledger() >= CEILING:
            record["status"], record["refused"] = 400, "ceiling"
            json.dump(record, open(out, "w"))
            return self.refuse(400, "relay: the spend ceiling of this experiment is reached; nothing was sent.")
        send = raw
        if messages and FOLD:
            folded, changed = fold.rewrite(body)
            if changed:
                send = json.dumps(folded, ensure_ascii=False).encode()
                record["folded"] = changed
        if messages and TEXTS and body.get("tools"):
            body2 = retext(body)
            send = json.dumps(body2, ensure_ascii=False).encode()
            record["sent"] = body2
        if messages and HEADFIRST and body.get("tools"):
            moved, changed = headfirst.rewrite(body, HEADFIRST)
            if changed:
                send = json.dumps(moved, ensure_ascii=False).encode()
                record["sent"] = moved
        headers = {k: v for k, v in self.headers.items() if k.lower() not in HOP}
        headers.update({"x-api-key": KEY, "accept-encoding": "identity", "host": UPSTREAM})
        if method == "POST":
            headers["content-length"] = str(len(send))
        conn = http.client.HTTPSConnection(UPSTREAM, timeout=900)
        got = bytearray()
        try:
            conn.request(method, self.path, body=send if method == "POST" else None, headers=headers)
            resp = conn.getresponse()
        except OSError as e:
            record["status"], record["error"] = 502, str(e)
            json.dump(record, open(out, "w"))
            return self.refuse(502, "relay: the provider could not be reached.")
        record["status"] = resp.status
        record["first_byte"] = time.time()
        kept = {k.lower(): v for k, v in resp.getheaders()}
        record["response_headers"] = {k: v for k, v in kept.items() if k.startswith(("anthropic-", "request-id", "retry-after", "content-type"))}
        self.send_response(resp.status)
        for k, v in resp.getheaders():
            if k.lower() not in ("transfer-encoding", "connection", "content-length", "content-encoding", "keep-alive"):
                self.send_header(k, v)
        self.send_header("transfer-encoding", "chunked")
        self.end_headers()
        gone = False
        while True:
            chunk = resp.read1(65536)
            if not chunk:
                break
            got += chunk
            if gone:
                continue
            try:
                self.wfile.write(b"%x\r\n" % len(chunk) + chunk + b"\r\n")
                self.wfile.flush()
            except OSError:
                gone = True
                record["client_gone"] = True
        if not gone:
            try:
                self.wfile.write(b"0\r\n\r\n")
                self.wfile.flush()
            except OSError:
                record["client_gone"] = True
        conn.close()
        record["done"] = time.time()
        if messages:
            usage, blocks, stop, error = parse(bytes(got), "sse" if "event-stream" in kept.get("content-type", "") else "json")
            record.update({"usage": usage, "answer": blocks, "stop": stop})
            if error:
                record["error"] = error
            record["cost"] = price(body.get("model"), usage)
            record["spent"] = ledger(record["cost"])
        elif resp.status >= 400:
            record["error"] = bytes(got).decode("utf-8", "replace")[:2000]
        json.dump(record, open(out, "w"))

    def do_GET(self):
        self.relay("GET")

    def do_POST(self):
        self.relay("POST")


if __name__ == "__main__":
    server = ThreadingHTTPServer(("127.0.0.1", PORT), Handler)
    server.daemon_threads = True
    print("relay listening", PORT, OUT, flush=True)
    server.serve_forever()
