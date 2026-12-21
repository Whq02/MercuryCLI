#!/usr/bin/env python3
"""roads.py NAME MODEL ENV=VALUE... -- PROMPT: one headless run of the stand-in build on one road; the stand-in's log is out/NAME."""
import json, os, shutil, subprocess, sys, time, socket
HERE = os.path.dirname(os.path.abspath(__file__))
W = os.environ['QK_WORKTREE']  # the worktree that holds .mercury/bin/quicksilver-standin (drive/standin/loopbuild.sh)
BIN = W + '/.mercury/bin/quicksilver-standin'
PORT = int(open(BIN + '.port').read())
STAND = '/Volumes/BIWIN/quicksilver-scratch/drive/standin/standin.py'
args = sys.argv[1:]
cut = args.index('--')
name, model, envs, prompt = args[0], args[1], args[2:cut], ' '.join(args[cut + 1:])
run = os.path.join(HERE, 'runs', name)
shutil.rmtree(run, ignore_errors=True)
proj, home, out = (os.path.join(run, d) for d in ('project', 'home', 'standin-cache'))
home = os.path.join(HERE, 'home')
for d in (proj, home, out): os.makedirs(d, exist_ok=True)
open(proj + '/calc.py', 'w').write('def add(a, b):\n    return a - b\n\n\ndef mul(a, b):\n    return a * b\n')
open(proj + '/test_calc.py', 'w').write('import unittest\n\nimport calc\n\n\nclass CalcTest(unittest.TestCase):\n    def test_add(self):\n        self.assertEqual(calc.add(2, 3), 5)\n')
git = {'GIT_AUTHOR_NAME': 'score', 'GIT_AUTHOR_EMAIL': 'score@example.invalid', 'GIT_COMMITTER_NAME': 'score', 'GIT_COMMITTER_EMAIL': 'score@example.invalid', 'PATH': '/usr/bin:/bin', 'HOME': home}
for cmd in (['git', 'init', '-q', '-b', 'main'], ['git', 'add', '.'], ['git', 'commit', '-q', '-m', 'calc and its tests']):
    subprocess.run(cmd, cwd=proj, env=git, check=True)
stand = subprocess.Popen([sys.executable, STAND, str(PORT), run + '/standin.jsonl'], env={**os.environ, 'STANDIN_MODELS': os.environ.get('STANDIN_MODELS', model)}, stdout=open(run + '/standin.out', 'w'), stderr=subprocess.STDOUT)
for _ in range(100):
    try: socket.create_connection(('127.0.0.1', PORT), 0.2).close(); break
    except OSError: time.sleep(0.05)
env = {'PATH': '/Volumes/BIWIN/quicksilver-scratch/drive/fakebin:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin', 'HOME': home, 'TERM': 'xterm-256color', 'LANG': 'en_US.UTF-8', 'TMPDIR': os.environ.get('TMPDIR', '/tmp'),
       'QUICKSILVER_MEMORY': '1G', 'MERCURY_LOCAL_PROBE_TARGETS': 'none', 'MERCURY_UPDATE_NOTICE': '0'}
for e in envs:
    k, _, v = e.partition('='); env[k] = v
os.makedirs(home + '/.quicksilver', exist_ok=True)
json.dump({'engine': {'model': model}}, open(home + '/.quicksilver/settings.json', 'w'))
known = home + '/.quicksilver/.mercury.json'
config = json.load(open(known)) if os.path.exists(known) else {}
config.setdefault('projects', {}).update({k: {'hasTrustDialogAccepted': True, 'hasCompletedProjectOnboarding': True} for k in {proj, os.path.realpath(proj)}})
json.dump(config, open(known, 'w'))
t = time.time()
try:
    code = subprocess.run([BIN, 'run', prompt, '--sovereign'], cwd=proj, env=env, stdin=subprocess.DEVNULL, stdout=open(run + '/out.txt', 'w'), stderr=subprocess.STDOUT, timeout=int(os.environ.get('RUN_TIMEOUT', '90'))).returncode
except subprocess.TimeoutExpired:
    code = 'timeout'
time.sleep(0.3)
stand.terminate()
rows = [json.loads(l) for l in open(out + '/log.jsonl')] if os.path.exists(out + '/log.jsonl') else []
print(name, 'exit', code, '%.1fs' % (time.time() - t), 'requests', [(r.get('host'), (r.get('path') or '')[:60]) for r in rows][:8])
print(open(run + '/out.txt').read()[-300:])
