import { execFileSync } from 'node:child_process'
import { mkdirSync, rmSync, statSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { anthropicReply, holdOpen, openCloudBox, proofMark, rowsOf, until } from './cloudBox.ts'

const MODEL = 'claude-opus-4-8'

let failures = 0
const check = (label: string, ok: boolean, detail: unknown): void => {
  if (!ok) failures++
  console.log(`  [${ok ? 'PASS' : 'FAIL'}] ${label}${ok ? '' : ` — ${JSON.stringify(detail).slice(0, 1500)}`}`)
}

const provider = createServer((request, response) => {
  request.resume().on('end', () => {
    if (!(request.url ?? '').startsWith('/v1/messages')) return void response.writeHead(200, { 'content-type': 'application/json' }).end('{}')
    anthropicReply(response, true, { model: MODEL, usage: { input_tokens: 1200, output_tokens: 30 }, shell: holdOpen(proofMark('never')) })
  })
})
await new Promise<void>(listening => provider.listen(0, '127.0.0.1', listening))
const later = createServer((_request, response) => void response.end(JSON.stringify({ later: 'a local service of this computer' })))

const box = openCloudBox('cloud agent killed', { ANTHROPIC_API_KEY: 'proof-key-agent-killed-not-a-real-key', ANTHROPIC_BASE_URL: `http://127.0.0.1:${(provider.address() as { port: number }).port}` })
let folder: string | undefined
try {
  const run = box.agent(['--model-budget', '20', '--model', MODEL], 'Wait.')
  const runner = await run.runner()
  await until('the agent to wait in its shell', () => rowsOf(run, 'agent').some(row => (row.row as { type?: string } | undefined)?.type === 'tool_call'))
  const mine = (): string[] => execFileSync('ps', ['-axww', '-o', 'command='], { encoding: 'utf8' }).split('\n').filter(command => command.includes(runner))
  const local = mine().flatMap(command => / -R \S+\/relay\.sock:(\S+) /.exec(command)?.[1] ?? [])[0]
  folder = local?.endsWith('/relay.sock') ? dirname(local) : undefined
  const [alive] = await box.asRunner(runner, ['not a model call'])
  check('while the agent runs, ssh forwards the machine’s socket to a socket on this computer, in a folder only this user can enter, and the machine reaches the relay through it', folder !== undefined && (statSync(folder).mode & 0o777) === 0o700 && statSync(local!).isSocket() && alive?.status === 400, { local, mode: folder && (statSync(folder).mode & 0o777).toString(8), status: alive?.status, text: alive?.text.slice(0, 200) })

  await box.sh('pkill -STOP -f "[m]ercury\\.mjs run"')
  process.kill(run.pid, 'SIGKILL')
  const ended = await run.ended
  await until('the killed agent’s children to end', () => mine().length === 0, 10_000).catch(() => undefined)
  check('kill -9 of mercury cloud agent, with the machine silent so that nothing it sends ends the ssh, leaves no process of the run on this computer: the ssh that carried the forward is gone with its parent', ended.code === null && mine().length === 0, { code: ended.code, left: mine().map(command => command.slice(0, 300)) })

  if (local?.endsWith('/relay.sock')) rmSync(local, { force: true })
  await new Promise<void>(listening => {
    if (local?.startsWith('127.0.0.1:')) later.listen(Number(local.split(':')[1]), '127.0.0.1', listening)
    else later.listen(local!, listening)
  })
  const [after] = await box.asRunner(runner, ['not a model call'])
  check('and a service that later listens where the forward pointed is not reached from the machine', after?.status === 0, { status: after?.status, text: after?.text.slice(0, 300) })
} finally {
  later.close()
  provider.closeAllConnections()
  provider.close()
  await box.close()
  if (folder !== undefined) rmSync(folder, { recursive: true, force: true })
}

const deep = join(tmpdir(), `a-temporary-folder-whose-path-is-longer-than-a-socket-path-may-be-${'x'.repeat(40)}`)
mkdirSync(deep, { recursive: true })
const cramped = openCloudBox('cloud agent killed', { ANTHROPIC_API_KEY: 'proof-key-agent-killed-not-a-real-key', ANTHROPIC_BASE_URL: 'http://127.0.0.1:9', TMPDIR: deep })
try {
  const ended = await cramped.agent(['--model-budget', '20', '--model', MODEL], 'Wait.').ended
  const left = await cramped.sh('ls -d /tmp/mercury-run-* 2>/dev/null; pgrep -f "[m]ercury\\.mjs"; true')
  check('where the temporary folder’s path is too long for a socket the start ends in words that say so and what to set, and no runner is left on the machine', ended.code !== 0 && /a longer path than a socket can have\. Set TMPDIR to a shorter folder/.test(ended.stray.join('\n')) && left.trim() === '', { code: ended.code, said: ended.stray, err: ended.err.slice(-500), left })
} finally {
  await cramped.close()
  rmSync(deep, { recursive: true, force: true })
}

console.log(failures === 0 ? '✅ cloud agent killed: the relay listens on a socket in a folder of this user’s own, and an agent that is killed takes its ssh with it' : `❌ cloud agent killed: ${failures} check(s) failed`)
process.exit(failures === 0 ? 0 : 1)
