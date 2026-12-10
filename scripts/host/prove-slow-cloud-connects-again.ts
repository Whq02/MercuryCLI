import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { connect, createServer, type Socket } from 'node:net'
import { join } from 'node:path'
import { openCloudBox } from './cloudBox.ts'

let failures = 0
const check = (label: string, ok: boolean, detail: unknown): void => {
  if (!ok) failures++
  console.log(`  [${ok ? 'PASS' : 'FAIL'}] ${label}${ok ? '' : ` — ${JSON.stringify(detail).slice(0, 1800)}`}`)
}

const box = openCloudBox('cloud connects again', {})
type Drop = 'after its banner' | 'at once'
let drops: (connection: number) => Drop | undefined = () => undefined
let connections = 0
const dropped: Drop[] = []
const open = new Set<Socket>()
const { port: machine, key } = (JSON.parse(readFileSync(join(box.work, 'config', 'host', 'boxes', 'proof.json'), 'utf8')) as { target: { port: number; key: string } }).target
const door = createServer(socket => {
  const drop = drops(++connections)
  if (drop !== undefined) {
    dropped.push(drop)
    return void (drop === 'at once' ? socket.destroy() : socket.end('SSH-2.0-OpenSSH_9.2p1 Debian-2+deb12u3\r\n'))
  }
  const onward = connect(machine, '127.0.0.1')
  for (const end of [socket, onward]) {
    open.add(end)
    end.on('error', () => {}).on('close', () => { open.delete(end); socket.destroy(); onward.destroy() })
  }
  socket.pipe(onward).pipe(socket)
})
await new Promise<void>(listening => door.listen(0, '127.0.0.1', listening))
const port = (door.address() as { port: number }).port

try {
  const config = join(box.work, 'config')
  const runners = (): { status: string; reason?: string }[] => existsSync(join(config, 'host', 'runners')) ? readdirSync(join(config, 'host', 'runners')).filter(name => name.endsWith('.json')).map(name => JSON.parse(readFileSync(join(config, 'host', 'runners', name), 'utf8')) as { status: string; reason?: string }) : []
  const added = await box.mercuryIn(box.work, 'host', 'add', 'flaky', '--ssh', '127.0.0.1', '--port', String(port), '--user', 'ci', '--key', key, '--os', 'linux')
  if (added.status !== 0) throw new Error(`mercury host add through the door failed: ${added.stdout}${added.stderr}`)
  type Run = { code: number | null; said: string; verdict: unknown; connections: number; dropped: Drop[]; seconds: number }
  const ci = async (which: (connection: number) => Drop | undefined): Promise<Run> => {
    drops = which; connections = 0; dropped.length = 0
    const started = Date.now()
    const ran = await box.mercury('cloud', 'ci', '--target', 'box:flaky', '--runtime', 'bare-ssh', '--', 'true')
    drops = () => undefined
    const rows = ran.stdout.split('\n').filter(line => line.startsWith('{')).map(line => JSON.parse(line) as { type: string; code?: number })
    return { code: ran.status, said: ran.stdout.split('\n').filter(line => line.trim() !== '' && !line.startsWith('{')).join('\n') + ran.stderr, verdict: rows.find(row => row.type === 'verdict')?.code, connections, dropped: [...dropped], seconds: Math.round((Date.now() - started) / 1000) }
  }
  const left = async (): Promise<string> => (await box.sh('ls -d /tmp/mercury-run-* 2>/dev/null; true')).trim()

  const calm = await ci(() => undefined)
  const flaky = await ci(connection => connection === 1 ? 'after its banner' : connection === 3 ? 'at once' : undefined)
  check('a machine that closes the first connection of a start after its SSH banner, and closes the first connection of the next step at once, is connected to again each time: the run goes through as on a calm machine, two connections more', calm.code === 0 && calm.verdict === 0 && flaky.code === 0 && flaky.verdict === 0 && JSON.stringify(flaky.dropped) === JSON.stringify(['after its banner', 'at once']) && flaky.connections === calm.connections + 2 && runners().every(runner => runner.status === 'released' && runner.reason === 'completed'), { calm, flaky, runners: runners() })

  const never = await ci(() => 'after its banner')
  check('a machine that closes every connection is tried for about twenty seconds and then told as not answering, with nothing started and no runner kept', never.code === 1 && never.seconds >= 18 && never.seconds <= 40 && never.connections >= 5 && never.connections <= 12 && never.said.startsWith(`box:flaky · no answer from 127.0.0.1 port ${port} · the connection to the machine was lost, and ssh gave no reason · nothing was started`) && runners().length === 2, { never, runners: runners().length })

  await box.sh(`set -eu; touch "$HOME/cut-the-session"; printf '%s\\n' 'case "$BASH_EXECUTION_STRING" in *"mkdir '"'"'/tmp/mercury-run-"*) if [ -e "$HOME/cut-the-session" ]; then rm "$HOME/cut-the-session"; kill -9 "$PPID"; exit 1; fi ;; esac' > "$HOME/.bashrc"`)
  const cut = await ci(() => undefined)
  check('a session that had started and was then lost is not run again: the step that makes the runner\'s folder is sent once, the start fails in ssh\'s words, and the machine holds no folder of it', cut.code === 1 && cut.connections === 3 && cut.said.includes('Connection to 127.0.0.1 closed by remote host') && await left() === '' && !(await box.sh('ls -A "$HOME"')).includes('cut-the-session'), { cut, left: await left() })

  drops = () => undefined
  const own = await box.mercury('cloud', 'ci', '--target', 'box:flaky', '--runtime', 'bare-ssh', '--', 'sh', '-c', 'echo ran >> "$HOME/ran"; exit 255')
  const ranTimes = (await box.sh('wc -l < "$HOME/ran"')).trim()
  check('a command of the person\'s own that exits 255 and says nothing is run once: only the two steps that open a runner are tried again, and there the folder step refuses a second run', own.status === 1 && ranTimes === '1' && own.stdout.includes('"type":"verdict","shard":0,"code":255'), { code: own.status, ranTimes, out: own.stdout.slice(-600) })

  await box.sh('mv "$HOME/.ssh/authorized_keys" "$HOME/.ssh/held"')
  const refused = await ci(() => undefined)
  await box.sh('mv "$HOME/.ssh/held" "$HOME/.ssh/authorized_keys"')
  check('a machine that refuses the key is asked once', refused.code === 1 && refused.connections === 1 && refused.seconds < 10 && refused.said.includes('could not sign in'), { refused })
} finally {
  for (const socket of open) socket.destroy()
  door.close()
  await box.close()
}

console.log(failures === 0 ? '✅ cloud connects again: a connection ssh could not make is tried again for a bounded time while a runner is opened, and a session that had started is never run twice' : `❌ cloud connects again: ${failures} check(s) failed`)
process.exit(failures === 0 ? 0 : 1)
