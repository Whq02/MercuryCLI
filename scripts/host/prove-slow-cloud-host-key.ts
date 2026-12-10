import { execFileSync } from 'node:child_process'
import { existsSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { openCloudBox } from './cloudBox.ts'

let failures = 0
const check = (label: string, ok: boolean, detail: unknown): void => {
  if (!ok) failures++
  console.log(`  [${ok ? 'PASS' : 'FAIL'}] ${label}${ok ? '' : ` — ${JSON.stringify(detail).slice(0, 1500)}`}`)
}

const box = openCloudBox('cloud host key', {})
try {
  const repo = join(box.work, 'repo'), config = join(box.work, 'config'), known = join(config, 'host', 'known_hosts')
  const { port, key } = (JSON.parse(readFileSync(join(config, 'host', 'boxes', 'proof.json'), 'utf8')) as { target: { port: number; key: string } }).target
  const lines = (said: string): string[] => said.split(/\r?\n/).filter(line => line.trim() !== '' && !line.startsWith('{'))
  const sent = async (): Promise<string> => `ED25519 ${/SHA256:\S+/.exec(await box.sh('ssh-keygen -lf /etc/ssh/ssh_host_ed25519_key.pub'))![0]}`
  const add = (name: string) => box.mercuryIn(box.work, 'host', 'add', name, '--ssh', '127.0.0.1', '--port', String(port), '--user', 'ci', '--key', key, '--os', 'linux')
  const ci = () => box.mercury('cloud', 'ci', '--target', 'box:proof', '--runtime', 'bare-ssh', '--', 'true')
  const lease = (ran: { stdout: string }): { hostKeySaved?: unknown } | undefined => ran.stdout.split('\n').filter(line => line.startsWith('{')).map(line => JSON.parse(line) as { type: string; hostKeySaved?: unknown }).find(row => row.type === 'lease')
  const runners = (): number => existsSync(join(config, 'host', 'runners')) ? readdirSync(join(config, 'host', 'runners')).filter(name => name.endsWith('.json')).length : 0
  const newHostKey = (): void => {
    execFileSync('docker', ['exec', box.container, 'sh', '-c', 'rm -f /etc/ssh/ssh_host_* && ssh-keygen -A >/dev/null && kill -HUP 1'])
    execFileSync('docker', ['exec', box.container, 'timeout', '20', 'sh', '-c', 'until ssh-keyscan -T 1 -t ed25519 localhost >/dev/null 2>&1; do sleep 0.1; done'])
  }
  const first = await sent()

  rmSync(known)
  const added = await add('second')
  const addedAgain = await add('third')
  check('mercury host add at an address Mercury has no key for says it is the first connection and names the key it saved; a second add at that address does not', added.status === 0 && JSON.stringify(lines(added.stdout)) === JSON.stringify(['Saved computer second', `First connection to 127.0.0.1 port ${port} · its host key is saved · ${first}`]) && JSON.stringify(lines(addedAgain.stdout)) === JSON.stringify(['Saved computer third']), { added: added.stdout + added.stderr, addedAgain: addedAgain.stdout + addedAgain.stderr, first })

  rmSync(known)
  const started = await ci()
  const startedAgain = await ci()
  check('a cloud start at an address Mercury has no key for carries the saved key in its lease row, and the next start carries none', started.status === 0 && JSON.stringify(lease(started)?.hostKeySaved) === JSON.stringify({ host: '127.0.0.1', port, key: first }) && startedAgain.status === 0 && lease(startedAgain) !== undefined && lease(startedAgain)!.hostKeySaved === undefined, { started: started.stdout.slice(0, 500), again: startedAgain.stdout.slice(0, 300), first })

  rmSync(known)
  const read = (await box.atTerminal(repo, '', 'cloud', 'ci', '--target', 'box:proof', '--runtime', 'bare-ssh', '--', 'true')).stdout
  const line = `box:proof · first connection to 127.0.0.1 port ${port} · its host key is saved · ${first}`
  check('at a terminal that is one line before the connected line', read.includes(line) && read.indexOf(line) < read.indexOf('box:proof · connected'), { read: read.slice(0, 1200) })

  newHostKey()
  const second = await sent()
  const before = { runners: runners(), known: readFileSync(known, 'utf8') }
  const changed = await ci()
  const forget = `ssh-keygen -R '[127.0.0.1]:${port}' -f '${known}'`
  check('after the machine\'s host key changes a start is refused in Mercury\'s words, naming the key now sent and the command that forgets the old one, with nothing started, no runner kept and the saved key untouched', second !== first && changed.status === 1 && JSON.stringify(lines(changed.stdout)) === JSON.stringify([`box:proof · its host key has changed · it now sends ${second} · nothing was started`, `If you rebuilt the machine, that is why: forget its old key with ${forget} and start again. If you did not, something may sit between this computer and it.`]) && runners() === before.runners && readFileSync(known, 'utf8') === before.known, { said: changed.stdout, err: changed.stderr.slice(-300), second, runners: runners() - before.runners })
  const refusedAdd = await add('fourth')
  check('mercury host add at that address is refused the same way and saves nothing', refusedAdd.status === 1 && lines(refusedAdd.stdout)[0] === `fourth · its host key has changed · it now sends ${second} · nothing was saved` && !existsSync(join(config, 'host', 'boxes', 'fourth.json')), { said: refusedAdd.stdout + refusedAdd.stderr })

  execFileSync('sh', ['-c', forget], { stdio: 'ignore' })
  const afterForgetting = await ci()
  check('the command it names works: after it the next start connects and saves the new key', afterForgetting.status === 0 && JSON.stringify(lease(afterForgetting)?.hostKeySaved) === JSON.stringify({ host: '127.0.0.1', port, key: second }), { out: (afterForgetting.stdout + afterForgetting.stderr).slice(0, 600) })
} finally {
  await box.close()
}

console.log(failures === 0 ? '✅ cloud host key: the first connection to a machine names the key it saved, and a changed key stops a start in Mercury\'s own words with the way out' : `❌ cloud host key: ${failures} check(s) failed`)
process.exit(failures === 0 ? 0 : 1)
