import { existsSync, readFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { join } from 'node:path'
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

type Row = Record<string, unknown>
const rowsIn = (said: string): Row[] => said.split('\n').filter(line => line.startsWith('{')).map(line => JSON.parse(line) as Row)
const within = <T>(ms: number, ending: Promise<T>): Promise<T | 'still running'> => Promise.race([ending, new Promise<'still running'>(done => setTimeout(() => done('still running'), ms))])

const box = openCloudBox('cloud down ends follower', { ANTHROPIC_API_KEY: 'proof-key-down-ends-follower-not-a-real-key', ANTHROPIC_BASE_URL: `http://127.0.0.1:${(provider.address() as { port: number }).port}` })
const running = new Map<number, Promise<unknown>>()
const agent = (): ReturnType<typeof box.agent> => {
  const run = box.agent(['--model-budget', '20', '--model', MODEL], 'Wait.')
  running.set(run.pid, run.ended)
  void run.ended.then(() => running.delete(run.pid))
  return run
}
try {
  const lock = (runner: string): string => join(box.work, 'config', 'host', 'runners', `${runner}.follower.lock`)
  const lockKind = (runner: string): unknown => { try { return (JSON.parse(readFileSync(lock(runner), 'utf8')) as Row).kind } catch { return undefined } }
  const waiting = (run: { rows: Row[] }): boolean => rowsOf(run, 'agent').some(row => (row.row as { type?: string } | undefined)?.type === 'tool_call')
  const started = async (run: { rows: Row[] }): Promise<string> => {
    await until('the runner to start', () => rowsOf(run, 'started').length > 0, 600_000)
    return String(rowsOf(run, 'started')[0]!.runner)
  }

  const run = agent()
  const runner = await started(run)
  await until('the agent to wait in its shell', () => waiting(run))
  const heldByAgent = lockKind(runner)
  const downed = await box.mercury('cloud', 'down', runner)
  const ended = await within(90_000, run.ended)
  if (ended === 'still running') process.kill(run.pid, 'SIGKILL')
  const last = ended === 'still running' ? undefined : ended.rows.at(-1)
  check('cloud down of a running agent says so, and the terminal that started it ends through its own cleanup: its last row is finished, reason operator, and no row says failed', downed.status === 0 && downed.stdout.includes(`Runner ${runner} is down.`) && last?.type === 'finished' && last.reason === 'operator' && !run.rows.some(row => row.type === 'failed'), { downed: downed.stdout + downed.stderr, ended: ended === 'still running' ? ended : { code: ended.code, tail: ended.rows.slice(-3), err: ended.err.slice(-400) } })
  check('and it lets go of the runner: the follower lock it held is gone', heldByAgent === 'agent' && !existsSync(lock(runner)), { heldByAgent, left: existsSync(lock(runner)) })

  const lost = agent()
  const followed = await started(lost)
  await until('the second agent to wait in its shell', () => waiting(lost))
  process.kill(lost.pid, 'SIGKILL')
  await lost.ended
  const attach = box.mercury('cloud', 'attach', followed)
  await until('cloud attach to follow the runner', () => lockKind(followed) === 'attach', 60_000)
  const downedAttached = await box.mercury('cloud', 'down', followed)
  const attached = await within(90_000, attach)
  const attachedRows = attached === 'still running' ? [] : rowsIn(attached.stdout)
  const attachedLast = attachedRows.at(-1)
  check('cloud down of a runner that cloud attach follows ends the attach through its own cleanup: its last row is finished, reason operator, and its follower lock is gone', downedAttached.status === 0 && attachedRows.some(row => row.type === 'attached') && attachedLast?.type === 'finished' && attachedLast.reason === 'operator' && !existsSync(lock(followed)), { downed: downedAttached.stdout + downedAttached.stderr, attached: attached === 'still running' ? attached : { code: attached.status, tail: attachedRows.slice(-3), err: attached.stderr.slice(-400) }, left: existsSync(lock(followed)) })
} finally {
  for (const [pid, ending] of running) {
    process.kill(pid, 'SIGKILL')
    await ending
  }
  provider.closeAllConnections()
  provider.close()
  box.close()
}

console.log(failures === 0 ? '✅ cloud down ends follower: the terminal that follows a runner ends through its own cleanup when the runner is put down, with its finished row written and its follower lock let go' : `❌ cloud down ends follower: ${failures} check(s) failed`)
process.exit(failures === 0 ? 0 : 1)
