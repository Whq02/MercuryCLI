#!/usr/bin/env python3
import json, os, re, subprocess, sys, struct, time
sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "lib"))
from capture_refusal import capture_refusals, capture_replies_visible, emit_refusals

if sys.platform == "win32":
    import ctypes
    try:
        ctypes.windll.kernel32.SetConsoleCP(65001)
        ctypes.windll.kernel32.SetConsoleOutputCP(65001)
    except Exception:
        pass

try:
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")
    sys.stderr.reconfigure(encoding="utf-8", errors="replace")
except Exception:
    pass

EMULATOR_MISSING_EXIT = 78
_missing = []
try:
    import pyte
except ImportError:
    _missing.append("pyte")
try:
    from winpty import PTY
except ImportError:
    _missing.append("pywinpty")
if _missing:
    sys.stderr.write(
        "vshot-win: missing Windows capture module(s) (%s) for %s; install both: %s -m pip install --user pywinpty pyte\n"
        % (", ".join(_missing), sys.executable, sys.executable))
    sys.exit(EMULATOR_MISSING_EXIT)

if len(sys.argv) > 1 and sys.argv[1] == "--preflight":
    sys.stdout.write("ok %s %s\n" % (sys.executable, os.path.dirname(os.path.abspath(pyte.__file__))))
    sys.exit(0)

_KITTY_SEQ = re.compile(rb"\x1b\[[<>=][0-9;]*u")
_KITTY_TAIL = re.compile(rb"(?:\x1b|\x1b\[|\x1b\[[<>=][0-9;]*)$")


class _KittyFilter:
    def __init__(self):
        self.carry = b""

    def feed(self, data):
        buf = self.carry + data
        buf = _KITTY_SEQ.sub(b"", buf)
        m = _KITTY_TAIL.search(buf)
        if m:
            self.carry = buf[m.start():]
            return buf[: m.start()]
        self.carry = b""
        return buf


if os.environ.get("VSHOT_ACTIVE"):
    sys.exit(
        "vshot-win refusing to run under vshot (VSHOT_ACTIVE set): a render "
        "proof re-entered its PARENT branch inside the PTY child."
    )
os.environ["VSHOT_ACTIVE"] = "1"


def _acquire_capture_slot():
    try:
        import msvcrt
        import tempfile

        try:
            n = int(os.environ.get("VSHOT_SLOTS", "3"))
        except ValueError:
            n = 3
        if n <= 0:
            return None
        slot_dir = os.path.join(tempfile.gettempdir(), "mercury-vshot-slots")
        os.makedirs(slot_dir, exist_ok=True)
        deadline = time.monotonic() + 300
        while time.monotonic() < deadline:
            for i in range(n):
                f = open(os.path.join(slot_dir, "slot-%d.lock" % i), "a")
                try:
                    msvcrt.locking(f.fileno(), msvcrt.LK_NBLCK, 1)
                    return f
                except OSError:
                    f.close()
            time.sleep(0.25)
        return None
    except Exception:
        return None


_capture_slot = _acquire_capture_slot()

cfg = json.load(open(sys.argv[1], encoding="utf-8"))
cols, rows, total = int(cfg["cols"]), int(cfg["rows"]), int(cfg.get("total", 30))
try:
    _scale = float(os.environ.get("MERCURY_VSHOT_BUDGET_SCALE", "1"))
except ValueError:
    _scale = 1.0
if _scale > 0 and _scale != 1:
    total = max(1, int(round(total * _scale)))
argv, sends, out = cfg["argv"], cfg.get("sends", []), cfg["out"]
progress_budget = int(cfg.get("progressBudgetTicks", 0))
if _scale > 0 and _scale != 1:
    progress_budget = int(round(progress_budget * _scale))

ready_texts = cfg.get("readyText")
if isinstance(ready_texts, str):
    ready_texts = [ready_texts]
ready_settle = int(cfg.get("readySettleTicks", 2))
ready_at = None
end_reason = "budget"
ended_at_tick = 0
stable_need = int(cfg.get("stableTicks", 0))
stable_region = cfg.get("stableRegion")
if cfg.get("liveSeat"):
    _whole_grid = [
        "send %d (%r)" % (i, str(s.get("awaitText") or s.get("awaitRaw") or s.get("data", ""))[:40])
        for i, s in enumerate(sends)
        if int(s.get("awaitStableTicks", 0)) and not s.get("awaitStableRegion")
    ]
    if cfg.get("requireStable") and stable_need and not stable_region:
        _whole_grid.append("the capture's own requireStable/stableTicks end gate")
    if _whole_grid:
        sys.stderr.write(
            "[vshot-win] LIVE-SEAT-STABILITY: this board carries a live seat (liveSeat), "
            "and %s gate(s) on whole-grid stability — the peek pane keeps painting, so "
            "the gate starves and the journey never happens. Gate on settle ticks "
            "(awaitSettleTicks) or name the region the assertion reads "
            "(awaitStableRegion / stableRegion).\n" % "; ".join(_whole_grid))
        sys.exit(7)
_blind_repeat = [
    "send %d (%r every %s ticks)" % (i, str(s.get("data", ""))[:40], s.get("repeatEveryTicks"))
    for i, s in enumerate(sends)
    if s.get("repeatEveryTicks") and not (s.get("requireAwait") and (s.get("awaitText") or s.get("awaitRaw")))
]
if _blind_repeat:
    sys.stderr.write(
        "[vshot-win] BLIND-REPEAT: %s repeat(s) a held key with no strict needle to end on — "
        "a hold ends on the product's word (requireAwait with awaitText or awaitRaw), "
        "never on the clock.\n" % "; ".join(_blind_repeat))
    sys.exit(8)
stable_run = 0
last_grid_text = None
last_stable_eval_tick = -1
prev_send_tick = None
send_await_seen_tick = None
send_stable_run = 0
send_stable_text = None
send_stable_eval_tick = -1
send_redraw_count = 0
send_redraw_snapshot = None
send_redraw_tick = -1
hold_repeat_tick = None
hold_repeats = []
raw_seen = bytearray()
TICK_S = 0.2
_RELATIVE_KEYS = ("atMs", "afterMark", "afterPrevMs")
_resizes_raw = list(cfg.get("resizes", []))
if all(not any(k in r for k in _RELATIVE_KEYS) for r in _resizes_raw):
    resizes = sorted(_resizes_raw, key=lambda r: r.get("atTick", 0))
else:
    resizes = _resizes_raw


def _resize_due_s(step, marks_fired_s, last_resize_s):
    if "afterMark" in step:
        base = marks_fired_s.get(step["afterMark"])
        if base is None:
            return None
        return base + float(step.get("afterMs", 0)) / 1000.0
    if "afterPrevMs" in step:
        if last_resize_s is None:
            return None
        return last_resize_s + float(step["afterPrevMs"]) / 1000.0
    if "atMs" in step:
        return float(step["atMs"]) / 1000.0
    return int(step.get("atTick", 0)) * TICK_S


tee_path = os.environ.get("VSHOT_TEE")
tee = open(tee_path, "ab") if tee_path else None

screen = pyte.Screen(cols, rows)
stream = pyte.ByteStream(screen)
kitty_filter = _KittyFilter()

child_env = dict(os.environ)
child_env["COLUMNS"], child_env["LINES"] = str(cols), str(rows)
profile = cfg.get("hostProfile", "wt")
if profile == "wt":
    child_env["WT_SESSION"] = "b1c2d3e4-vshot-win-capture"
    child_env.setdefault("TERM_PROGRAM", "")
elif profile == "vscode":
    child_env["TERM_PROGRAM"] = "vscode"
    child_env["TERM_PROGRAM_VERSION"] = "1.102.0"

pty = PTY(cols, rows)


def _q(a):
    return '"%s"' % a if (" " in a and not a.startswith('"')) else a


def _to_bytes(data):
    if isinstance(data, bytes):
        return data
    return data.encode("utf-8", "surrogateescape")


def _alive(p):
    fn = getattr(p, "isalive", None) or getattr(p, "is_alive", None)
    return bool(fn()) if fn else True


CONSOLE_EVENTS = {"SIGBREAK": 1}
CONSOLE_EVENT_SENDER = os.path.join(os.path.dirname(os.path.abspath(__file__)), "console-event-win.py")


def raise_console_event(name):
    sender = subprocess.run(
        [sys.executable, CONSOLE_EVENT_SENDER, str(pty.pid), str(CONSOLE_EVENTS[name])],
        capture_output=True,
        text=True,
        timeout=15,
        creationflags=subprocess.CREATE_NO_WINDOW,
    )
    if sender.returncode != 0:
        sys.stderr.write(
            "[vshot-win] CONSOLE-EVENT-FAILED: %s was not raised on the console of pid %s — %s\n"
            % (name, pty.pid, (sender.stderr or sender.stdout).strip())
        )
        sys.exit(9)


appname = argv[0]
cmdline = "".join(" " + _q(a) for a in argv[1:])
envblock = "".join("%s=%s\0" % (k, v) for k, v in sorted(child_env.items()))
pty.spawn(appname, cmdline=cmdline, cwd=cfg.get("cwd") or None, env=envblock)
program_pid = pty.pid

sent = 0
resized = 0
stages = []
send_receipts = []
marks = []


def snap_grid(c, r):
    return [
        [
            {
                "c": screen.buffer[y][x].data,
                "fg": screen.buffer[y][x].fg,
                "bg": screen.buffer[y][x].bg,
                "bold": bool(screen.buffer[y][x].bold),
                "rev": bool(screen.buffer[y][x].reverse),
            }
            for x in range(c)
        ]
        for y in range(r)
    ]


def grid_text(region=None):
    if region:
        x0, y0, x1, y1 = region
        x0, y0 = max(0, int(x0)), max(0, int(y0))
        x1, y1 = min(cols, int(x1)), min(rows, int(y1))
    else:
        x0, y0, x1, y1 = 0, 0, cols, rows
    return "\n".join(
        "".join(screen.buffer[y][x].data for x in range(x0, x1)) for y in range(y0, y1)
    )


t0 = time.monotonic()
alive = True
marks_fired_s = {}
last_resize_s = None
while True:
    tick = int((time.monotonic() - t0) / TICK_S)
    if tick >= total:
        ended_at_tick, end_reason = tick, "budget"
        break
    if resized < len(resizes):
        due_s = _resize_due_s(resizes[resized], marks_fired_s, last_resize_s)
    else:
        due_s = None
    if due_s is not None and (time.monotonic() - t0) >= due_s:
        step = resizes[resized]
        now_s = time.monotonic() - t0
        stages.append(
            {"cols": cols, "rows": rows, "untilTick": tick, "grid": snap_grid(cols, rows)}
        )
        cols, rows = int(step["cols"]), int(step["rows"])
        screen.resize(rows, cols)
        pty.set_size(cols, rows)
        resized += 1
        last_resize_s = now_s
    got = False
    try:
        data = pty.read(blocking=False)
    except Exception:
        data = None
        alive = _alive(pty)
        if not alive:
            ended_at_tick, end_reason = tick, "eof"
            break
    if data:
        got = True
        raw = _to_bytes(data)
        if tee:
            tee.write(struct.pack(">II", tick, len(raw)) + raw)
        raw_seen.extend(raw)
        stream.feed(kitty_filter.feed(raw))
    elif not _alive(pty):
        ended_at_tick, end_reason = tick, "eof"
        break
    tick = int((time.monotonic() - t0) / TICK_S)
    if sent < len(sends):
        nxt = sends[sent]
        if nxt.get("requireAwait"):
            due = False
        elif "afterPrevTicks" in nxt and prev_send_tick is not None:
            due = tick >= prev_send_tick + int(nxt["afterPrevTicks"])
        else:
            due = tick >= nxt.get("atTick", 1)
        if not due and nxt.get("awaitRaw") and tick >= nxt.get("minTick", 0):
            if nxt["awaitRaw"].encode("utf-8") in raw_seen:
                due = True
        if not due and nxt.get("awaitText") and tick >= nxt.get("minTick", 0):
            text = grid_text()
            if send_await_seen_tick is None:
                if nxt["awaitText"] in text:
                    send_await_seen_tick = tick
                    send_stable_run = 1
                    send_stable_text = grid_text(nxt.get("awaitStableRegion"))
                    send_stable_eval_tick = tick
            if send_await_seen_tick is not None:
                stable_want = int(nxt.get("awaitStableTicks", 0))
                if stable_want and tick > send_stable_eval_tick:
                    send_stable_eval_tick = tick
                    sta_text = grid_text(nxt.get("awaitStableRegion"))
                    if sta_text == send_stable_text:
                        send_stable_run += 1
                    else:
                        send_stable_run = 1
                        send_stable_text = sta_text
                settled = send_stable_run >= stable_want if stable_want else True
                due = settled and tick >= send_await_seen_tick + int(
                    nxt.get("awaitSettleTicks", 0)
                )
        redraws = int(nxt.get("awaitRedraws", 0))
        if redraws:
            after = (prev_send_tick or 0) + int(nxt.get("afterPrevTicks", 0))
            if tick >= after and tick > send_redraw_tick:
                snapshot = tuple(screen.buffer[y][x] for y in range(rows) for x in range(cols))
                if send_redraw_snapshot is not None and snapshot != send_redraw_snapshot:
                    send_redraw_count += 1
                send_redraw_snapshot = snapshot
                send_redraw_tick = tick
            due = send_redraw_count >= redraws
        if nxt.get("awaitPattern") and not re.search(nxt["awaitPattern"], grid_text()):
            due = False
            send_await_seen_tick = None
            send_stable_run = 0
        send_payload = None
        if due:
            if nxt.get("signal") and nxt["signal"] not in CONSOLE_EVENTS:
                sys.stderr.write(
                    "[vshot-win] SIGNAL-UNSUPPORTED: send %d requests %s — a ConPTY raises only its console's own events (%s), and POSIX job control has no ConPTY equivalent; run this journey on the posix driver.\n"
                    % (sent, nxt["signal"], ", ".join(sorted(CONSOLE_EVENTS)))
                )
                sys.exit(6)
            send_payload = nxt.get("data", "")
            if nxt.get("targetText"):
                tgt = None
                for ty in range(rows):
                    row_text = "".join(screen.buffer[ty][tx].data for tx in range(cols))
                    tx0 = row_text.find(nxt["targetText"])
                    if tx0 != -1:
                        tgt = (tx0 + 1 + int(nxt.get("targetDx", 0)), ty + 1)
                        break
                if tgt is None:
                    due = False
                else:
                    send_payload = send_payload.replace("{X}", str(tgt[0])).replace("{Y}", str(tgt[1]))
        if not due and nxt.get("repeatEveryTicks"):
            every = int(nxt["repeatEveryTicks"])
            base = hold_repeat_tick if hold_repeat_tick is not None else (prev_send_tick or 0)
            if every > 0 and tick >= base + every:
                held = nxt.get("data", "")
                if held:
                    pty.write(held)
                hold_repeats.append({"send": sent, "atTick": tick, "ts": int(time.time() * 1000)})
                hold_repeat_tick = tick
        if due:
            if nxt.get("mark"):
                marks.append({"label": nxt["mark"], "atTick": tick,
                              "cols": cols, "rows": rows,
                              "grid": snap_grid(cols, rows)})
                marks_fired_s[nxt["mark"]] = time.monotonic() - t0
            if nxt.get("signal"):
                raise_console_event(nxt["signal"])
            pty.write(send_payload)
            send_receipts.append({"atTick": tick, "ts": int(time.time() * 1000)})
            if progress_budget > 0 and nxt.get("requireAwait"):
                total = max(total, tick + progress_budget)
            prev_send_tick = tick
            send_await_seen_tick = None
            send_stable_run = 0
            send_stable_text = None
            send_stable_eval_tick = -1
            send_redraw_count = 0
            send_redraw_snapshot = None
            send_redraw_tick = -1
            hold_repeat_tick = None
            sent += 1
    if (ready_texts or stable_need) and sent >= len(sends) and resized >= len(resizes):
        text = grid_text()
        if ready_texts and ready_at is None and capture_replies_visible(cfg, text, ready_texts):
            ready_at = tick
        if stable_need and tick > last_stable_eval_tick:
            last_stable_eval_tick = tick
            sta_text = grid_text(stable_region)
            stable_run = stable_run + 1 if sta_text == last_grid_text else 1
            last_grid_text = sta_text
    texts_ok = (not ready_texts) or ready_at is not None
    if stable_need:
        if texts_ok and stable_run >= stable_need:
            ended_at_tick, end_reason = tick, "stable"
            break
    elif ready_at is not None and tick >= ready_at + ready_settle:
        ended_at_tick, end_reason = tick, "ready"
        break
    if not got:
        time.sleep(
            max(0.0, min(0.05, (tick + 1) * TICK_S - (time.monotonic() - t0)))
        )

drain_hard_deadline = time.monotonic() + 2.0
quiet_deadline = time.monotonic() + 0.3
while time.monotonic() < min(quiet_deadline, drain_hard_deadline):
    try:
        data = pty.read(blocking=False)
    except Exception:
        break
    if data:
        raw = _to_bytes(data)
        if tee:
            tee.write(struct.pack(">II", total, len(raw)) + raw)
        stream.feed(kitty_filter.feed(raw))
        quiet_deadline = time.monotonic() + 0.3
    else:
        if not _alive(pty):
            break
        time.sleep(0.05)

grid = [
    [
        {
            "c": screen.buffer[y][x].data,
            "fg": screen.buffer[y][x].fg,
            "bg": screen.buffer[y][x].bg,
            "bold": bool(screen.buffer[y][x].bold),
            "rev": bool(screen.buffer[y][x].reverse),
        }
        for x in range(cols)
    ]
    for y in range(rows)
]
payload = {
    "cols": cols,
    "rows": rows,
    "grid": grid,
    "readyAt": ready_at,
    "endedAtTick": ended_at_tick,
    "endReason": end_reason,
    "program": {"pid": program_pid, "exitStatus": None if _alive(pty) else pty.get_exitstatus()},
    "readyTextDeclared": list(ready_texts) if ready_texts else [],
    "hostProfile": profile or "conpty",
}
if stages:
    payload["stages"] = stages
if send_receipts:
    payload["sendReceipts"] = send_receipts
if hold_repeats:
    payload["holdRepeats"] = hold_repeats
if marks:
    payload["marks"] = marks
payload["refusals"] = capture_refusals(
    "vshot-win", ready_texts, ready_at, total, ended_at_tick, end_reason,
    sends, sent, stable_need, cfg.get("requireStable"), grid_text())
json.dump(payload, open(out, "w"))
print(grid_text())
emit_refusals(payload["refusals"])
if ready_texts and ready_at is None:
    sys.exit(3)
if sent < len(sends):
    sys.exit(4)
if cfg.get("requireStable") and stable_need and end_reason != "stable":
    sys.exit(5)
