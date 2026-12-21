#!/usr/bin/env python3
"""run.py HARNESS SCRIPT NAME [--prompt TEXT] [--bin PATH] [--keep]: one harness, one scripted task, on the stand-in.

HARNESS: ours | opencode | omp. SCRIPT: fix | ten | hello (standin.py). The run lives in runs/NAME:
project (a fresh git project with one failing test), home (the harness's own HOME), cap (every request), out.txt.
Prints wall time, exit code, peak resident memory of the process tree's root, and the request count.
"""
import argparse, json, os, resource, shutil, socket, subprocess, sys, time

HERE = os.path.dirname(os.path.abspath(__file__))
S = "/Volumes/BIWIN/quicksilver-scratch"
RIVALS = os.path.join(S, "tmp", "rivals")
PROMPTS = {
    "fix": "The test suite in this project fails. Find the cause, fix it, and run the tests to confirm.",
    "ten": "Run the ten steps.",
    "hello": "Say hello.",
    "edits": "Make the four edits.",
    "long": "Three tests fail in this project. Find each cause, fix it, and run the tests until they pass.",
}
MODEL = os.environ.get("STANDIN_MODEL", "claude-sonnet-4-6")
KEY = "sk-ant-loop-000"

ap = argparse.ArgumentParser()
ap.add_argument("harness"); ap.add_argument("script"); ap.add_argument("name")
ap.add_argument("--prompt"); ap.add_argument("--bin"); ap.add_argument("--timeout", type=int, default=180)
ap.add_argument("--home", help="keep and reuse this HOME (a second run in it is a warm one)")
a = ap.parse_args()
run = os.path.join(HERE, "runs", a.name)
shutil.rmtree(run, ignore_errors=True)
proj, home, cap = (os.path.join(run, d) for d in ("project", "home", "cap"))
if a.home:
    home = os.path.join(HERE, "homes", a.home)
for d in (proj, home, cap):
    os.makedirs(d, exist_ok=True)
if a.script == "long":
    sys.path.insert(0, HERE)
    import fixture
    fixture.make(proj)
    open(proj + "/.gitignore", "w").write("__pycache__/\n")
else:
    open(proj + "/calc.py", "w").write("def add(a, b):\n    return a - b\n\n\ndef mul(a, b):\n    return a * b\n")
    open(proj + "/test_calc.py", "w").write("import unittest\n\nimport calc\n\n\nclass CalcTest(unittest.TestCase):\n    def test_add(self):\n        self.assertEqual(calc.add(2, 3), 5)\n\n    def test_add_negative(self):\n        self.assertEqual(calc.add(-2, -3), -5)\n\n    def test_mul(self):\n        self.assertEqual(calc.mul(2, 3), 6)\n\n\nif __name__ == \"__main__\":\n    unittest.main()\n")
    open(proj + "/README.md", "w").write("# calc\n\nTwo functions and their tests. Run `python3 -m unittest`.\n")
git = {"GIT_AUTHOR_NAME": "score", "GIT_AUTHOR_EMAIL": "score@example.invalid", "GIT_COMMITTER_NAME": "score", "GIT_COMMITTER_EMAIL": "score@example.invalid", "PATH": "/usr/bin:/bin", "HOME": home}
for cmd in (["git", "init", "-q", "-b", "main"], ["git", "add", "."], ["git", "commit", "-q", "-m", "calc and its tests"]):
    subprocess.run(cmd, cwd=proj, env=git, check=True)
s = socket.socket(); s.bind(("127.0.0.1", 0)); port = s.getsockname()[1]; s.close()
stand = subprocess.Popen([sys.executable, HERE + "/standin.py", str(port), cap, proj, a.script], env={**os.environ, "STANDIN_HARNESS": a.harness, "STANDIN_MODEL": MODEL}, stdout=open(run + "/standin.log", "w"), stderr=subprocess.STDOUT)
for _ in range(100):
    try:
        socket.create_connection(("127.0.0.1", port), 0.2).close(); break
    except OSError:
        time.sleep(0.05)
prompt = a.prompt or PROMPTS[a.script]
env = {"PATH": S + "/drive/fakebin:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin", "HOME": home, "TERM": "xterm-256color", "LANG": "en_US.UTF-8", "ANTHROPIC_API_KEY": KEY, "TMPDIR": os.environ.get("TMPDIR", "/tmp")}
base = "http://127.0.0.1:%d" % port
if a.harness == "ours":
    binary = a.bin or os.path.join(HERE, "bin", "quicksilver")
    os.makedirs(home + "/.quicksilver", exist_ok=True)
    json.dump({"engine": {"model": MODEL}}, open(home + "/.quicksilver/settings.json", "w"))
    known = home + "/.quicksilver/.mercury.json"
    config = json.load(open(known)) if os.path.exists(known) else {}
    config.setdefault("projects", {}).update({k: {"hasTrustDialogAccepted": True, "hasCompletedProjectOnboarding": True} for k in {proj, os.path.realpath(proj)}})
    json.dump(config, open(known, "w"))
    env.update({"QUICKSILVER_MEMORY": "1G", "MERCURY_LOCAL_PROBE_TARGETS": "none", "ANTHROPIC_BASE_URL": base, "MERCURY_UPDATE_NOTICE": "0"})
    argv = [binary, "run", prompt, "--sovereign"]
elif a.harness in ("opencode", "opencode1"):
    old = a.harness == "opencode1"
    binary = a.bin or (os.path.join(RIVALS, "opencode", "node_modules", ".bin", "opencode") if old else os.path.join(RIVALS, "opencode2", "opencode"))
    conf = home + "/.config/opencode"
    os.makedirs(conf, exist_ok=True)
    config = {"$schema": "https://opencode.ai/config.json", "autoupdate": False, "share": "disabled"}
    if old:
        config["provider"] = {"anthropic": {"options": {"baseURL": base + "/v1"}}}
    else:
        config["providers"] = {"anthropic": {"settings": {"baseURL": base + "/v1"}}}
    json.dump(config, open(conf + "/opencode.json", "w"))
    env.update({"XDG_CONFIG_HOME": home + "/.config", "XDG_DATA_HOME": home + "/.local/share", "XDG_STATE_HOME": home + "/.local/state", "XDG_CACHE_HOME": home + "/.cache"})
    argv = [binary, "run", "-m", "anthropic/" + MODEL] + ([] if old else ["--auto"]) + [prompt]
elif a.harness == "omp":
    binary = a.bin or os.path.join(RIVALS, "omp", "bin", "omp")
    conf = home + "/.omp/agent"
    os.makedirs(conf, exist_ok=True)
    open(conf + "/models.yml", "w").write("providers:\n   anthropic:\n      baseUrl: %s\n" % base)
    env.update({"ANTHROPIC_BASE_URL": base, "PI_SKIP_UPDATE_CHECK": "1"})
    argv = [binary, "-p", "--model", "anthropic/" + MODEL, prompt]
elif a.harness == "today":
    conf = home + "/tconfig"
    os.makedirs(conf, exist_ok=True)
    trust = {k: {"hasTrustDialogAccepted": True, "hasCompletedProjectOnboarding": True} for k in {proj, os.path.realpath(proj)}}
    json.dump({"hasCompletedOnboarding": True, "customApiKeyResponses": {"approved": [KEY], "rejected": []}, "switchboardCapacity": {"askedAt": 0, "allowed": True, "recommendedSeats": 5}, "projects": trust}, open(conf + "/.mercury.json", "w"))
    json.dump({"guardrails": {"sovereignConsentSeen": True}}, open(conf + "/settings.json", "w"))
    env.update({"MERCURY_CONFIG_DIR": conf, "MERCURY_LOCAL_PROBE_TARGETS": "none", "ANTHROPIC_BASE_URL": base, "MERCURY_UPDATE_NOTICE": "0"})
    today = os.path.expanduser("~/.mercury/runtime/current")
    argv = [today + "/vendor/node/bin/node", today + "/mercury.mjs", "run", prompt, "--model", MODEL, "--sovereign"]
else:
    sys.exit("harness: ours | today | opencode (2.x) | opencode1 (1.19.6) | omp")
started = time.time()
child = subprocess.Popen(argv, cwd=proj, env=env, stdin=subprocess.DEVNULL, stdout=open(run + "/out.txt", "w"), stderr=subprocess.STDOUT)
try:
    _, status, usage = os.wait4(child.pid, 0)
    child.returncode = os.waitstatus_to_exitcode(status)
    rss = usage.ru_maxrss
except ChildProcessError:
    rss = 0
wall = time.time() - started
time.sleep(0.3)
stand.terminate()
reqs = sorted(f for f in os.listdir(cap) if f.startswith("req-"))
kinds = [json.load(open(os.path.join(cap, f))).get("kind", "get") for f in reqs]
json.dump({"harness": a.harness, "script": a.script, "wall": wall, "exit": child.returncode, "rss": rss, "requests": kinds, "argv": argv, "port": port, "started": started}, open(run + "/run.json", "w"), indent=1)
print("%s %s: %.2fs exit %s rss %.0f MB requests %s" % (a.harness, a.script, wall, child.returncode, rss / 1048576 if sys.platform == "darwin" else rss / 1024, kinds))
print(open(run + "/out.txt", errors="replace").read()[-600:])
