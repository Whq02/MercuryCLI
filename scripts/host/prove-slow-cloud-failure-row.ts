import { execFileSync } from 'node:child_process'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { openCloudBox } from './cloudBox.ts'

const MODEL = 'claude-opus-4-8'
const NEEDS = 'Install Docker on the runner for this Dockerfile or explicitly choose --runtime bare-ssh'
const SENTENCE = 'box:proof · this repository has a Dockerfile, and the machine has no Docker · nothing ran'

let failures = 0
const check = (label: string, ok: boolean, detail: unknown): void => {
  if (!ok) failures++
  console.log(`  [${ok ? 'PASS' : 'FAIL'}] ${label}${ok ? '' : ` — ${JSON.stringify(detail).slice(0, 1800)}`}`)
}
type Row = { runner?: string; type: string; words?: string; reason?: string }
const rowsOf = (out: string): Row[] => out.split('\n').filter(line => line.startsWith('{')).map(line => JSON.parse(line) as Row)
const count = (text: string, part: string): number => text.split(part).length - 1

const box = openCloudBox('cloud failure row', { ANTHROPIC_API_KEY: 'proof-key', ANTHROPIC_BASE_URL: 'http://127.0.0.1:9' })
try {
  const repo = join(box.work, 'repo')
  writeFileSync(join(repo, 'Dockerfile'), 'FROM scratch\n')
  execFileSync('git', ['add', 'Dockerfile'], { cwd: repo })
  execFileSync('git', ['commit', '-qm', 'a Dockerfile'], { cwd: repo })

  const ran = await box.mercury('cloud', 'ci', '--target', 'box:proof', '--', 'true')
  const rows = rowsOf(ran.stdout)
  const id = rows[0]?.runner ?? ''
  check('a run that fails on the machine says why in a row: cloud ci on a repository with a Dockerfile, on a machine with no Docker, writes lease, then failed with the machine\'s words, then finished', ran.status === 1 && JSON.stringify(rows.map(row => row.type)) === JSON.stringify(['lease', 'failed', 'finished']) && rows[1]!.runner === id && rows[1]!.words === `ssh exited 1: ${NEEDS}` && rows[2]!.reason === 'failed', { code: ran.status, out: ran.stdout, err: ran.stderr })

  const logged = rowsOf((await box.mercury('cloud', 'logs', id)).stdout)
  const read = (await box.atTerminal(repo, '', 'cloud', 'logs', id)).stdout
  check('the saved log keeps that row, and mercury cloud logs at a terminal reads it as the sentence the run itself printed', logged.some(row => row.type === 'failed' && row.words === `ssh exited 1: ${NEEDS}`) && count(read, SENTENCE) === 1, { logged, read })

  const live = (await box.atTerminal(repo, '', 'cloud', 'ci', '--target', 'box:proof', '--', 'true')).stdout
  check('at a terminal the run still says it once', count(live, SENTENCE) === 1 && !live.includes('{"'), { live })

  const unknown = await box.mercury('cloud', 'ci', '--target', 'box:nope', '--', 'true')
  const unknownAgent = await box.mercury('cloud', 'agent', '--target', 'box:nope', '--model-budget', '1', '--model', MODEL, '--', 'Say the word.')
  const first = (ran: { stdout: string }): Row | undefined => rowsOf(ran.stdout)[0]
  check('a start that opens no runner says why in a row too, for ci and for agent, before the line a person reads', unknown.status === 1 && unknownAgent.status === 1 && [unknown, unknownAgent].every(each => each.stdout.startsWith('{') && first(each)?.type === 'failed' && first(each)!.runner === undefined && first(each)!.words!.startsWith('No computer is saved as nope.') && each.stdout.includes('\nNo computer is saved as nope.')), { unknown: unknown.stdout, unknownAgent: unknownAgent.stdout })

  await box.sh('mkdir -p "$HOME/.cache" && chmod 500 "$HOME/.cache"')
  const agent = await box.mercury('cloud', 'agent', '--target', 'box:proof', '--model-budget', '1', '--model', MODEL, '--', 'Say the word.')
  await box.sh('chmod 700 "$HOME/.cache"')
  const agentRows = rowsOf(agent.stdout)
  check('an agent whose build cannot be put on the machine: lease, failed with the machine\'s words, finished', agent.status === 1 && JSON.stringify(agentRows.map(row => row.type)) === JSON.stringify(['lease', 'failed', 'finished']) && /^ssh exited 1: mkdir: cannot create directory .*Permission denied$/.test(agentRows[1]!.words ?? '') && agentRows[2]!.reason === 'failed', { code: agent.status, out: agent.stdout, err: agent.stderr.slice(-300) })
} finally {
  await box.close()
}

console.log(failures === 0 ? '✅ cloud failure row: what ended a start or a run is in a row a program can read, kept in the runner\'s log, and a person is told it once' : `❌ cloud failure row: ${failures} check(s) failed`)
process.exit(failures === 0 ? 0 : 1)
