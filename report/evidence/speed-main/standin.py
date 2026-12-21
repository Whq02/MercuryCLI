#!/usr/bin/env python3
"""standin.py PORT OUTDIR PROJECT [SCRIPT]: a stand-in Anthropic Messages server that plays one scripted coding task.

Every request is saved whole (req-NNN.json: path, headers, body, the time it came and the time its answer ended).
The main conversation is answered by step: the step is the count of tool results it carries. A request with no
tools (a title, a summary) is answered with a short text and marked aux. The script names what the model does;
the tool that does it is the harness's own, found by name in the request's tool list, and its arguments are
written in that tool's own field names.
SCRIPT: fix (default) a seven-request bug fix; ten: ten shell calls then an answer; hello: one answer.
STANDIN_CUT_FIRST=1 cuts the connection of the first main request after its message_start.
STANDIN_REFUSE_DEFER=1 answers 400 to a request whose tools carry defer_loading, as a gateway without tool search does.
"""
import json, os, re, sys, threading, time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

PORT, OUT, PROJECT = int(sys.argv[1]), sys.argv[2], os.path.realpath(sys.argv[3])
SCRIPT = sys.argv[4] if len(sys.argv) > 4 else "fix"
os.makedirs(OUT, exist_ok=True)
LOCK = threading.Lock()
COUNT = [0]
CUT = []

SHELL = ["Bash", "bash", "shell", "run_shell_command", "execute_command"]
READ = ["Read", "read", "read_file"]
EDIT = ["Edit", "edit", "str_replace_based_edit_tool"]
GREP = ["Grep", "grep", "search"]

FIX = [
    ("say", "I'll run the tests first to see the failure."),
    ("shell", "python3 -m unittest -q 2>&1 | tail -12"),
    ("read", "calc.py"),
    ("read", "test_calc.py"),
    ("grep", "def "),
    ("edit", "calc.py", "    return a - b", "    return a + b"),
    ("shell", "python3 -m unittest -q 2>&1 | tail -4"),
    ("final", "Fixed. `add` in calc.py returned `a - b`; it now returns `a + b`. The three tests pass."),
]
TEN = [("shell", "echo step %d && ls | head -3" % n) for n in range(1, 11)] + [("final", "Done: ten commands ran.")]
HELLO = [("final", "Hello.")]
EDITS3 = [("read", "calc.py"), ("edit", "calc.py", "    return a - b", "    return a + b"), ("edit", "calc.py", "    return a + b", "    return a - b"), ("edit", "calc.py", "    return a - b", "    return a + b"), ("edit", "calc.py", "    return a * b", "    return b * a"), ("final", "Four edits made.")]
LONG = [
    ("shell", "ls -R . | head -40"),
    ("grep", "def (total|tax|discounted|reserved)"),
    ("shell", "python3 -m unittest -q 2>&1 | tail -40"),
    ("read", "tests/test_app.py"),
    ("read", "app/pricing.py"),
    ("edit", "app/pricing.py", "    return sum(price for price, _ in items) - tax(items)", "    return sum(price for price, _ in items) + tax(items)"),
    ("shell", "python3 -m unittest -q 2>&1 | tail -30"),
    ("grep", "rate"),
    ("read", "app/discounts.py"),
    ("edit", "app/discounts.py", "    return round(price * (1 + rate), 2)", "    return round(price * (1 - rate), 2)"),
    ("shell", "python3 -m unittest -q 2>&1 | tail -20"),
    ("read", "app/orders.py"),
    ("edit", "app/orders.py", "    return quantity - 1", "    return quantity"),
    ("shell", "python3 -m unittest -q 2>&1 | tail -6"),
    ("read", "app/pricing.py"),
    ("read", "app/orders.py"),
    ("edit", "app/orders.py", '    """How many units an order of quantity holds back from stock."""', '    """The units an order of quantity holds back from stock: all of them."""'),
    ("shell", "git diff --stat && git diff | head -60"),
    ("shell", "git status --short"),
    ("final", "Three wrong lines fixed (pricing.total, discounts.discounted, orders.reserved); the 24 tests pass."),
]
STEPS = {"fix": [s for s in FIX if s[0] != "say"], "ten": TEN, "hello": HELLO, "edits": EDITS3, "long": LONG}[SCRIPT]
if os.environ.get("STANDIN_STEPS"):
    STEPS = [tuple(step) for step in json.loads(os.environ["STANDIN_STEPS"])]
SAY = "I'll run the tests first to see the failure." if SCRIPT == "fix" else ""


def tools_of(body):
    return [(t.get("name"), t.get("input_schema") or {}) for t in body.get("tools") or [] if isinstance(t, dict) and t.get("name")]


def pick(tools, names):
    have = {n: s for n, s in tools}
    for n in names:
        if n in have:
            return n, have[n]
    return None, {}


def key(schema, wanted):
    props = (schema.get("properties") or {})
    for k in wanted:
        if k in props:
            return k
    return None


def fill(schema, args):
    """add what the schema requires and the script did not give"""
    props = schema.get("properties") or {}
    for k in schema.get("required") or []:
        if k in args:
            continue
        p = props.get(k) or {}
        kind = p.get("type")
        if kind == "string":
            args[k] = (p.get("enum") or ["run the step"])[0]
        elif kind in ("number", "integer"):
            args[k] = p.get("default", 0)
        elif kind == "boolean":
            args[k] = False
        elif kind == "array":
            args[k] = []
        else:
            args[k] = {}
    return args


def results(body):
    n = 0
    for m in body.get("messages") or []:
        c = m.get("content")
        if isinstance(c, list):
            n += sum(1 for b in c if isinstance(b, dict) and b.get("type") == "tool_result")
    return n


def last_result(body):
    for m in reversed(body.get("messages") or []):
        c = m.get("content")
        if isinstance(c, list):
            for b in reversed(c):
                if isinstance(b, dict) and b.get("type") == "tool_result":
                    inner = b.get("content")
                    if isinstance(inner, list):
                        return "\n".join(x.get("text", "") for x in inner if isinstance(x, dict))
                    return inner or ""
    return ""


def call_for(step, tools, body):
    kind = step[0]
    path = lambda name: os.path.join(PROJECT, name)
    if kind == "shell":
        name, schema = pick(tools, SHELL)
        if name is None:
            return None
        return name, fill(schema, {key(schema, ["command", "cmd", "script"]) or "command": step[1]})
    if kind == "read":
        name, schema = pick(tools, READ)
        if name is None:
            return call_for(("shell", "cat %s" % step[1]), tools, body)
        return name, fill(schema, {key(schema, ["file_path", "filePath", "path", "file"]) or "path": path(step[1])})
    if kind == "grep":
        name, schema = pick(tools, GREP)
        if name is None:
            return call_for(("shell", "grep -n '%s' *.py" % step[1]), tools, body)
        args = {key(schema, ["pattern", "query", "regex"]) or "pattern": step[1]}
        where = key(schema, ["path", "paths", "directory", "cwd"])
        if where:
            args[where] = PROJECT if (schema["properties"][where].get("type") != "array") else [PROJECT]
        if "output_mode" in (schema.get("properties") or {}):
            args["output_mode"] = "content"
        return name, fill(schema, args)
    if kind == "edit":
        name, schema = pick(tools, EDIT)
        props = schema.get("properties") or {}
        old = key(schema, ["old_string", "oldString", "old_text", "oldText", "old"])
        new = key(schema, ["new_string", "newString", "new_text", "newText", "new"])
        if name is None or old is None or new is None:
            hashline = hashline_edit(name, schema, step, body)
            if hashline is not None:
                return hashline
            return call_for(("shell", "python3 - <<'PY'\nimport pathlib\np=pathlib.Path('%s')\np.write_text(p.read_text().replace('%s','%s'))\nPY" % (step[1], step[2].strip(), step[3].strip())), tools, body)
        return name, fill(schema, {key(schema, ["file_path", "filePath", "path", "file"]) or "path": path(step[1]), old: step[2], new: step[3]})
    return None


def hashline_edit(name, schema, step, body):
    """an edit tool that takes line anchors read off an earlier read result (overridden per harness in EDITS)"""
    maker = EDITS.get(os.environ.get("STANDIN_HARNESS", ""))
    return maker(name, schema, step, body, PROJECT) if maker and name else None


EDITS = {}
try:
    sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
    import edits
    EDITS = edits.EDITS
except ImportError:
    pass


def estimate(text):
    return max(1, len(text) // 4)


class Handler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def log_message(self, *a):
        pass

    def answer(self, code, obj):
        raw = json.dumps(obj).encode()
        self.send_response(code)
        self.send_header("content-type", "application/json")
        self.send_header("content-length", str(len(raw)))
        self.end_headers()
        self.wfile.write(raw)

    def do_GET(self):
        with LOCK:
            COUNT[0] += 1
            n = COUNT[0]
        json.dump({"n": n, "method": "GET", "path": self.path, "headers": dict(self.headers), "t": time.time()}, open(os.path.join(OUT, "req-%03d.json" % n), "w"))
        if self.path.split("?")[0].rstrip("/").endswith("/models"):
            model = os.environ.get("STANDIN_MODEL", "claude-sonnet-4-6")
            return self.answer(200, {"data": [{"type": "model", "id": model, "display_name": model, "created_at": "2026-01-01T00:00:00Z"}], "has_more": False, "first_id": model, "last_id": model})
        return self.answer(404, {"type": "error", "error": {"type": "not_found_error", "message": "stand-in: no such path"}})

    def do_POST(self):
        came = time.time()
        raw = self.rfile.read(int(self.headers.get("content-length") or 0))
        try:
            body = json.loads(raw)
        except ValueError:
            body = {"undecoded": raw.decode("utf-8", "replace")}
        with LOCK:
            COUNT[0] += 1
            n = COUNT[0]
        record = {"n": n, "method": "POST", "path": self.path, "headers": dict(self.headers), "bytes": len(raw), "t": came, "body": body}
        path = self.path.split("?")[0]
        if path.endswith("/count_tokens"):
            record["kind"] = "count"
            json.dump(record, open(os.path.join(OUT, "req-%03d.json" % n), "w"))
            return self.answer(200, {"input_tokens": estimate(raw.decode("utf-8", "replace"))})
        if not path.endswith("/messages"):
            record["kind"] = "other"
            json.dump(record, open(os.path.join(OUT, "req-%03d.json" % n), "w"))
            return self.answer(404, {"type": "error", "error": {"type": "not_found_error", "message": "stand-in: no such path"}})
        if os.environ.get("STANDIN_REFUSE_DEFER") and any(isinstance(t, dict) and "defer_loading" in t for t in body.get("tools") or []):
            record["kind"] = "refused"
            json.dump(record, open(os.path.join(OUT, "req-%03d.json" % n), "w"))
            return self.answer(400, {"type": "error", "error": {"type": "invalid_request_error", "message": "tools.1.defer_loading: Extra inputs are not permitted"}})
        tools = tools_of(body)
        content, stop = [], "end_turn"
        if not tools:
            record["kind"] = "aux"
            content = [{"type": "text", "text": "Fix failing test"}]
        else:
            done = results(body)
            step = STEPS[min(done, len(STEPS) - 1)]
            record["kind"], record["step"] = "main", done
            call = None if step[0] == "final" else call_for(step, tools, body)
            if step[0] == "final" or call is None:
                content = [{"type": "text", "text": step[1] if step[0] == "final" else "The stand-in found no tool for step %s." % step[0]}]
            else:
                if done == 0 and SAY:
                    content.append({"type": "text", "text": SAY})
                content.append({"type": "tool_use", "id": "toolu_standin%02d%04d" % (done, n), "name": call[0], "input": call[1]})
                stop = "tool_use"
                record["call"] = {"name": call[0], "input": call[1]}
        out_text = json.dumps(content)
        usage = {"input_tokens": estimate(raw.decode("utf-8", "replace")), "output_tokens": estimate(out_text), "cache_creation_input_tokens": 0, "cache_read_input_tokens": 0}
        model = body.get("model", "claude-sonnet-4-6")
        mid = "msg_standin%06d" % n
        record["answer"] = content
        if body.get("stream"):
            self.send_response(200)
            self.send_header("content-type", "text/event-stream")
            self.send_header("cache-control", "no-cache")
            self.send_header("transfer-encoding", "chunked")
            self.end_headers()

            def send(event, data):
                chunk = ("event: %s\ndata: %s\n\n" % (event, json.dumps(data))).encode()
                self.wfile.write(("%x\r\n" % len(chunk)).encode() + chunk + b"\r\n")
                self.wfile.flush()

            send("message_start", {"type": "message_start", "message": {"id": mid, "type": "message", "role": "assistant", "model": model, "content": [], "stop_reason": None, "stop_sequence": None, "usage": {**usage, "output_tokens": 1}}})
            if os.environ.get("STANDIN_CUT_FIRST") and tools and not CUT:
                CUT.append(n)
                record["cut"] = True
                json.dump(record, open(os.path.join(OUT, "req-%03d.json" % n), "w"))
                self.connection.shutdown(2)
                return
            for i, b in enumerate(content):
                if b["type"] == "text":
                    send("content_block_start", {"type": "content_block_start", "index": i, "content_block": {"type": "text", "text": ""}})
                    send("content_block_delta", {"type": "content_block_delta", "index": i, "delta": {"type": "text_delta", "text": b["text"]}})
                else:
                    send("content_block_start", {"type": "content_block_start", "index": i, "content_block": {"type": "tool_use", "id": b["id"], "name": b["name"], "input": {}}})
                    send("content_block_delta", {"type": "content_block_delta", "index": i, "delta": {"type": "input_json_delta", "partial_json": json.dumps(b["input"])}})
                send("content_block_stop", {"type": "content_block_stop", "index": i})
            send("message_delta", {"type": "message_delta", "delta": {"stop_reason": stop, "stop_sequence": None}, "usage": {"output_tokens": usage["output_tokens"]}})
            send("message_stop", {"type": "message_stop"})
            self.wfile.write(b"0\r\n\r\n")
            self.wfile.flush()
        else:
            self.answer(200, {"id": mid, "type": "message", "role": "assistant", "model": model, "content": content, "stop_reason": stop, "stop_sequence": None, "usage": usage})
        record["done"] = time.time()
        json.dump(record, open(os.path.join(OUT, "req-%03d.json" % n), "w"))


if __name__ == "__main__":
    server = ThreadingHTTPServer(("127.0.0.1", PORT), Handler)
    print("standin listening", PORT, OUT, SCRIPT, flush=True)
    server.serve_forever()
