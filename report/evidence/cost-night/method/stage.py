#!/usr/bin/env python3
"""stage.py LABEL ARMS TASKS [--slots N]: run every arm on every task (real.py), N runs of an arm at a time.

ARMS like ABCEF, TASKS comma-separated or "all". A run is named LABEL-TASK-ARM; its line goes to stage-LABEL.log.
"""
import argparse, os, queue, subprocess, sys, threading

HERE = os.path.dirname(os.path.abspath(__file__))
ap = argparse.ArgumentParser()
ap.add_argument("label"); ap.add_argument("arms"); ap.add_argument("tasks"); ap.add_argument("--slots", type=int, default=3)
a = ap.parse_args()
tasks = sorted(os.listdir(os.path.join(HERE, "tasks"))) if a.tasks == "all" else a.tasks.split(",")
log = open(os.path.join(HERE, "stage-%s.log" % a.label), "a")
lock = threading.Lock()


def worker(arm, slot, jobs):
    while True:
        try:
            task = jobs.get_nowait()
        except queue.Empty:
            return
        r = subprocess.run([sys.executable, os.path.join(HERE, "real.py"), arm, task, "%s-%s-%s" % (a.label, task, arm), "--slot", str(slot)], capture_output=True, text=True)
        line = (r.stdout.strip().split("\n") or [""])[-1] or ("%s %s failed: %s" % (arm, task, r.stderr[-300:]))
        with lock:
            log.write(line + "\n"); log.flush()
            print(line, flush=True)


threads = []
for arm in a.arms:
    jobs = queue.Queue()
    for t in tasks:
        jobs.put(t)
    for slot in range(a.slots):
        th = threading.Thread(target=worker, args=(arm, slot, jobs))
        th.start(); threads.append(th)
for th in threads:
    th.join()
print("spent so far: $%s" % open(os.environ.get("RELAY_LEDGER", os.path.join(HERE, "ledger.txt"))).read().strip())
