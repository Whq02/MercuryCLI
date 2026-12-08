"""Measure a real Mercury launcher on a 100x30 POSIX PTY. No provider calls."""
import argparse
import errno
import fcntl
import json
import os
from pathlib import Path
import pty
import select
import shutil
import signal
import struct
import subprocess
import tempfile
import termios
import time


def process_tree(root):
    listing = subprocess.check_output(['ps', '-axo', 'pid=,ppid=,rss=,command='], text=True)
    all_rows = [line.split(None, 3) for line in listing.splitlines()]
    found = {root}
    while True:
        children = {int(pid) for pid, parent, *_ in all_rows if int(parent) in found}
        if children <= found:
            break
        found |= children
    return [dict(pid=int(pid), ppid=int(parent), rssKiB=int(rss), command=cmd)
            for pid, parent, rss, cmd in all_rows if int(pid) in found]


def environment(home):
    env = {k: v for k, v in os.environ.items() if k in ('PATH', 'LANG', 'LC_ALL', 'TMPDIR', 'BROWSER', 'BUN')}
    env.update(HOME=str(home), MERCURY_CONFIG_DIR=str(home), MERCURY_DAEMON_DIR=str(home / 'daemon'),
               MERCURY_LOCAL_PROBE_TARGETS='none', TERM='xterm-256color', COLORTERM='truecolor')
    return env


def trial(binary, home, mode, idle=4):
    env = environment(home)
    cmd = [binary] + (['--version'] if mode == 'version' else ['--chat'] if mode == 'chat' else [])
    t0 = time.perf_counter()
    epoch = time.time_ns() / 1e6
    if mode == 'version':
        result = subprocess.check_output(cmd, env=env, text=True)
        return dict(ms=(time.perf_counter()-t0)*1000, version=result.strip())
    pid, fd = pty.fork()
    if pid == 0:
        fcntl.ioctl(0, termios.TIOCSWINSZ, struct.pack('HHHH', 30, 100, 0, 0))
        os.execve(binary, cmd, env)
    data = bytearray()
    first = None
    rows = []
    processes = []
    try:
        while time.perf_counter() - t0 < 20:
            if select.select([fd], [], [], .1)[0]:
                try:
                    chunk = os.read(fd, 1 << 16)
                except OSError as e:
                    if e.errno != errno.EIO:
                        raise
                    break
                if not chunk:
                    break
                data += chunk
                if first is None and b'\x1b[?2026l' in data:
                    first = (time.perf_counter() - t0) * 1000
                    if mode == 'bare':
                        os.write(fd, b'\r')
                del data[:-65536]
            try:
                rows = [r for r in json.loads((home/'launch-milestones.json').read_text())['rows'] if r['atMs'] >= epoch]
            except FileNotFoundError:
                pass
            live = next((r['atMs'] for r in rows if r['milestone'] == 'input-live'), None)
            if live and time.time_ns() / 1e6 - live > idle * 1000:
                break
        processes = process_tree(pid)
        if not any(r['milestone'] == 'input-live' for r in rows):
            raise RuntimeError(f'{cmd} did not reach input-live: {bytes(data[-1500:])!r}')
        if mode == 'bare' and first is None:
            raise RuntimeError(f'{cmd} did not finish a synchronized frame')
        return dict(firstPresentMs=first, milestones=[dict(name=r['milestone'], pid=r['pid'], ms=r['atMs']-epoch) for r in rows], processes=processes)
    finally:
        os.close(fd)
        try:
            os.kill(pid, signal.SIGTERM)
        except ProcessLookupError:
            pass
        deadline = time.monotonic() + 8
        while not os.waitpid(pid, os.WNOHANG)[0]:
            if time.monotonic() >= deadline:
                os.kill(pid, signal.SIGKILL)
                os.waitpid(pid, 0)
                raise RuntimeError(f'{cmd} did not shut down on SIGTERM')
            time.sleep(.05)


def seed(home):
    home.mkdir(exist_ok=True)
    (home / '.mercury.json').write_text(json.dumps({
        'hasCompletedOnboarding': True, 'theme': 'dark', 'numStartups': 10,
        'projects': {str(Path.cwd().resolve()): {'hasTrustDialogAccepted': True}},
    }))


def sample(binary, home, mode, i, idle, cache=None):
    started = time.time()
    load = os.getloadavg()
    result = trial(binary, home, mode, idle)
    print(json.dumps(dict(mode=mode, sample=i + 1, binary=binary, cache=cache,
                          startedAt=started, load=load, **result)), flush=True)


def main():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument('launcher', type=Path)
    p.add_argument('--mode', choices=['version', 'bare', 'chat', 'all'], default='all')
    p.add_argument('-n', type=int)
    p.add_argument('--compare-cache', type=Path, metavar='DIR',
                   help='interleave empty, install-prewarmed, and after-one-run --chat launches; DIR must be a copy of the prewarmed cache for this installed path')
    args = p.parse_args()
    binary = str(args.launcher.absolute())
    if args.n is not None and args.n < 1:
        p.error('-n must be positive')
    if args.compare_cache:
        if args.mode not in ('chat', 'all'):
            p.error('--compare-cache measures --chat')
        with tempfile.TemporaryDirectory() as tmp:
            warm = Path(tmp) / 'warm'
            seed(warm)
            trial(binary, warm, 'chat', .05)
            arms = [('empty', None), ('installed', args.compare_cache), ('after-one-run', warm / 'compile-cache')]
            for i in range(args.n or 20):
                offset = i % len(arms)
                for arm, source in arms[offset:] + arms[:offset]:
                    with tempfile.TemporaryDirectory() as path:
                        home = Path(path)
                        seed(home)
                        if source:
                            shutil.copytree(source, home / 'compile-cache')
                        sample(binary, home, 'chat', i, .05, arm)
        return
    for mode in (['version', 'bare', 'chat'] if args.mode == 'all' else [args.mode]):
        for i in range(args.n or (11 if mode == 'version' else 5)):
            with tempfile.TemporaryDirectory() as path:
                home = Path(path)
                seed(home)
                sample(binary, home, mode, i, 4)


if __name__ == '__main__':
    main()
