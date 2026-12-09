import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { builtDist } from '../../../lib/builtProduct.js'
import { nodeBinPath } from '../../../lib/nodeBin.js'

const terminal = `import fcntl, os, pty, struct, sys, termios
cols, rows = map(int, sys.argv[1:3])
def start():
    fcntl.ioctl(1, termios.TIOCSWINSZ, struct.pack('HHHH', rows, cols, 0, 0))
    os.execv(sys.argv[3], sys.argv[3:])
pid, fd = pty.fork()
if pid == 0: start()
while True:
    try: data = os.read(fd, 65536)
    except OSError: break
    if not data: break
    sys.stdout.buffer.write(data)
os.close(fd)
sys.exit(os.waitstatus_to_exitcode(os.waitpid(pid, 0)[1]))`

export function exerciseCiTerminal(cwd: string, config: string, dist = builtDist()): void {
  if (process.platform === 'win32') return
  const command = ['--target', 'box:proof', '--runtime', 'bare-ssh', '--', '/bin/sh', '-c', 'sleep 1.2; echo ready']
  const env = { PATH: process.env.PATH, HOME: config, MERCURY_CONFIG_DIR: config, MERCURY_CREDENTIAL_STORE: 'file', TERM: 'xterm', NO_COLOR: '1', TMPDIR: process.env.TMPDIR }
  for (const [width, height] of [[120, 40], [60, 20]]) {
    const p = spawnSync('python3', ['-c', terminal, String(width), String(height), nodeBinPath(), dist, 'cloud', 'ci', ...command], { cwd, env, encoding: 'utf8', timeout: 30_000 })
    assert.equal(p.status, 0, p.error?.message ?? p.stderr + p.stdout)
    const out = p.stdout
    assert.match(out, /SENDS · every file of this commit and your changes to tracked files, secrets in them included/)
    assert.match(out, /SEEN BY · whoever runs box:proof can read what is sent and everything that runs there/)
    assert.ok(out.indexOf('BILLS · nothing new') < out.indexOf('connecting…'), 'the price and what leaves come before the connection')
    assert.match(out, /box:proof · connected · runner run-[a-f0-9-]+ · ends by \d\d:\d\d/)
    assert.match(out, /box:proof · commit [a-f0-9]{7} sent with your tracked changes · runs on the machine itself/)
    assert.match(out, /box:proof · running [^\n\u001b]* · 1s/)
    assert.match(out, /│ ready\r?\n/)
    assert.match(out, /passed · 1s/)
    assert.match(out, /Mercury’s folder is removed · the machine stays on/)
    assert.doesNotMatch(out, /\{"runner":/)
  }
  console.log('The built cloud ci shows consent, the live clock, command output, verdict and cleanup at 120×40 and 60×20: PASS')
}
