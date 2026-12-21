#!/usr/bin/env python3
"""real.py ARM TASK NAME [--slot N] [--prompt TEXT]: one arm on one task with the real model, through relay.py.

ARM: A OMP as it ships · B OMP with read.summarize.enabled false · C ours (bin/quicksilver-C) · D ours with
Read results folded by the relay · E ours with the lean head (bin/quicksilver-E) · F opencode 2.6.6 ·
G ours with a cache mark on the last tool (bin/quicksilver-G) · H the lean head with that mark (bin/quicksilver-H).
C, E, G and H reach the relay through ANTHROPIC_BASE_URL, which ours takes for a gateway. P, Q, R, S and T reach it
as api.anthropic.com itself, through the driver's TLS front (HTTPS_PROXY and a test root): P is C's image, Q is G's,
R is H's, S is G's with the system block split. U and V are G's image with the relay's headfirst layout (U: the
per-directory and per-session lines follow the constant reminders in the first message; V: the constant reminders
enter the system ahead of those lines). W and X are the same two layouts on H's image (the lean head). Y is W with the head's marks asking for one hour; Z is that on G's image through ANTHROPIC_BASE_URL (a head no other arm writes).
S is the built layout on the lean head (bin/quicksilver-S), T the built layout on main's texts (bin/quicksilver-T).
J and K are S with one tool text changed by the relay: J, the file tools say they take a relative path; K, Bash's
description names Read, Grep and Glob for reading, searching and listing. M is another seat's image (bin/quicksilver-M). N is main with the layout and the head's marks at one hour (bin/quicksilver-N).
O is S with Edit's description saying that exact text needs no Read first (the relay's change).
I is S with Bash's description saying that calls in one message run in order (the relay's change).
L is S with one line added to the system text by the relay, as both rivals carry: prefer the file tools to the shell.
0 is main as it stands (bin/quicksilver-main, its commit in bin/quicksilver-main.rev). x is main 61068d4e2 with his two sentences on what to test (bin/quicksilver-c1s). y is C1's ChangeSet deferred with its path words (bin/quicksilver-c1p). z is main for the last comparison (bin/quicksilver-final). d is C1's ChangeSet deferred behind ToolSearch (bin/quicksilver-c1cs). e is R4's shorter Edit receipt (bin/quicksilver-r4e). m is main 9e86ba3a2 (the command sentence reverted, R4's Grep commits), k is m with the command sentence back (bin/quicksilver-M2, -MC). g, f and c are main 9635997c9 with only one part of the Bash mend: the git sentence, the session folder, the command sentence (bin/quicksilver-sgit, -sfolder, -scmd). p is main just before the Bash mend first landed (bin/quicksilver-pre). 4 to 9 are main at the bisect's landing points (bin/quicksilver-b1 to b6, each .rev names its commit). 2 is main before B22's Bash mend (bin/quicksilver-e26), 3 is main of 16:23 (bin/quicksilver-m1). 1 is today's Mercury as installed
(TODAY: its own node and mercury.mjs), reaching the relay as api.anthropic.com through the TLS front.
The run lives in runs/NAME: project (a copy of tasks/TASK/project), cap (every request and answer), out.txt,
diff.patch, result.json. The harness holds a dummy key; only the relay reads the real one.
"""
import argparse, json, os, re, shutil, signal, socket, subprocess, sys, time

HERE = os.path.dirname(os.path.abspath(__file__))
S = os.path.abspath(os.path.join(HERE, "..", "..", ".."))
RIVALS = os.path.join(S, "tmp", "rivals")
WARM = os.path.join(S, "tmp", "R2", "score", "homes")
PY = os.path.join(HERE, "venv", "bin", "python")
MODEL = "claude-opus-5-5"
EFFORT = "high"
DUMMY = "sk-ant-relay-000"
KEYFILE = os.environ.get("RELAY_KEY_FILE", "/private/tmp/mercury-501/-Users-user/27eef23b-a69c-47b1-897b-b3041e364c45/scratchpad/an77fl2jk/secret/anthropic.key")
ARMS = {"x": "ours", "y": "ours", "z": "ours", "d": "ours", "e": "ours", "m": "ours", "k": "ours", "g": "ours", "f": "ours", "c": "ours", "p": "ours", "1": "today", "2": "ours", "3": "ours", "4": "ours", "5": "ours", "6": "ours", "7": "ours", "8": "ours", "9": "ours", "A": "omp", "B": "omp", "C": "ours", "D": "ours", "E": "ours", "F": "opencode", "G": "ours", "H": "ours", "P": "ours", "Q": "ours", "R": "ours", "S": "ours", "T": "ours", "U": "ours", "V": "ours", "W": "ours", "X": "ours", "Y": "ours", "Z": "ours", "J": "ours", "K": "ours", "M": "ours", "N": "ours", "O": "ours", "I": "ours", "L": "ours", "0": "ours"}
BINS = {"x": "quicksilver-c1s", "y": "quicksilver-c1p", "z": "quicksilver-final", "d": "quicksilver-c1cs", "e": "quicksilver-r4e", "m": "quicksilver-M2", "k": "quicksilver-MC", "g": "quicksilver-sgit", "f": "quicksilver-sfolder", "c": "quicksilver-scmd", "p": "quicksilver-pre", "2": "quicksilver-e26", "3": "quicksilver-m1", "4": "quicksilver-b1", "5": "quicksilver-b2", "6": "quicksilver-b3", "7": "quicksilver-b4", "8": "quicksilver-b5", "9": "quicksilver-b6", "E": "quicksilver-E", "G": "quicksilver-G", "H": "quicksilver-H", "Q": "quicksilver-G", "R": "quicksilver-H", "S": "quicksilver-S", "T": "quicksilver-T", "U": "quicksilver-G", "V": "quicksilver-G", "W": "quicksilver-H", "X": "quicksilver-H", "Y": "quicksilver-H", "Z": "quicksilver-G", "J": "quicksilver-S", "K": "quicksilver-S", "M": "quicksilver-M", "N": "quicksilver-N", "O": "quicksilver-S", "I": "quicksilver-S", "L": "quicksilver-S", "0": "quicksilver-main"}
FIRST_PARTY = "PQRSTUVWXYJKMNOIL0123456789pgfcmkedzyx"
TEXTS = {"J": "paths", "K": "steer", "O": "edit", "I": "order", "L": "sysrule"}
HEADFIRST = {"U": "user", "V": "system", "W": "user", "X": "system", "Y": "user-1h", "Z": "user-1h"}
SEED = {"omp": "warm-omp", "ours": "warm-ours", "opencode": "warm-oc2", "today": "warm-today"}
TODAY = "/Users/user/.mercury/runtime/current"

ap = argparse.ArgumentParser()
ap.add_argument("arm"); ap.add_argument("task"); ap.add_argument("name")
ap.add_argument("--slot", default="0"); ap.add_argument("--prompt"); ap.add_argument("--timeout", type=int, default=900)
a = ap.parse_args()
harness = ARMS[a.arm]
run = os.path.join(os.environ.get("REAL_RUNS", os.path.join(HERE, "runs")), a.name)
shutil.rmtree(run, ignore_errors=True)
proj, cap = os.path.join(run, "project"), os.path.join(run, "cap")
os.makedirs(cap)
home = os.path.join(os.environ.get("REAL_HOMES", os.path.join(HERE, "homes")), "%s-%s" % (a.arm, a.slot))
if not os.path.isdir(home):
    os.makedirs(os.path.dirname(home), exist_ok=True)
    subprocess.run(["cp", "-Rc", os.path.join(WARM, SEED[harness]), home], check=True)
task = None
if a.task == "none":
    os.makedirs(proj)
    open(proj + "/README.md", "w").write("# empty\n")
    subprocess.run(["git", "init", "-q", "-b", "main"], cwd=proj, check=True)
    prompt = a.prompt or "Say hello in one word."
else:
    task = json.load(open(os.path.join(HERE, "tasks", a.task, "task.json")))
    subprocess.run(["cp", "-R", os.path.join(HERE, "tasks", a.task, "project"), proj], check=True)
    prompt = a.prompt or task["prompt"]

s = socket.socket(); s.bind(("127.0.0.1", 0)); port = s.getsockname()[1]; s.close()
relay_env = {**os.environ, "RELAY_KEY_FILE": KEYFILE, "RELAY_LEDGER": os.environ.get("RELAY_LEDGER", os.path.join(HERE, "ledger.txt")), "RELAY_CEILING": os.environ.get("RELAY_CEILING", "46"), "RELAY_FOLD": "1" if a.arm == "D" else "0", "RELAY_HEADFIRST": HEADFIRST.get(a.arm, ""), "RELAY_TEXTS": TEXTS.get(a.arm, ""), "RELAY_PROJECT": os.path.realpath(proj)}
relay = subprocess.Popen([sys.executable, HERE + "/relay.py", str(port), cap], env=relay_env, stdout=open(run + "/relay.log", "w"), stderr=subprocess.STDOUT)
for _ in range(100):
    try:
        socket.create_connection(("127.0.0.1", port), 0.2).close(); break
    except OSError:
        time.sleep(0.05)
base = "http://127.0.0.1:%d" % port
env = {"PATH": S + "/drive/fakebin:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin", "HOME": home, "TERM": "xterm-256color", "LANG": "en_US.UTF-8", "ANTHROPIC_API_KEY": DUMMY, "TMPDIR": os.environ.get("TMPDIR", "/tmp")}
if harness == "ours":
    binary = os.path.join(HERE, "bin", BINS.get(a.arm, "quicksilver-C"))
    os.makedirs(home + "/.quicksilver", exist_ok=True)
    json.dump({"engine": {"model": MODEL, "effort": EFFORT}}, open(home + "/.quicksilver/settings.json", "w"))
    known = home + "/.quicksilver/.mercury.json"
    config = json.load(open(known)) if os.path.exists(known) else {}
    config.setdefault("projects", {}).update({k: {"hasTrustDialogAccepted": True, "hasCompletedProjectOnboarding": True} for k in {proj, os.path.realpath(proj)}})
    json.dump(config, open(known, "w"))
    env.update({"QUICKSILVER_MEMORY": "1G", "QUICKSILVER_CONFIG_DIR": home + "/.quicksilver", "MERCURY_LOCAL_PROBE_TARGETS": "none", "ANTHROPIC_BASE_URL": base, "MERCURY_UPDATE_NOTICE": "0"})
    if a.arm in FIRST_PARTY:
        s2 = socket.socket(); s2.bind(("127.0.0.1", 0)); front = s2.getsockname()[1]; s2.close()
        tls = subprocess.Popen([sys.executable, os.path.join(S, "drive", "standin", "tlsfront.py"), str(front), str(port), run + "/tls"], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        for _ in range(100):
            if os.path.exists(run + "/tls/ready"):
                break
            time.sleep(0.1)
        env.pop("ANTHROPIC_BASE_URL")
        env.update({"HTTPS_PROXY": "http://127.0.0.1:%d" % front, "NODE_EXTRA_CA_CERTS": run + "/tls/ca.pem"})
    argv = [binary, "run", prompt, "--sovereign"]
elif harness == "today":
    cfg = home + "/tconfig"
    os.makedirs(cfg, exist_ok=True)
    known = cfg + "/.mercury.json"
    config = json.load(open(known)) if os.path.exists(known) else {}
    config.update({"hasCompletedOnboarding": True, "customApiKeyResponses": {"approved": [DUMMY], "rejected": []}})
    config.setdefault("projects", {}).update({k: {"hasTrustDialogAccepted": True, "hasCompletedProjectOnboarding": True} for k in {proj, os.path.realpath(proj)}})
    json.dump(config, open(known, "w"))
    json.dump({"guardrails": {"sovereignConsentSeen": True}}, open(cfg + "/settings.json", "w"))
    s2 = socket.socket(); s2.bind(("127.0.0.1", 0)); front = s2.getsockname()[1]; s2.close()
    tls = subprocess.Popen([sys.executable, os.path.join(S, "drive", "standin", "tlsfront.py"), str(front), str(port), run + "/tls"], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    for _ in range(100):
        if os.path.exists(run + "/tls/ready"):
            break
        time.sleep(0.1)
    env.update({"MERCURY_CONFIG_DIR": cfg, "HTTPS_PROXY": "http://127.0.0.1:%d" % front, "NODE_EXTRA_CA_CERTS": run + "/tls/ca.pem"})
    argv = [TODAY + "/vendor/node/bin/node", TODAY + "/mercury.mjs", "run", prompt, "--sovereign", "--model", MODEL, "--effort", EFFORT]
elif harness == "opencode":
    binary = os.path.join(RIVALS, "opencode2", "opencode")
    conf = home + "/.config/opencode"
    os.makedirs(conf, exist_ok=True)
    json.dump({"$schema": "https://opencode.ai/config.json", "autoupdate": False, "share": "disabled", "providers": {"anthropic": {"settings": {"baseURL": base + "/v1"}}}}, open(conf + "/opencode.json", "w"))
    env.update({"XDG_CONFIG_HOME": home + "/.config", "XDG_DATA_HOME": home + "/.local/share", "XDG_STATE_HOME": home + "/.local/state", "XDG_CACHE_HOME": home + "/.cache"})
    argv = [binary, "run", "-m", "anthropic/%s#%s" % (MODEL, EFFORT), "--auto", prompt]
else:
    binary = os.path.join(RIVALS, "omp", "bin", "omp")
    conf = home + "/.omp/agent"
    os.makedirs(conf, exist_ok=True)
    open(conf + "/models.yml", "w").write("providers:\n   anthropic:\n      baseUrl: %s\n" % base)
    env.update({"ANTHROPIC_BASE_URL": base, "PI_SKIP_UPDATE_CHECK": "1"})
    subprocess.run([binary, "config", "set", "read.summarize.enabled", "false" if a.arm == "B" else "true"], cwd=proj, env=env, capture_output=True)
    argv = [binary, "-p", "--model", "anthropic/" + MODEL, "--thinking", EFFORT, prompt]
started = time.time()
child = subprocess.Popen(argv, cwd=proj, env=env, stdin=subprocess.DEVNULL, stdout=open(run + "/out.txt", "w"), stderr=subprocess.STDOUT, start_new_session=True)
peak = {"own": 0, "tree": 0}


def sample():
    import threading as _t
    while child.poll() is None:
        rows = subprocess.run(["ps", "-A", "-o", "pid=,pgid=,rss="], capture_output=True, text=True).stdout.split("\n")
        own = tree = 0
        for row in rows:
            f = row.split()
            if len(f) == 3 and f[1] == str(child.pid):
                tree += int(f[2])
                if f[0] == str(child.pid):
                    own = int(f[2])
        peak["own"], peak["tree"] = max(peak["own"], own), max(peak["tree"], tree)
        time.sleep(0.25)


import threading
sampler = threading.Thread(target=sample, daemon=True)
sampler.start()
timed_out = False
try:
    child.wait(timeout=a.timeout)
except subprocess.TimeoutExpired:
    timed_out = True
    os.killpg(child.pid, signal.SIGTERM)
    time.sleep(2)
    try:
        os.killpg(child.pid, signal.SIGKILL)
    except ProcessLookupError:
        pass
    child.wait()
wall = time.time() - started
time.sleep(0.5)
relay.terminate()
if a.arm in FIRST_PARTY:
    tls.terminate()

git = {"PATH": "/usr/bin:/bin", "HOME": HERE}
result = {"arm": a.arm, "harness": harness, "task": a.task, "name": a.name, "wall": wall, "peak_kib": peak, "exit": child.returncode, "timed_out": timed_out, "argv": [x if x != prompt else "PROMPT" for x in argv], "prompt": prompt}
if task:
    subprocess.run(["git", "add", "-A", "-N"], cwd=proj, env=git, capture_output=True)
    changed = [l[3:] for l in subprocess.run(["git", "status", "--porcelain"], cwd=proj, env=git, capture_output=True, text=True).stdout.split("\n") if l.strip()]
    open(run + "/diff.patch", "w").write(subprocess.run(["git", "diff", "HEAD"], cwd=proj, env=git, capture_output=True, text=True).stdout)
    tests = [f for f in task["files"] if not f.startswith("-") and "=" not in f]
    is_test = lambda p: "test" in p.split("/")[-1] or "/tests/" in "/" + p or p.startswith("tests/")
    result["files_changed"] = changed
    result["tests_changed"] = [p for p in changed if is_test(p)]
    if result["tests_changed"] and not task.get("keep_tests"):
        subprocess.run(["git", "checkout", "HEAD", "--"] + [p for p in result["tests_changed"] if os.path.exists(os.path.join(proj, p))], cwd=proj, env=git, capture_output=True)
    tenv = dict(os.environ)
    if task["env"]:
        k, v = task["env"].split("=", 1)
        tenv[k] = v
    r = subprocess.run([PY, "-m", "pytest", "-q", "-p", "no:cacheprovider"] + task["files"], cwd=proj, env=tenv, capture_output=True, text=True)
    failed = set(re.findall(r"^(?:FAILED|SUBFAILED\[[^\]]*\]|ERROR) (\S+)", r.stdout, re.M))
    result["failing"] = sorted(failed - set(task.get("clean_failing") or []))
    result["solved"] = r.returncode in (0, 1) and not result["failing"] and " passed" in r.stdout
    if task.get("check"):
        c = subprocess.run(["/bin/sh", "-c", task["check"]], cwd=proj, env=tenv, capture_output=True, text=True)
        result["check"] = c.returncode == 0
        result["check_tail"] = (c.stdout + c.stderr).strip()[-300:]
        result["solved"] = result["solved"] and result["check"]
    result["tests_tail"] = (r.stdout.strip().split("\n") or [""])[-1][:160]
reqs = [json.load(open(os.path.join(cap, f))) for f in sorted(os.listdir(cap)) if f.startswith("req-")]
posts = [r for r in reqs if r.get("kind") in ("main", "aux")]
total = lambda k: sum((r.get("usage") or {}).get(k) or 0 for r in posts)
result.update({"requests": len([r for r in posts if r["kind"] == "main"]), "aux": len([r for r in posts if r["kind"] == "aux"]), "statuses": sorted({r.get("status") for r in posts if r.get("status") != 200}, key=str), "plain": total("input_tokens"), "written": total("cache_creation_input_tokens"), "read": total("cache_read_input_tokens"), "output": total("output_tokens"), "cost": sum(r.get("cost") or 0 for r in posts)})
json.dump(result, open(run + "/result.json", "w"), indent=1)
print("%s %-10s %-22s %5.0fs exit %s solved %s | req %d+%d | in %d = plain %d + written %d + read %d | out %d | $%.4f %s" % (a.arm, a.task, a.name, wall, child.returncode, result.get("solved"), result["requests"], result["aux"], result["plain"] + result["written"] + result["read"], result["plain"], result["written"], result["read"], result["output"], result["cost"], result["statuses"] or ""))
