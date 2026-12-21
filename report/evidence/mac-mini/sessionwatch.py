#!/usr/bin/python3
"""sessionwatch.py RUN SECONDS INTERVAL OUT: every INTERVAL seconds, each side's whole session as a process tree (its
window, the shot tool's child for RUN/{o,t}.json; its daemon, daemon/daemon.json; its runners, daemon/concourse-workers.json;
and every descendant), each process's phys_footprint (MB) and cpu time (s). writes one JSON line a sample to OUT."""
import ctypes, json, os, subprocess, sys, time
run, seconds, interval, out = sys.argv[1], float(sys.argv[2]), float(sys.argv[3]), sys.argv[4]
libproc = ctypes.CDLL('/usr/lib/libproc.dylib')
buf = (ctypes.c_uint64 * 64)()
info = ctypes.create_string_buffer(64)
class TB(ctypes.Structure):
    _fields_ = [('numer', ctypes.c_uint32), ('denom', ctypes.c_uint32)]
tb = TB(); ctypes.CDLL('/usr/lib/libSystem.B.dylib').mach_timebase_info(ctypes.byref(tb))
def usage(pid):
    if libproc.proc_pid_rusage(pid, 2, ctypes.byref(buf)) != 0:
        return None
    cpu = (buf[2] + buf[3]) * tb.numer / tb.denom / 1e9
    return round(buf[9] / 1048576, 2), round(cpu, 3)
bases = {'o': run + '/ohome/.quicksilver', 't': run + '/tconfig'}
known = {'o': set(), 't': set()}
def roots(side, table):
    found = set()
    try:
        found.add(int(json.load(open(bases[side] + '/daemon/daemon.json'))['pid']))
    except (OSError, ValueError, KeyError, TypeError):
        pass
    try:
        for row in json.load(open(bases[side] + '/daemon/concourse-workers.json'))['workers'].values():
            if row.get('pid'):
                found.add(int(row['pid']))
    except (OSError, ValueError, KeyError, TypeError, AttributeError):
        pass
    shot = [pid for pid, (ppid, cmd) in table.items() if 'shot.py' in cmd and f'--out {run}/{side}.json' in cmd]
    return found | {pid for pid, (ppid, cmd) in table.items() if ppid in shot}
end = time.time() + seconds
with open(out, 'w') as sink:
    while time.time() < end:
        table = {}
        for line in subprocess.run(['ps', '-axww', '-o', 'pid=,ppid=,command='], capture_output=True, text=True).stdout.splitlines():
            parts = line.split(None, 2)
            if len(parts) >= 2:
                table[int(parts[0])] = (int(parts[1]), parts[2] if len(parts) > 2 else '')
        kids = {}
        for pid, (ppid, _) in table.items():
            kids.setdefault(ppid, []).append(pid)
        row = {'time': round(time.time(), 2)}
        for side in 'ot':
            todo, seen = list(roots(side, table) | {p for p in known[side] if p in table}), set()
            while todo:
                p = todo.pop()
                if p in seen or p not in table:
                    continue
                seen.add(p); todo += kids.get(p, [])
            known[side] |= seen
            procs = {}
            for p in sorted(seen):
                got = usage(p)
                if got is not None:
                    cmd = table[p][1].split()
                    procs[str(p)] = {'name': os.path.basename(cmd[0]) if cmd else str(p), 'arg': ' '.join(cmd[1:3])[:50], 'mb': got[0], 'cpu': got[1]}
            row[side] = {'mb': round(sum(v['mb'] for v in procs.values()), 1), 'cpu': round(sum(v['cpu'] for v in procs.values()), 2), 'procs': procs}
        sink.write(json.dumps(row) + '\n'); sink.flush()
        time.sleep(interval)
