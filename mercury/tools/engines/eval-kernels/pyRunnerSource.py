# Mercury eval kernel runner (generated; do not edit in place)
import ast, base64, io, json, os, queue, re, signal, sys, threading, types


_PROTOCOL_PORT = [None]


def _open_protocol():
    if "--protocol-port" in sys.argv:
        at = sys.argv.index("--protocol-port")
        _PROTOCOL_PORT[0] = int(sys.argv[at + 1])
        del sys.argv[at:at + 2]
        import socket
        sock = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
        sock.connect(("127.0.0.1", _PROTOCOL_PORT[0]))
        return sock.makefile("w", buffering=1, encoding="utf-8")
    return os.fdopen(3, "w", buffering=1, encoding="utf-8")


_PROTO = _open_protocol()
_PROTO_LOCK = threading.Lock()
_TOKEN = [None]
_CWD = [None]
_KERNEL_HOMES = []
_KERNEL_STORES = []
_CURRENT_CELL = [None]
_REFUSAL = [""]
_INTERRUPT_CELL = [None]
_EXEC_COUNT = [0]
_BRIDGE_SEQ = [0]
_BRIDGE_WAITS = {}
_QUEUE = queue.Queue()
_STDIN_FD = os.dup(sys.stdin.fileno())
_NO_INPUT = os.open(os.devnull, os.O_RDONLY)
os.dup2(_NO_INPUT, sys.stdin.fileno())
os.close(_NO_INPUT)


_ANY_STORE = re.compile(r"(?:^|/)(?:\.|appdata/local/)quicksilver(?:[0-9]+|-[a-z0-9][a-z0-9_-]*)?/secrets(?:/|$)")
_SECRET_NAME = re.compile(r"(?:\.credentials\.json|\.provider-secrets\.json)(?:\.corrupt\.[^/]+)?|[^/]+-auth\.json|browser-secrets\.json")
_SHELLS = ("sh", "bash", "zsh", "dash", "ksh", "fish", "cmd", "pwsh", "powershell")
_TEXT_TAKERS = ("git", "gh", "echo", "printf")
_SHELL_BREAKS = re.compile(r"[\s'\"();|&<>=]+")
_SYSTEM_FILES = ("/etc/sudoers", "/etc/passwd", "/etc/shadow")
_SYSTEM_FOLDERS = ("/etc/sudoers.d", "/etc/systemd", "/library/keychains")
_HOME_FILES = (".netrc", ".pgpass", ".npmrc", ".pypirc", ".git-credentials")
_HOME_FOLDERS = (".ssh", ".aws", ".gnupg", ".kube", ".docker", ".azure", ".config/gh", ".config/gcloud", "library/keychains", ".local/share/keyrings")


def _forms(*paths):
    out = []
    for path in paths:
        if not path:
            continue
        spelled = os.path.expandvars(os.path.expanduser(str(path)))
        for form in (os.path.abspath(spelled), os.path.realpath(spelled)):
            form = form.replace("\\", "/").rstrip("/").lower()
            if form not in out:
                out.append(form)
    return out


def _within(form, folder):
    return form == folder or form.startswith(folder + "/")


def _held_secret(path):
    for form in _forms(path):
        parent, name = os.path.split(form)
        if _ANY_STORE.search(form) or any(_within(form, store) for store in _KERNEL_STORES):
            return form
        if parent in _KERNEL_HOMES and _SECRET_NAME.fullmatch(name):
            return form
    return None


def _plain_path(raw):
    if not isinstance(raw, (str, bytes, os.PathLike)):
        return ""
    try:
        return os.fsdecode(raw).strip()
    except Exception:
        return ""


def _deny(words):
    _REFUSAL[0] = _REFUSAL[0] or words
    raise PermissionError(words)


def _refuse_secret(raw):
    path = _plain_path(raw)
    held = _held_secret(path) if path else None
    if held:
        _deny(f"Reading or writing {path} is refused: {held} holds Mercury's own credentials.")


def _refuse_write(raw):
    _refuse_secret(raw)
    path = _plain_path(raw)
    if not path:
        return
    homes = _forms(os.environ.get("HOME"), os.environ.get("USERPROFILE"), "~")
    for form in _forms(path):
        if any(_within(form, home + "/runtime") for home in _KERNEL_HOMES):
            _deny(f"Writing {path} is refused: {form} is part of Mercury's running runtime.")
        system = form[len("/private"):] if form.startswith("/private/etc") else form
        if system in _SYSTEM_FILES or any(_within(system, folder) for folder in _SYSTEM_FOLDERS) or any(form == f"{home}/{name}" for home in homes for name in _HOME_FILES) or any(_within(form, f"{home}/{folder}") for home in homes for folder in _HOME_FOLDERS):
            _deny(f"Writing {path} is refused: {form} is a protected system or credential path.")


def _refuse_command(program, words, cwd=None):
    whole = isinstance(words, (str, bytes))
    words = [_plain_path(word) for word in ([words] if whole else words or [])]
    name = re.sub(r"\.exe$", "", os.path.basename(_plain_path(program) or (words[0] if words else "")).lower())
    shell = whole or name in _SHELLS
    if cwd is not None:
        _refuse_secret(cwd)
    for word in words:
        if name in _TEXT_TAKERS and _SHELL_BREAKS.search(word):
            continue
        for piece in _SHELL_BREAKS.split(word) if shell else (word, word.partition("=")[2], word.partition("@")[2]):
            if "/" in piece or "\\" in piece:
                _refuse_secret(piece)


def _writes(mode, flags):
    return any(ch in mode for ch in "wax+") if isinstance(mode, str) else bool((flags or 0) & (os.O_WRONLY | os.O_RDWR | os.O_CREAT | os.O_TRUNC))


def _audit_hook(event, args):
    if event == "open":
        (_refuse_write if _writes(args[1], args[2]) else _refuse_secret)(args[0])
    elif event in ("os.listdir", "os.scandir"):
        _refuse_secret("." if args[0] is None else args[0])
    elif event in ("os.chdir", "sqlite3.connect"):
        _refuse_secret(args[0])
    elif event == "os.link":
        _refuse_secret(args[0])
        _refuse_write(args[1])
    elif event in ("os.remove", "os.unlink", "os.rmdir", "os.truncate", "os.chmod", "os.mkdir"):
        _refuse_write(args[0])
    elif event in ("os.rename", "os.replace"):
        _refuse_write(args[0])
        _refuse_write(args[1])
    elif event == "subprocess.Popen":
        _refuse_command(args[0], args[1], args[2])
    elif event == "os.system":
        _refuse_command(None, args[0])
    elif event in ("os.exec", "os.posix_spawn"):
        _refuse_command(args[0], args[1])
    elif event == "os.spawn":
        _refuse_command(args[1], args[2])


sys.addaudithook(_audit_hook)


def _emit(frame):
    frame["token"] = _TOKEN[0]
    with _PROTO_LOCK:
        _PROTO.write(json.dumps(frame, default=str) + "\n")
        _PROTO.flush()


def _leave(code):
    try:
        _PROTO_LOCK.acquire(timeout=0.5)
        for stream in (_PROTO, sys.stdout, sys.stderr, sys.__stdout__, sys.__stderr__):
            try:
                stream.flush()
            except BaseException:
                pass
    except BaseException:
        pass
    finally:
        os._exit(code)


def _term_handler(signum, frame):
    _leave(0)


def _safe_str(obj):
    try:
        return str(obj)
    except BaseException:
        try:
            return object.__repr__(obj)
        except BaseException:
            return "<unprintable>"


def _safe_format_exc():
    try:
        import traceback
        return traceback.format_exc()
    except BaseException:
        return ""


class _RejectingStdin(io.TextIOBase):
    def readable(self):
        return False

    def _refuse(self, *a, **k):
        raise RuntimeError(
            "interactive stdin is not available in eval cells; "
            "pass data in as code or read files instead"
        )

    read = _refuse
    readline = _refuse
    readlines = _refuse


def _take_line(raw):
    try:
        msg = json.loads(raw.decode("utf-8"))
    except Exception:
        return
    t = msg.get("t")
    if t == "hello":
        _TOKEN[0] = msg.get("token")
        _CWD[0] = msg.get("cwd")
        _KERNEL_HOMES[:] = _forms(*msg.get("homes", []), "~/." + "mercury")
        _KERNEL_STORES[:] = _forms(*msg.get("stores", []))
        _QUEUE.put(msg)
    elif t == "exec":
        _QUEUE.put(msg)
    elif t == "interrupt":
        cell_id = _CURRENT_CELL[0]
        if (_PROTOCOL_PORT[0] is not None and cell_id is not None
                and msg.get("id") == cell_id and msg.get("token") == _TOKEN[0]
                and _INTERRUPT_CELL[0] != cell_id):
            _INTERRUPT_CELL[0] = cell_id
            signal.pthread_kill(threading.main_thread().ident, signal.SIGINT) if hasattr(signal, "pthread_kill") else signal.raise_signal(signal.SIGINT)
    elif t == "bridge_result":
        w = _BRIDGE_WAITS.get(msg.get("bridgeId"))
        if w is not None:
            w["ok"] = bool(msg.get("ok"))
            w["value"] = msg.get("value")
            w["error"] = msg.get("error")
            w["errorKind"] = msg.get("errorKind", "error")
            w["event"].set()
    elif t == "bye":
        _QUEUE.put(msg)


def _reader():
    pending = b""
    while True:
        try:
            chunk = os.read(_STDIN_FD, 65536)
        except BaseException:
            chunk = b""
        if not chunk:
            break
        pending += chunk
        while True:
            at = pending.find(b"\n")
            if at < 0:
                break
            line = pending[:at + 1]
            pending = pending[at + 1:]
            try:
                _take_line(line)
            except BaseException:
                pass
    _QUEUE.put({"t": "bye"})


def _bridge(kind, payload):
    _BRIDGE_SEQ[0] += 1
    bid = "b%d" % _BRIDGE_SEQ[0]
    ev = threading.Event()
    wait = {"event": ev}
    _BRIDGE_WAITS[bid] = wait
    try:
        _emit({
            "t": "bridge",
            "bridgeId": bid,
            "id": _CURRENT_CELL[0] or "",
            "kind": kind,
            "payload": payload,
        })
        while not ev.wait(0.2):
            pass
    finally:
        _BRIDGE_WAITS.pop(bid, None)
    if not wait.get("ok"):
        error = RuntimeError(str(wait.get("error") or "bridge call failed"))
        error.kind = wait.get("errorKind", "error")
        raise error
    return wait.get("value")


def _attempt(name, tool_input):
    try:
        return {"ok": True, "value": _bridge("tool", {"name": name, "input": tool_input or {}})}
    except KeyboardInterrupt:
        raise
    except BaseException as e:
        return {"ok": False, "error": str(e)[:2000]}


class _ToolProxy:
    def __call__(self, name, tool_input=None):
        return _bridge("tool", {"name": name, "input": tool_input or {}})

    def attempt(self, name, tool_input=None, **kwargs):
        return _attempt(name, tool_input if tool_input is not None else kwargs)

    def __getattr__(self, name):
        if name.startswith("_"):
            raise AttributeError(name)

        def call(**kwargs):
            return _bridge("tool", {"name": name, "input": kwargs})

        return call


def display(obj, mime=None):
    if mime is not None:
        _emit({"t": "display", "id": _CURRENT_CELL[0] or "", "mime": mime, "data": str(obj)})
        return
    if isinstance(obj, dict) and all(isinstance(k, str) and "/" in k for k in obj):
        for k, v in obj.items():
            _emit({"t": "display", "id": _CURRENT_CELL[0] or "", "mime": k, "data": str(v)})
        return
    _emit({"t": "display", "id": _CURRENT_CELL[0] or "", "mime": "text/plain", "data": repr(obj)})


def display_markdown(text):
    _emit({"t": "display", "id": _CURRENT_CELL[0] or "", "mime": "text/markdown", "data": str(text)})


def display_json(obj):
    _emit({
        "t": "display",
        "id": _CURRENT_CELL[0] or "",
        "mime": "application/json",
        "data": json.dumps(obj, default=str),
    })


def display_image(data, mime="image/png"):
    if isinstance(data, (bytes, bytearray)):
        payload = base64.b64encode(bytes(data)).decode("ascii")
    else:
        payload = str(data)
    _emit({"t": "display", "id": _CURRENT_CELL[0] or "", "mime": mime, "data": payload, "b64": True})


tool = _ToolProxy()


def agent(prompt, label=None, schema=None, strict=True, worktree=False):
    return _bridge("agent", {
        "prompt": prompt,
        "label": label,
        "schema": schema,
        "strict": bool(strict),
        "worktree": bool(worktree),
    })


def sample(spec=None, **kwargs):
    if spec is None:
        spec = kwargs
    elif isinstance(spec, dict):
        spec = {**spec, **kwargs}
    return _bridge("sample", spec)


def completion(prompt, system=None, model=None, tier=None, schema=None):
    return _bridge("completion", {
        "prompt": prompt,
        "system": system,
        "model": model,
        "tier": tier,
        "schema": schema,
    })


def parallel(thunks, width=None, settled=False):
    from concurrent.futures import ThreadPoolExecutor

    thunks = list(thunks)
    if not thunks:
        if settled:
            parallel.results = []
        return []
    w = int(width or _bridge("width", {}) or 2)
    w = max(1, min(w, len(thunks)))

    def settle(thunk):
        try:
            return {"ok": True, "value": thunk()}
        except BaseException as e:
            kind = "cancelled" if isinstance(e, KeyboardInterrupt) else "permission" if isinstance(e, PermissionError) else getattr(e, "kind", "error")
            return {"ok": False, "error": {"kind": kind, "name": type(e).__name__, "message": _safe_str(e)}}

    with ThreadPoolExecutor(max_workers=w) as pool:
        futures = [pool.submit(settle, t) if settled else pool.submit(t) for t in thunks]
        results = []
        for f in futures:  # input order preserved; lowest-index failure wins
            results.append(f.result())
        if settled:
            parallel.results = results
            failed = [str(i) for i, result in enumerate(results) if not result["ok"]]
            if failed:
                print("Parallel failed indices (0-based): " + ", ".join(failed) + "; results remain in parallel.results.")
        return results


def pipeline(items, *stages, width=None):
    current = list(items)
    for stage in stages:
        current = parallel([(lambda it=it, s=stage: s(it)) for it in current], width=width)
    return current


def read_file(path, **kwargs):
    value = _bridge("read_file", {"file_path": os.path.abspath(path), **kwargs})
    return base64.b64decode(value) if kwargs.get("bytes") else value


def write_file(path, content):
    return _bridge("tool", {"name": "Write", "input": {"file_path": os.path.abspath(path), "content": content}})


def _matplotlib_flush(cell_id):
    if "matplotlib" not in sys.modules:
        return
    try:
        import matplotlib.pyplot as plt

        for num in list(plt.get_fignums()):
            fig = plt.figure(num)
            buf = io.BytesIO()
            fig.savefig(buf, format="png")
            _emit({
                "t": "display",
                "id": cell_id,
                "mime": "image/png",
                "data": base64.b64encode(buf.getvalue()).decode("ascii"),
                "b64": True,
            })
        plt.close("all")
    except Exception:
        pass


def _interrupt_handler(signum, frame):
    raise KeyboardInterrupt()


def _channel_interrupt_handler(signum, frame):
    if _CURRENT_CELL[0] is not None and _INTERRUPT_CELL[0] == _CURRENT_CELL[0]:
        raise KeyboardInterrupt()


_NS = {
    "__name__": "__main__",
    "display": display,
    "display_markdown": display_markdown,
    "display_json": display_json,
    "display_image": display_image,
    "tool": tool,
    "sample": sample,
    "agent": agent,
    "completion": completion,
    "parallel": parallel,
    "pipeline": pipeline,
    "read_file": read_file,
    "write_file": write_file,
}


def _run_cell(cell_id, code):
    _INTERRUPT_CELL[0] = None
    _CURRENT_CELL[0] = cell_id
    _EXEC_COUNT[0] += 1
    _emit({"t": "started", "id": cell_id})
    status = "ok"
    cancelled = False
    told = ""
    _REFUSAL[0] = ""
    names_before = set(_NS.keys())
    try:
        if hasattr(signal, "SIGINT"):
            signal.signal(signal.SIGINT, _channel_interrupt_handler if _PROTOCOL_PORT[0] is not None else _interrupt_handler)
        tree = ast.parse(code, mode="exec")
        last_expr = None
        if tree.body and isinstance(tree.body[-1], ast.Expr):
            last_expr = ast.Expression(tree.body[-1].value)
            last_expr = ast.fix_missing_locations(last_expr)
            tree.body = tree.body[:-1]
        exec(compile(tree, "<cell>", "exec"), _NS)
        if last_expr is not None:
            value = eval(compile(last_expr, "<cell>", "eval"), _NS)
            if value is not None:
                _NS["_"] = value
                _emit({"t": "result", "id": cell_id, "repr": repr(value)[:10000]})
    except KeyboardInterrupt:
        _ignore_sigint()
        status = "cancelled"
        cancelled = True
        _emit({
            "t": "error", "id": cell_id, "name": "KeyboardInterrupt",
            "value": "cell interrupted", "traceback": "",
        })
    except SystemExit as e:
        _ignore_sigint()
        status = "error"
        _emit({
            "t": "error", "id": cell_id, "name": "SystemExit",
            "value": "exit(%s) — the kernel survives; use reset to recreate it" % (_safe_str(e.code),),
            "traceback": "",
        })
    except BaseException as e:
        _ignore_sigint()
        status = "error"
        told = _safe_format_exc()
        survived = sorted(k for k in _NS.keys() if k not in names_before and not k.startswith("_"))
        _emit({
            "t": "error", "id": cell_id, "name": type(e).__name__,
            "value": _safe_str(e)[:2000], "traceback": told[:8000],
            "survived": survived,
        })
    finally:
        _ignore_sigint()
        try:
            if _REFUSAL[0] not in told:
                print(_REFUSAL[0], file=sys.stderr)
            sys.stdout.flush()
            sys.stderr.flush()
        except BaseException:
            pass
        _end_marks(cell_id)
        _matplotlib_flush(cell_id)
        _CURRENT_CELL[0] = None
    _emit({"t": "done", "id": cell_id, "status": status, "cancelled": cancelled})


def _ignore_sigint():
    if hasattr(signal, "SIGINT"):
        try:
            signal.signal(signal.SIGINT, signal.SIG_IGN)
        except BaseException:
            pass


def _end_marks(cell_id):
    mark = ("\x1fmercury-eval-end " + cell_id + " " + str(_TOKEN[0]) + "\x1f").encode("utf-8")
    for fd in (1, 2):
        try:
            os.write(fd, mark)
        except Exception:
            pass


def main():
    if hasattr(signal, "SIGINT"):
        signal.signal(signal.SIGINT, signal.SIG_IGN)
    if hasattr(signal, "SIGTERM"):
        signal.signal(signal.SIGTERM, _term_handler)
    sys.stdin = _RejectingStdin()
    reader = threading.Thread(target=_reader, daemon=True)
    reader.start()
    while True:
        msg = _QUEUE.get()
        t = msg.get("t")
        if t == "hello":
            cwd = msg.get("cwd")
            if cwd:
                try:
                    os.chdir(cwd)
                except Exception:
                    pass
            _NS["env"] = types.MappingProxyType(dict(os.environ))
            _emit({"t": "ready"})
        elif t == "exec":
            _run_cell(str(msg.get("id")), str(msg.get("code")))
        elif t == "bye":
            _leave(0)


if __name__ == "__main__":
    code = 0
    try:
        main()
    except BaseException:
        code = 1
        try:
            import traceback
            traceback.print_exc()
        except BaseException:
            pass
    finally:
        _leave(code)
