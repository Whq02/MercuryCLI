#!/usr/bin/env python3
import os, sys
sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "lib"))
from platform_skip import skip_on_windows
skip_on_windows("terminal-gone-drive", "requires a POSIX pty whose other end can be closed under the session")
import fcntl, glob, pty, re, select, shutil, struct, subprocess, tempfile, termios, threading, time

REPO = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))
BIN = os.path.abspath(sys.argv[sys.argv.index("--dist") + 1]) if "--dist" in sys.argv else os.path.join(REPO, "dist", "mercury.mjs")
NODE = os.path.join(os.path.dirname(BIN), "vendor", "node", "bin", "node")
if not os.path.exists(NODE):
    NODE = shutil.which("node") or "node"
CHECK_INTERVAL_S = 30
PAST_FIRST_CHECK_S = CHECK_INTERVAL_S + 4
EXIT_WITHIN_S = CHECK_INTERVAL_S + 10
TERMINAL_GONE_EXIT = 129
RECOVERED = "a fresh reader on the same terminal takes over"
ANSI = re.compile(rb"\x1b\[[0-9;?<=>]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b[()][0-9A-Za-z]|\x1b[@-Z\\-_=>]")
HINT = "the terminal watch is watchTheTerminal in src/platform/processes/gracefulShutdown.ts; it asks terminalInput() in src/platform/processes/process.ts, which the screen moves to its fresh reader in src/screen/renderer/instance/stdin.ts"

failed = []

if not os.path.exists(BIN):
    print("  [FAIL] the built bundle is missing at " + BIN + " — run `bun run build.ts` or name one with --dist")
    sys.exit(1)


def leg(tag, recover, say):
    def check(name, ok, detail=""):
        if not ok:
            failed.append(name)
        say(("  [PASS] " if ok else "  [FAIL] ") + name + ((" — " + detail + " — " + HINT) if not ok else ""))

    scratch = tempfile.mkdtemp(prefix="terminal-gone-")
    home = os.path.join(scratch, "home")
    work = os.path.join(scratch, "work")
    tools = os.path.join(scratch, "bin")
    for folder in (home, work, tools):
        os.makedirs(folder)
    editor = os.path.join(tools, "qedit")
    with open(editor, "w") as f:
        f.write("#!/bin/sh\nexit 0\n")
    os.chmod(editor, 0o755)
    seed = subprocess.run(
        ["bun", "-e", "const {seedFirstRun}=await import('./scripts/lib/firstRunSeed.ts');seedFirstRun(process.argv[1],[process.argv[2]])", home, work],
        cwd=REPO, capture_output=True, text=True)
    if seed.returncode != 0:
        check(tag + ": the scratch home was seeded", False, (seed.stderr or seed.stdout)[-400:])
        shutil.rmtree(scratch, ignore_errors=True)
        return
    env = {
        "PATH": os.pathsep.join(["/usr/bin", "/bin", os.path.dirname(NODE), tools]),
        "HOME": scratch,
        "TMPDIR": scratch,
        "TERM": "xterm-256color",
        "LANG": "en_US.UTF-8",
        "DEBUG": "1",
        "EDITOR": "qedit",
        "MERCURY_CONFIG_DIR": home,
        "MERCURY_DAEMON_DIR": os.path.join(home, "daemon"),
        "MERCURY_HEALTH_STATE_DIR": os.path.join(home, "health"),
        "MERCURY_CREDENTIAL_STORE": "file",
        "MERCURY_LOCAL_PROBE_TARGETS": "none",
        "MERCURY_UPDATE_NOTICE": "0",
        "MERCURY_TERMINAL_TITLE": "0",
        "MERCURY_OPERATOR": "sam",
        "ANTHROPIC_API_KEY": "proof-key-ci-gate-not-a-real-key",
        "ANTHROPIC_BASE_URL": "http://127.0.0.1:1",
        "BROWSER": "/usr/bin/true",
    }
    if recover:
        env["MERCURY_EDITOR_HANDOVER_FAULT"] = "read"
    master, slave = pty.openpty()
    fcntl.ioctl(master, termios.TIOCSWINSZ, struct.pack("HHHH", 30, 100, 0, 0))
    started = time.monotonic()
    child = subprocess.Popen([NODE, BIN], stdin=slave, stdout=slave, stderr=slave, cwd=work, env=env, start_new_session=True)
    os.close(slave)
    seen = bytearray()

    def read_for(seconds):
        r, _, _ = select.select([master], [], [], seconds)
        if master not in r:
            return True
        try:
            data = os.read(master, 65536)
        except OSError:
            return False
        if not data:
            return False
        seen.extend(data)
        return True

    def shown(text, since=0):
        return text.encode() in ANSI.sub(b"", bytes(seen[since:]))

    def until(state, seconds):
        end = time.monotonic() + seconds
        while time.monotonic() < end:
            if state():
                return True
            if not read_for(0.2):
                return state()
        return state()

    def debug_lines(pattern):
        found = []
        for path in glob.glob(os.path.join(home, "debug", "*.txt")):
            with open(path, errors="replace") as f:
                found.extend(line.strip() for line in f if pattern in line)
        return found

    try:
        check(tag + ": the product boots in the pty and reaches its Boot face", until(lambda: shown("New Session"), 45), ANSI.sub(b"", bytes(seen))[-300:].decode("utf-8", "replace"))
        os.write(master, b"\r")
        check(tag + ": the chat opens on its composer", until(lambda: shown("Type a prompt"), 45), ANSI.sub(b"", bytes(seen))[-300:].decode("utf-8", "replace"))
        if recover:
            mark = len(seen)
            os.write(master, b"/keybindings")
            until(lambda: shown("/keybindings", mark), 20)
            os.write(master, b"\r")
            check(tag + ": the editor hand-back destroyed the reader and the screen took a fresh one", until(lambda: len(debug_lines(RECOVERED)) > 0, 30), "no recovery line in the debug log")
        until(lambda: time.monotonic() - started >= PAST_FIRST_CHECK_S, PAST_FIRST_CHECK_S + 1)
        check(tag + ": the session is alive after the terminal watch's first look, %d s in" % PAST_FIRST_CHECK_S, child.poll() is None, "it left with status %s; terminal gone lines: %s" % (child.poll(), " | ".join(debug_lines("terminal gone:"))))
        mark = len(seen)
        os.write(master, b"late keys")
        check(tag + ": keys typed after that look reach the composer", until(lambda: shown("late keys", mark), 20), ANSI.sub(b"", bytes(seen[mark:]))[-300:].decode("utf-8", "replace"))
        closed = time.monotonic()
        os.close(master)
        master = -1
        try:
            status = child.wait(timeout=EXIT_WITHIN_S)
        except subprocess.TimeoutExpired:
            status = None
        took = time.monotonic() - closed
        check(tag + ": with its terminal gone the session ends within one interval of the watch (%d s and a margin)" % CHECK_INTERVAL_S, status is not None, "still running %.0f s after the terminal closed" % took)
        if status is not None:
            say("  ended %.1f s after the terminal closed, status %d" % (took, status))
        check(tag + ": it ends as a hangup does (exit %d)" % TERMINAL_GONE_EXIT, status == TERMINAL_GONE_EXIT, "status %s" % status)
        gone = debug_lines("terminal gone:")
        check(tag + ": its log says the terminal went", len(gone) > 0, "no \"terminal gone:\" line in the debug log")
        for line in gone:
            say("  " + line[:200])
    finally:
        if master >= 0:
            os.close(master)
        if child.poll() is None:
            child.kill()
            child.wait()
        shutil.rmtree(scratch, ignore_errors=True)


legs = [
    ("§1 a session whose terminal closes under it", "plain", False, []),
    ("§2 a session that came through a destroyed reader with a fresh one, then its terminal closes", "recovered", True, []),
]
def run(tag, recover, lines):
    try:
        leg(tag, recover, lines.append)
    except Exception as error:
        failed.append(tag)
        lines.append("  [FAIL] %s: the leg threw %r — %s" % (tag, error, HINT))


running = [threading.Thread(target=run, args=(tag, recover, lines)) for _, tag, recover, lines in legs]
for thread in running:
    thread.start()
for thread in running:
    thread.join()
for title, _, _, lines in legs:
    print(title)
    for line in lines:
        print(line)

if failed:
    print("\n❌ terminal-gone-drive: %d failure(s)" % len(failed))
    sys.exit(1)
print("\n✅ terminal-gone-drive: a session whose terminal goes ends within one interval, before and after a recovered hand-back; a session whose terminal stays is not ended by the watch")
sys.exit(0)
