#!/usr/bin/env python3
import argparse, base64, errno, fcntl, json, os, pty, re, select, signal, struct, sys, termios, time

ANSI_RE = re.compile(rb"\x1b\[[0-9;?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b[@-Z\\-_]")
STILL_MS = 400.0
SETTLE_CEILING_MS = 2000.0


def unescape(s: str) -> bytes:
    return s.encode("utf-8").decode("unicode_escape").encode("latin-1", "backslashreplace")


def emulated_screen(cols, rows, required):
    import subprocess
    lib = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "lib")
    engine = os.path.join(lib, "..", "ui", "vshot.py")
    preflight = subprocess.run([sys.executable, engine, "--preflight"], capture_output=True, text=True)
    prefix = "ok " + sys.executable + " "
    if preflight.returncode != 0 or not preflight.stdout.startswith(prefix):
        if not required:
            return None, None
        if preflight.returncode != 0:
            sys.stderr.write(preflight.stderr)
            sys.exit(preflight.returncode)
        raise RuntimeError("capture preflight returned an invalid emulator receipt")
    sys.path.insert(0, os.path.dirname(preflight.stdout[len(prefix):].strip()))
    import pyte
    screen = pyte.Screen(cols, rows)
    return screen, pyte.ByteStream(screen)


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--cols", type=int, default=120)
    ap.add_argument("--rows", type=int, default=40)
    ap.add_argument("--seconds", type=float, default=20.0)
    ap.add_argument("--send", action="append", default=[],
                    help="ms:text, or after:needle:delayMs:text; a needle that begins with ~ is a "
                         "regular expression that must match one row of the emulated screen "
                         "(the tail of the byte stream where there is no emulator)")
    ap.add_argument("--arena-send", action="append", default=[],
                    help="after:needle:delayMs:text — a send the harness adds on its own: "
                         "marked \"by\": \"arena\" in --out, and skipped, not unfired, "
                         "when its needle never paints")
    ap.add_argument("--resize", action="append", default=[],
                    help="ms:cols:rows — TIOCSWINSZ + SIGWINCH at the offset")
    ap.add_argument("--anchor",
                    help="needle:atMs — THE STATE ANCHOR: when `needle` FIRST paints in the "
                         "ANSI-stripped tail, every not-yet-fired ms-stamped send and resize "
                         "authored at or after atMs re-bases by (actual − atMs), and a positive "
                         "delta stretches the deadline the same amount. A boot's wall-clock "
                         "seconds never scale with the movie, so a fixed schedule authored for a "
                         "nominal world fires into the wrong screen when the world is late; the "
                         "anchor keeps the authored geometry RELATIVE to the moment the world "
                         "arrives. A needle that never paints leaves the schedule as authored. "
                         "Recorded in --out as {anchor, atMs, shiftMs, needle}.")
    ap.add_argument("--end-text",
                    help="needle — once every send, after-send, resize and walk step has fired, the "
                         "capture ends when one row of the emulated screen holds `needle` and the output "
                         "then holds still; a needle that begins with ~ is a regular expression a row must "
                         "match. The end is the last send, the needle on the screen and the settle, not "
                         "that send's effect: name a needle the last send causes, never one already on the "
                         "screen. A needle never on the screen, or no emulator, leaves the deadline as the end.")
    ap.add_argument("--send-file")
    ap.add_argument("--out")
    ap.add_argument("cmd", nargs=argparse.REMAINDER)
    a = ap.parse_args()
    cmd = a.cmd[1:] if a.cmd and a.cmd[0] == "--" else a.cmd
    if not cmd:
        print("ptydrive: no command", file=sys.stderr)
        sys.exit(2)
    if a.end_text is not None and a.end_text in ("", "~"):
        print("ptydrive: --end-text names no text, so it would end the capture at its last send", file=sys.stderr)
        sys.exit(2)

    try:
        scale = float(os.environ.get("MERCURY_VSHOT_BUDGET_SCALE", "1"))
    except ValueError:
        scale = 1.0
    if not (scale > 0):
        scale = 1.0
    a.seconds *= scale
    still_ms = STILL_MS
    settle_ceiling_ms = SETTLE_CEILING_MS * scale

    sends = []
    afters = []
    for spec in a.arena_send:
        if not spec.startswith("after:"):
            print("ptydrive: --arena-send takes after:needle:delayMs:text", file=sys.stderr)
            sys.exit(2)
    for spec, by in [(spec, None) for spec in a.send] + [(spec, "arena") for spec in a.arena_send]:
        if spec.startswith("after:"):
            _, needle, delay_s, text = spec.split(":", 3)
            afters.append({"needle": needle.encode(), "delay": float(delay_s) * scale,
                           "pattern": re.compile(needle[1:]) if needle.startswith("~") else None, "by": by,
                           "payload": unescape(text), "seen_ms": None, "armed_ms": None,
                           "still_ms": None, "ceiling": False, "fired": False})
            continue
        at, _, text = spec.partition(":")
        sends.append((float(at) * scale, unescape(text)))
    resizes = []
    for spec in a.resize:
        at, cols_s, rows_s = spec.split(":")
        resizes.append((float(at) * scale, int(cols_s), int(rows_s)))
    resizes.sort(key=lambda x: x[0])
    walk = None
    screen = None
    walk_stream = None
    if a.send_file:
        with open(a.send_file) as f:
            records = json.load(f)
        steps = [row for row in records if "awaitText" in row]
        for row in records:
            if "awaitText" not in row:
                sends.append((float(row["atMs"]) * scale, unescape(row["text"])))
        if steps:
            sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "lib"))
            from observed_walk import ObservedWalk
            screen, walk_stream = emulated_screen(a.cols, a.rows, True)
            walk = ObservedWalk(steps, scale)
    if screen is None and any(af["pattern"] is not None for af in afters):
        screen, walk_stream = emulated_screen(a.cols, a.rows, False)
    end = None
    if a.end_text:
        end = {"needle": a.end_text, "pattern": re.compile(a.end_text[1:]) if a.end_text.startswith("~") else None,
               "seen_ms": None, "armed_ms": None, "still_ms": None, "ceiling": False}
        if screen is None:
            screen, walk_stream = emulated_screen(a.cols, a.rows, False)
    sends.sort(key=lambda x: x[0])
    anchor = None
    if a.anchor:
        needle, _, at_s = a.anchor.rpartition(":")
        anchor = {"needle": needle.encode(), "at": float(at_s) * scale, "seen_ms": None,
                  "armed_ms": None, "still_ms": None, "ceiling": False}

    probe_targets = os.environ.get("MERCURY_LOCAL_PROBE_TARGETS")
    pid, fd = pty.fork()
    if pid == 0:
        os.environ.setdefault("MERCURY_LOCAL_PROBE_TARGETS", "none")
        os.execvp(cmd[0], cmd)

    fcntl.ioctl(fd, termios.TIOCSWINSZ, struct.pack("HHHH", a.rows, a.cols, 0, 0))
    out = open(a.out, "w") if a.out else None
    t0 = time.time()
    deadline = t0 + a.seconds
    si = 0
    nbytes = nreads = 0
    ended = "deadline"
    tail = b""
    raw_tail = b""
    last_read_ms = None

    def settled(rec, now_ms):
        if rec["seen_ms"] is None or rec["armed_ms"] is not None:
            return False
        quiet = now_ms - last_read_ms
        if quiet < still_ms and now_ms - rec["seen_ms"] < settle_ceiling_ms:
            return False
        rec["armed_ms"] = now_ms
        rec["still_ms"] = quiet
        rec["ceiling"] = quiet < still_ms
        return True

    def rebase_anchor(now_ms):
        nonlocal sends, resizes, deadline
        shift = now_ms - anchor["at"]
        rest = [(ms + shift if ms >= anchor["at"] else ms, p) for ms, p in sends[si:]]
        rest.sort(key=lambda x: x[0])
        sends = sends[:si] + rest
        resizes = sorted(
            [(ms + shift if ms >= anchor["at"] else ms, c, r) for ms, c, r in resizes],
            key=lambda x: x[0])
        if shift > 0:
            deadline += shift / 1000.0
        if out:
            out.write(json.dumps({"anchor": int(time.time() * 1000),
                                  "atMs": round(anchor["at"], 1),
                                  "shiftMs": round(shift, 1),
                                  "paintAt": round(anchor["seen_ms"], 1),
                                  "stillMs": round(anchor["still_ms"], 1),
                                  "ceiling": anchor["ceiling"],
                                  "needle": anchor["needle"].decode("utf-8", "replace")}) + "\n")
            out.flush()

    def end_shown():
        if screen is None or last_read_ms is None or si < len(sends) or resizes or not all(af["fired"] for af in afters):
            return False
        if walk is not None and walk.index < len(walk.steps):
            return False
        if end["pattern"] is None:
            return any(end["needle"] in row for row in screen.display)
        return any(end["pattern"].search(row) is not None for row in screen.display)

    try:
        while time.time() < deadline:
            now_ms = (time.time() - t0) * 1000.0
            if end is not None:
                if end["seen_ms"] is None and end_shown():
                    end["seen_ms"] = now_ms
                if settled(end, now_ms):
                    ended = "end-text"
                    break
            if anchor is not None and settled(anchor, now_ms):
                rebase_anchor(now_ms)
            for af in afters:
                settled(af, now_ms)
            def held(ms):
                return anchor is not None and anchor["armed_ms"] is None and ms >= anchor["at"]
            while resizes and resizes[0][0] <= now_ms and not held(resizes[0][0]):
                _, rc, rr = resizes.pop(0)
                fcntl.ioctl(fd, termios.TIOCSWINSZ, struct.pack("HHHH", rr, rc, 0, 0))
                try:
                    os.kill(pid, signal.SIGWINCH)
                except ProcessLookupError:
                    pass
            while si < len(sends) and sends[si][0] <= now_ms and not held(sends[si][0]):
                atms, payload = sends[si]
                os.write(fd, payload)
                if out:
                    out.write(json.dumps({"sent": int(time.time() * 1000), "atMs": atms,
                                          "b64": base64.b64encode(payload).decode()}) + "\n")
                    out.flush()
                si += 1
            for af in afters:
                if af["armed_ms"] is not None and not af["fired"] and af["armed_ms"] + af["delay"] <= now_ms:
                    os.write(fd, af["payload"])
                    if out:
                        out.write(json.dumps({"sent": int(time.time() * 1000),
                                              "atMs": round(af["armed_ms"] + af["delay"], 1),
                                              "after": af["needle"].decode("utf-8", "replace"),
                                              "paintAt": round(af["seen_ms"], 1),
                                              "settledAt": round(af["armed_ms"], 1),
                                              "stillMs": round(af["still_ms"], 1),
                                              "ceiling": af["ceiling"],
                                              **({"by": af["by"]} if af["by"] is not None else {}),
                                              "b64": base64.b64encode(af["payload"]).decode()}) + "\n")
                        out.flush()
                    af["fired"] = True
            if walk is not None:
                observed = walk.next(screen.display, now_ms)
                if observed is not None:
                    payload, receipt = observed
                    os.write(fd, payload)
                    if out:
                        out.write(json.dumps({"sent": int(time.time() * 1000), "atMs": now_ms,
                                              "b64": base64.b64encode(payload).decode(), **receipt}) + "\n")
                        out.flush()
            next_send = sends[si][0] / 1000.0 + t0 if si < len(sends) and not held(sends[si][0]) else deadline
            wait = min(0.05, max(0.001, min(deadline, next_send) - time.time()))
            r, _, _ = select.select([fd], [], [], wait)
            if not r:
                continue
            try:
                data = os.read(fd, 65536)
            except OSError as e:
                ended = "eof" if e.errno == errno.EIO else "read-error"
                break
            if not data:
                ended = "eof"
                break
            if walk_stream is not None:
                walk_stream.feed(data)
            nbytes += len(data)
            nreads += 1
            last_read_ms = (time.time() - t0) * 1000.0
            if afters or anchor:
                raw_tail = (raw_tail + data)[-16384:]
                tail = ANSI_RE.sub(b"", raw_tail)[-8192:]
                shown = None
                for af in afters:
                    if af["seen_ms"] is not None:
                        continue
                    if af["pattern"] is None:
                        painted = af["needle"] in tail
                    else:
                        if shown is None:
                            shown = screen.display if screen is not None else [tail.decode("utf-8", "replace")]
                        painted = any(af["pattern"].search(row) is not None for row in shown)
                    if painted:
                        af["seen_ms"] = last_read_ms
                if anchor and anchor["seen_ms"] is None and anchor["needle"] in tail:
                    anchor["seen_ms"] = last_read_ms
            if out:
                out.write(json.dumps({"ts": int(time.time() * 1000),
                                      "b64": base64.b64encode(data).decode()}) + "\n")
                out.flush()
    finally:
        if out:
            out.close()
        def trace(msg):
            print(f"ptydrive[{time.time()-t0:.2f}s] {msg}", file=sys.stderr, flush=True)
        if anchor is not None and anchor["armed_ms"] is None:
            held_n = sum(1 for ms, _ in sends[si:] if ms >= anchor["at"])
            if anchor["seen_ms"] is None:
                trace(f"ANCHOR-NEVER-PAINTED: {anchor['needle'].decode('utf-8', 'replace')!r} never appeared; "
                      f"{held_n} post-anchor send(s) held unfired — the world never arrived as authored")
            else:
                trace(f"ANCHOR-NEVER-SETTLED: {anchor['needle'].decode('utf-8', 'replace')!r} painted at "
                      f"{anchor['seen_ms']:.0f}ms and the output never held still for {still_ms:.0f}ms before the deadline; "
                      f"{held_n} post-anchor send(s) held unfired")
        reaped = None
        def drain(seconds):
            until = time.time() + seconds
            while time.time() < until:
                r, _, _ = select.select([fd], [], [], 0.02)
                if not r:
                    return True
                try:
                    if not os.read(fd, 65536):
                        return False
                except OSError:
                    return False
            return True
        try:
            trace("SIGTERM")
            os.kill(pid, signal.SIGTERM)
            grace_deadline = time.time() + 1.5
            while time.time() < grace_deadline:
                wpid, wstatus = os.waitpid(pid, os.WNOHANG)
                if wpid == pid:
                    reaped = wstatus
                    break
                drain(0.02)
            if reaped is None:
                trace("SIGKILL")
                os.kill(pid, signal.SIGKILL)
            else:
                trace(f"exited within grace (status {reaped})")
        except ProcessLookupError:
            trace("kill: ProcessLookupError (already dead)")
        except Exception as e:
            trace(f"kill: {type(e).__name__}: {e}")
        try:
            if reaped is None:
                trace("waitpid…")
                reap_deadline = time.time() + 10.0
                while time.time() < reap_deadline:
                    wpid, wstatus = os.waitpid(pid, os.WNOHANG)
                    if wpid == pid:
                        reaped = wstatus
                        break
                    drain(0.05)
                if reaped is None:
                    trace("waitpid: child still exiting after 10s; releasing the pty master")
                    os.close(fd)
                    os.waitpid(pid, 0)
                trace("waitpid done")
        except ChildProcessError:
            trace("waitpid: ChildProcessError")
    unfired = walk.pending() if walk is not None else []
    skipped = []
    for af in afters:
        if not af["fired"]:
            state = ("never painted" if af["seen_ms"] is None
                     else "painted at %dms, never held still for %dms" % (af["seen_ms"], still_ms) if af["armed_ms"] is None
                     else "settled at %dms, delay %dms unreached" % (af["armed_ms"], af["delay"]))
            (unfired if af["by"] is None else skipped).append("after %r (+%dms): %s" % (af["needle"].decode("utf-8", "replace"), af["delay"], state))
    for atms, _payload in sends[si:]:
        unfired.append("at %dms: never reached" % atms)
    if unfired:
        sys.stderr.write("[ptydrive] UNFIRED-SENDS: %d of %d sends never became due — %s\n"
                         % (len(unfired), len(sends) + sum(1 for af in afters if af["by"] is None) + (len(walk.steps) if walk is not None else 0), " · ".join(unfired)))
    print(json.dumps({"raw_bytes": nbytes, "raw_reads": nreads,
                      "sends": si + sum(1 for af in afters if af["fired"]) + (walk.index if walk is not None else 0),
                      "arena_sends": sum(1 for af in afters if af["fired"] and af["by"] is not None),
                      "unfired": unfired, "skipped": skipped, "ended": ended,
                      "end_text": None if end is None else {
                          "needle": end["needle"],
                          "shownAt": None if end["seen_ms"] is None else round(end["seen_ms"], 1),
                          "settledAt": None if end["armed_ms"] is None else round(end["armed_ms"], 1),
                          "stillMs": None if end["still_ms"] is None else round(end["still_ms"], 1),
                          "ceiling": end["ceiling"]},
                      "elapsed_ms": int((time.time() - t0) * 1000),
                      "probe_targets": {"value": probe_targets if probe_targets is not None else "none",
                                        "defaulted": probe_targets is None,
                                        "note": "the child discovers no local server unless MERCURY_LOCAL_PROBE_TARGETS is set in the caller's environment"}}))


if __name__ == "__main__":
    main()
