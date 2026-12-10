import { execFileSync } from 'node:child_process'
import { readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { join } from 'node:path'
import { anthropicReply, openCloudBox } from './cloudBox.ts'

const MODEL = 'claude-opus-4-8'
const BANNER = 'Welcome to the proof machine.\nIf authentication fails, try again after a few seconds. Have fun!\n'

let failures = 0
const check = (label: string, ok: boolean, detail: unknown): void => {
  if (!ok) failures++
  console.log(`  [${ok ? 'PASS' : 'FAIL'}] ${label}${ok ? '' : ` — ${JSON.stringify(detail).slice(0, 2200)}`}`)
}
type Row = { type: string; words?: string; stream?: string; text?: string; code?: number }
const rowsOf = (out: string): Row[] => out.split('\n').filter(line => line.startsWith('{')).map(line => JSON.parse(line) as Row)

const provider = createServer((request, response) => {
  const chunks: Buffer[] = []
  request.on('data', chunk => chunks.push(chunk))
  request.on('end', () => {
    if (!(request.url ?? '').startsWith('/v1/messages')) return void response.writeHead(200, { 'content-type': 'application/json' }).end('{}')
    const asked = JSON.parse(Buffer.concat(chunks).toString('utf8')) as { model: string; stream?: boolean }
    anthropicReply(response, asked.stream === true, { model: asked.model, usage: { input_tokens: 1200, output_tokens: 30 } })
  })
})
await new Promise<void>(listening => provider.listen(0, '127.0.0.1', listening))

const box = openCloudBox('cloud ssh quiet', { ANTHROPIC_API_KEY: 'proof-key', ANTHROPIC_BASE_URL: `http://127.0.0.1:${(provider.address() as { port: number }).port}` })
try {
  const repo = join(box.work, 'repo'), config = join(box.work, 'config'), known = join(config, 'host', 'known_hosts')
  const { port } = (JSON.parse(readFileSync(join(config, 'host', 'boxes', 'proof.json'), 'utf8')) as { target: { port: number } }).target
  const sshd = (line: string): void => {
    execFileSync('docker', ['exec', box.container, 'sh', '-c', `echo '${line}' >> /etc/ssh/sshd_config && kill -HUP 1`])
    execFileSync('docker', ['exec', box.container, 'timeout', '20', 'sh', '-c', 'until ssh-keyscan -T 1 -t ed25519 localhost >/dev/null 2>&1; do sleep 0.1; done'])
  }
  execFileSync('docker', ['exec', box.container, 'sh', '-c', `printf '%s' '${BANNER.replaceAll('\n', '\\n')}' | sed 's/\\\\n/\\n/g' > /etc/ssh/proof-banner`])
  sshd('Banner /etc/ssh/proof-banner')
  const ci = (...command: string[]) => box.mercury('cloud', 'ci', '--target', 'box:proof', ...command)
  const clean = (text: string): boolean => !text.includes('Welcome to the proof machine') && !text.includes('Have fun') && !text.includes('Permanently added')

  rmSync(known)
  const spoke = await ci('--runtime', 'bare-ssh', '--', 'sh', '-c', 'echo to-stdout; echo to-stderr >&2')
  const logs = rowsOf(spoke.stdout).filter(row => row.type === 'log')
  check('on a machine whose sshd shows a banner, reached with no saved host key, a command\'s log holds the command\'s own two lines and nothing ssh wrote, and the first-connection fact is still told', spoke.status === 0 && JSON.stringify(logs.map(row => [row.stream, row.text])) === JSON.stringify([['stdout', 'to-stdout\n'], ['stderr', 'to-stderr\n']]) && clean(spoke.stdout + spoke.stderr) && spoke.stdout.includes('"hostKeySaved":{"host":"127.0.0.1"'), { code: spoke.status, out: spoke.stdout, err: spoke.stderr })

  writeFileSync(join(repo, 'Dockerfile'), 'FROM scratch\n')
  execFileSync('git', ['add', 'Dockerfile'], { cwd: repo })
  execFileSync('git', ['commit', '-qm', 'a Dockerfile'], { cwd: repo })
  const needs = await ci('--', 'true')
  check('a step that fails there is told in the machine\'s words alone', needs.status === 1 && rowsOf(needs.stdout).find(row => row.type === 'failed')?.words === 'ssh exited 1: Install Docker on the runner for this Dockerfile or explicitly choose --runtime bare-ssh' && clean(needs.stdout + needs.stderr), { out: needs.stdout })

  await box.sh('mv "$HOME/.ssh/authorized_keys" "$HOME/.ssh/held"')
  const denied = await ci('--runtime', 'bare-ssh', '--', 'true')
  await box.sh('mv "$HOME/.ssh/held" "$HOME/.ssh/authorized_keys"')
  check('a refused key is still told in words', denied.status === 1 && denied.stdout.includes('\nbox:proof · could not sign in · Permission denied (publickey) · nothing was started\n') && clean(denied.stdout), { out: denied.stdout })

  const lost = await ci('--runtime', 'bare-ssh', '--', 'sh', '-c', 'echo started; for p in $(pgrep -u "$(id -u)" sshd); do kill -STOP "$p"; done; sleep 55; echo recovered')
  const lostRows = rowsOf(lost.stdout)
  const lostLogs = lostRows.filter(row => row.type === 'log').map(row => row.text)
  const lostReconnecting = lostRows.filter(row => row.type === 'reconnecting')
  await box.sh('pkill -CONT -u "$(id -u)" sshd; true')
  check('a command whose connection stops answering, where ssh itself ends with exit 255 and no word, reports the lost connection in its reconnecting row, reconnects, and finishes with the command\'s own verdict', lost.status === 0 && lostReconnecting.some(row => row.words === 'the connection to the machine was lost, and ssh gave no reason') && lostLogs.join('') === 'started\nrecovered\n' && lostRows.find(row => row.type === 'verdict')?.code === 0, { code: lost.status, lostLogs, lostReconnecting, out: lost.stdout.slice(-900), err: lost.stderr.slice(-300) })

  sshd('AllowStreamLocalForwarding no')
  const agent = await box.mercury('cloud', 'agent', '--target', 'box:proof', '--model-budget', '1', '--model', MODEL, '--max-seconds', '600', '--', 'Say the word.')
  check('a machine that refuses the model relay\'s socket forward is still told in Mercury\'s sentence', agent.status === 1 && rowsOf(agent.stdout).find(row => row.type === 'failed')?.words === 'The runner’s SSH server refused the model relay’s socket forward. Allow it there (AllowStreamLocalForwarding yes in sshd_config), or use another machine.', { code: agent.status, out: agent.stdout.slice(-900), err: agent.stderr.slice(-300) })
} finally {
  provider.closeAllConnections()
  provider.close()
  await box.close()
}

console.log(failures === 0 ? '✅ cloud ssh quiet: a machine\'s banner and ssh\'s own warnings stay out of a runner\'s log and out of Mercury\'s words, and what ends a connection is still told' : `❌ cloud ssh quiet: ${failures} check(s) failed`)
process.exit(failures === 0 ? 0 : 1)
