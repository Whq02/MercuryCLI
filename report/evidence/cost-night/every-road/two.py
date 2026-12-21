#!/usr/bin/env python3
"""two.py NAME MODEL ENV=VALUE... : two headless runs in two folders against one stand-in; prints what the stand-in's cache read and wrote for each request."""
import json, os, shutil, subprocess, sys, time, socket
HERE = os.path.dirname(os.path.abspath(__file__))
W = os.environ['QK_WORKTREE']
BIN = W + '/.mercury/bin/quicksilver-standin'
PORT = int(open(BIN + '.port').read())
STAND = '/Volumes/BIWIN/quicksilver-scratch/drive/standin/standin.py'
name, model, envs = sys.argv[1], sys.argv[2], sys.argv[3:]
run = os.path.join(HERE, 'runs', name)
shutil.rmtree(run, ignore_errors=True)
home = os.path.join(HERE, 'home'); out = run + '/standin-cache'
os.makedirs(out, exist_ok=True); os.makedirs(home + '/.quicksilver', exist_ok=True)
stand = subprocess.Popen([sys.executable, STAND, str(PORT), run + '/standin.jsonl'], env={**os.environ, 'STANDIN_MODELS': os.environ.get('STANDIN_MODELS', model)}, stdout=open(run + '/standin.out', 'w'), stderr=subprocess.STDOUT)
for _ in range(100):
    try: socket.create_connection(('127.0.0.1', PORT), 0.2).close(); break
    except OSError: time.sleep(0.05)
env = {'PATH': '/Volumes/BIWIN/quicksilver-scratch/drive/fakebin:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin', 'HOME': home, 'TERM': 'xterm-256color', 'LANG': 'en_US.UTF-8', 'TMPDIR': os.environ.get('TMPDIR', '/tmp'), 'QUICKSILVER_MEMORY': '1G', 'MERCURY_LOCAL_PROBE_TARGETS': 'none', 'MERCURY_UPDATE_NOTICE': '0'}
for e in envs:
    k, _, v = e.partition('='); env[k] = v
json.dump({'engine': {'model': model}}, open(home + '/.quicksilver/settings.json', 'w'))
git = {'GIT_AUTHOR_NAME': 'score', 'GIT_AUTHOR_EMAIL': 'score@example.invalid', 'GIT_COMMITTER_NAME': 'score', 'GIT_COMMITTER_EMAIL': 'score@example.invalid', 'PATH': '/usr/bin:/bin', 'HOME': home}
known = home + '/.quicksilver/.mercury.json'
for folder in ('one', 'two'):
    proj = os.path.join(run, folder)
    os.makedirs(proj)
    open(proj + '/calc.py', 'w').write('def add(a, b):\n    return a - b\n')
    open(proj + '/test_calc.py', 'w').write('import calc\n\n\ndef test_add():\n    assert calc.add(2, 3) == 5\n')
    for cmd in (['git', 'init', '-q', '-b', 'main'], ['git', 'add', '.'], ['git', 'commit', '-q', '-m', 'calc']):
        subprocess.run(cmd, cwd=proj, env=git, check=True)
    config = json.load(open(known)) if os.path.exists(known) else {}
    config.setdefault('projects', {}).update({k: {'hasTrustDialogAccepted': True, 'hasCompletedProjectOnboarding': True} for k in {proj, os.path.realpath(proj)}})
    json.dump(config, open(known, 'w'))
    subprocess.run([BIN, 'run', 'Say hello.', '--sovereign'], cwd=proj, env=env, stdin=subprocess.DEVNULL, stdout=open(run + '/out-%s.txt' % folder, 'w'), stderr=subprocess.STDOUT, timeout=90)
time.sleep(0.3); stand.terminate()
for r in (json.loads(l) for l in open(out + '/log.jsonl')):
    print(name, 'request', r['n'], 'input', r['input'], 'read', r['read'], 'written', r['written'], 'key', (r.get('key') or '')[:30])
