#!/usr/bin/python3
"""coldbuild.py REF DEST OUT: a new clone of the repository at REF in DEST (the mac's own disk), then its build from the
seed (./build), timed: wall seconds, the largest process's maximum resident set (time -l), and the peak of the summed
phys_footprint of the build's whole process tree, sampled every 0.2 s."""
import ctypes, json, os, re, shutil, subprocess, sys, time
ref, dest, out = sys.argv[1], sys.argv[2], sys.argv[3]
REPO = '/Users/user/Developer/quicksilver'
libproc = ctypes.CDLL('/usr/lib/libproc.dylib')
buf = (ctypes.c_uint64 * 64)()
def footprint(pid):
    return buf[9] / 1048576 if libproc.proc_pid_rusage(pid, 2, ctypes.byref(buf)) == 0 else 0
def tree(root):
    kids = {}
    for line in subprocess.run(['ps', '-axo', 'pid=,ppid='], capture_output=True, text=True).stdout.splitlines():
        p, q = map(int, line.split())
        kids.setdefault(q, []).append(p)
    seen, todo = [], [root]
    while todo:
        p = todo.pop(); seen.append(p); todo += kids.get(p, [])
    return seen
shutil.rmtree(dest, ignore_errors=True)
c0 = time.time()
subprocess.run(['git', 'clone', '-q', '--no-hardlinks', REPO, dest], check=True)
subprocess.run(['git', '-C', dest, 'checkout', '-q', '--detach', ref], check=True)
clone_s = time.time() - c0
rev = subprocess.run(['git', '-C', dest, 'rev-parse', 'HEAD'], capture_output=True, text=True).stdout.strip()
log = open(os.path.join(os.path.dirname(out), 'coldbuild.log'), 'w')
t0 = time.time()
p = subprocess.Popen(['/usr/bin/time', '-l', './build'], cwd=dest, stdout=log, stderr=subprocess.STDOUT)
peak, parts = 0.0, {}
while p.poll() is None:
    total, now = 0.0, {}
    for pid in tree(p.pid):
        mb = footprint(pid); total += mb
        if mb > 1: now[pid] = round(mb, 1)
    if total > peak: peak, parts = total, now
    time.sleep(0.2)
wall = time.time() - t0
log.close()
text = open(os.path.join(os.path.dirname(out), 'coldbuild.log')).read()
m = re.search(r'(\d+)\s+maximum resident set size', text)
built = os.path.exists(os.path.join(dest, '.mercury', 'bin', 'quicksilver'))
res = {'ref': ref, 'commit': rev, 'clone_seconds': round(clone_s, 1), 'build_seconds': round(wall, 1), 'exit': p.returncode, 'built': built,
       'largest_process_max_rss_mb': round(int(m.group(1)) / 1048576, 1) if m else None, 'tree_peak_footprint_mb': round(peak, 1), 'at_peak': parts,
       'load_at_end': os.getloadavg()}
json.dump(res, open(out, 'w'), indent=1)
print(json.dumps({k: v for k, v in res.items() if k != 'at_peak'}))
