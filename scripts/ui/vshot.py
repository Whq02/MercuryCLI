#!/usr/bin/env python3
import fcntl
import json
import os
import pty
import re
import select
import signal
import struct
import sys
import termios
import time

import pyte

KITTY_SEQ = re.compile(rb"\x1b\[[<>=][0-9;]*u")
KITTY_TAIL = re.compile(rb"(?:\x1b|\x1b\[|\x1b\[[<>=][0-9;]*)$")

with open(sys.argv[1], encoding="utf-8") as config:
    cfg = json.load(config)
cols, rows = int(cfg["cols"]), int(cfg["rows"])
sends = list(cfg["sends"])
quiet_s = cfg["quietMs"] / 1000.0
ceiling_s = cfg["ceilingMs"] / 1000.0

screen = pyte.Screen(cols, rows)
stream = pyte.ByteStream(screen)

pid, fd = pty.fork()
if pid == 0:
    os.environ["COLUMNS"], os.environ["LINES"] = str(cols), str(rows)
    os.chdir(cfg["cwd"])
    os.execvp(cfg["argv"][0], cfg["argv"])

fcntl.ioctl(fd, termios.TIOCSWINSZ, struct.pack("HHHH", rows, cols, 0, 0))
started = time.monotonic()
last_output = None
carry = b""
while time.monotonic() - started < ceiling_s:
    readable, _, _ = select.select([fd], [], [], 0.1)
    if readable:
        try:
            data = os.read(fd, 65536)
        except OSError:
            break
        if not data:
            break
        data = KITTY_SEQ.sub(b"", carry + data)
        tail = KITTY_TAIL.search(data)
        carry = data[tail.start():] if tail else b""
        stream.feed(data[: tail.start()] if tail else data)
        last_output = time.monotonic()
    elif last_output is not None and time.monotonic() - last_output >= quiet_s:
        if not sends:
            break
        os.write(fd, sends.pop(0).encode("utf-8"))
        last_output = time.monotonic()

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
with open(cfg["out"], "w", encoding="utf-8") as out:
    json.dump({"cols": cols, "rows": rows, "grid": grid}, out)

for sig in (signal.SIGTERM, signal.SIGKILL):
    try:
        os.killpg(pid, sig)
    except OSError:
        break
    ended = time.monotonic() + 3
    while time.monotonic() < ended:
        try:
            if os.waitpid(pid, os.WNOHANG)[0] == pid:
                sys.exit(0)
        except OSError:
            sys.exit(0)
        time.sleep(0.05)
