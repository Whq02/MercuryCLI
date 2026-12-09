#!/usr/bin/env bun
;(globalThis as Record<string, unknown>).MACRO = { VERSION: '1.0.0' }

import { hostRunner } from '../lib/runnerHost.ts'
import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, statSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { startFixtureApi, type FixtureApi } from '../lib/fixtureApi.ts'
import { searchPath } from '../lib/platformPath.ts'

const ROOT = resolve(import.meta.dir, '..', '..')
const DIST = join(ROOT, 'dist', 'mercury.mjs')

let failures = 0
const RESTORE_HINTS: Record<string, string> = {
  '1': 'the session/facts file_checkpoints shape is declared in src/daemon/runner-wire/sessionVerbs.ts and the restore points come from src/tools/engines/change-transaction/fileHistory.ts',
  '2': 'the code restore lives in src/tools/engines/change-transaction/fileHistory.ts and the session/rewind verb is declared in src/daemon/runner-wire/sessionVerbs.ts',
  '3': 'the session/rewind verb is declared in src/daemon/runner-wire/sessionVerbs.ts and the no-checkpoint refusal comes from src/tools/engines/change-transaction/fileHistory.ts',
  '4': 'the drift refusal is built in src/tools/engines/change-transaction/fileHistory.ts',
  '5': 'the conversation record is written by src/engine/compaction/checkpointRewind.ts and the session/rewind verb is declared in src/daemon/runner-wire/sessionVerbs.ts',
  '6': 'the both-mode receipt joins src/tools/engines/change-transaction/fileHistory.ts and src/engine/compaction/checkpointRewind.ts behind the session/rewind verb in src/daemon/runner-wire/sessionVerbs.ts',
}
let restoreHint = 'the runner start-up and the session/rewind verb (src/daemon/runner-wire/sessionVerbs.ts); read the [dbg] lines above for the runner stderr'
function check(label: string, cond: boolean, detail = ''): void {
  if (!cond) failures++
  const shown = !cond ? `${detail}${detail ? ' | ' : ''}${restoreHint}` : detail
  console.log(`  [${cond ? 'PASS' : 'FAIL'}] ${label}${!cond && shown ? ` — ${shown}` : ''}`)
}
function section(t: string): void {
  restoreHint = RESTORE_HINTS[t.match(/^§(\d)/)?.[1] ?? ''] ?? restoreHint
  console.log('\n' + '─'.repeat(76) + '\n' + t)
}
const j = (v: unknown): string => JSON.stringify(v)
const sleep = (ms: number): Promise<void> => new Promise(r => setTimeout(r, ms))

if (!existsSync(DIST)) {
  console.log('❌ dist/mercury.mjs absent — build first (the pooled gate prebuilds it)')
  process.exit(1)
}
const nodeBin = Bun.which('node')
if (!nodeBin) {
  console.log('❌ no node binary on PATH')
  process.exit(1)
}
const guard = setTimeout(() => {
  console.log('\n❌ TIMEOUT — rewind restore proofs exceeded 240s; a runner turn or a session/rewind answer never arrived, see the [dbg] lines above for the runner stderr')
  process.exit(1)
}, 240_000)
guard.unref?.()

type Envelope = Record<string, unknown> & { type: string; subtype?: string }
type Receipt = {
  outcome?: string
  mode?: string
  refusal?: string
  detail?: string
  dry_run?: boolean
  code?: { files_changed: string[]; insertions: number; deletions: number }
  conversation?: { turn_uuid: string; removed: number }
}

function findTranscript(root: string, sessionId: string): string | null {
  const stack = [root]
  while (stack.length > 0) {
    const dir = stack.pop()!
    let entries: string[] = []
    try {
      entries = readdirSync(dir)
    } catch {
      continue
    }
    for (const name of entries) {
      const p = join(dir, name)
      let st
      try {
        st = statSync(p)
      } catch {
        continue
      }
      if (st.isDirectory()) stack.push(p)
      else if (name === `${sessionId}.jsonl`) return p
    }
  }
  return null
}

const home = mkdtempSync(join(tmpdir(), 'rewind-restore-home-'))
const cwd = mkdtempSync(join(tmpdir(), 'rewind-restore-cwd-'))
const configDir = join(home, '.mercury')
mkdirSync(configDir, { recursive: true })
const alpha = join(cwd, 'alpha.txt')
const beta = join(cwd, 'beta.txt')
writeFileSync(alpha, 'alpha-0\n')
writeFileSync(beta, 'beta-0\n')

const fixture: FixtureApi = await startFixtureApi([
  { kind: 'tool_use', name: 'Read', input: { file_path: alpha }, id: 'toolu_r_a1' },
  { kind: 'tool_use', name: 'Write', input: { file_path: alpha, content: 'alpha-1\n' }, id: 'toolu_w_a1' },
  { kind: 'tool_use', name: 'Read', input: { file_path: beta }, id: 'toolu_r_b1' },
  { kind: 'tool_use', name: 'Write', input: { file_path: beta, content: 'beta-1\n' }, id: 'toolu_w_b1' },
  { kind: 'text', text: 'TURN-ONE-DONE.' },
  { kind: 'tool_use', name: 'Write', input: { file_path: alpha, content: 'alpha-2\n' }, id: 'toolu_w_a2' },
  { kind: 'text', text: 'TURN-TWO-DONE.' },
  { kind: 'text', text: 'TURN-THREE-DONE.' },
  { kind: 'tool_use', name: 'Read', input: { file_path: alpha }, id: 'toolu_r_a4' },
  { kind: 'tool_use', name: 'Write', input: { file_path: alpha, content: 'alpha-4\n' }, id: 'toolu_w_a4' },
  { kind: 'text', text: 'TURN-FOUR-DONE.' },
  { kind: 'text', text: 'TURN-FIVE-DONE.' },
])
const sessionId = randomUUID()
const env: Record<string, string> = {
  HOME: home,
  PATH: searchPath('/usr/bin', '/bin', dirname(nodeBin)),
  TERM: 'dumb',
  MERCURY_CONFIG_DIR: configDir,
  ANTHROPIC_BASE_URL: fixture.url,
  ANTHROPIC_API_KEY: 'fixture-key-000',
  MERCURY_DAEMON_DIR: join(home, 'daemon'),
  MERCURY_CONCOURSE_WORKER: '1',
}
const envelopes: Envelope[] = []
const waiters: Array<{ pred: (e: Envelope) => boolean; res: (e: Envelope) => void }> = []
const host = hostRunner({
  node: nodeBin,
  dist: DIST,
  argv: ['--model', 'claude-opus-4-8', '--session-id', sessionId, '--allowed-tools', 'Read', 'Write'],
  cwd,
  env,
  home,
  onRow: row => {
    const e = row as Envelope
    envelopes.push(e)
    for (let i = waiters.length - 1; i >= 0; i--) {
      if (waiters[i]!.pred(e)) {
        const w = waiters.splice(i, 1)[0]!
        w.res(e)
      }
    }
  },
})
const child = host.child
const killer = setTimeout(() => child.kill('SIGKILL'), 200_000)
let stderr = ''
child.stderr!.on('data', d => (stderr += d))
const exited = host.exited.then(code => {
  clearTimeout(killer)
  return code
})
const waitFor = (pred: (e: Envelope) => boolean, label: string, timeoutMs = 60_000): Promise<Envelope | undefined> =>
  new Promise(res => {
    const hit = envelopes.find(pred)
    if (hit) return res(hit)
    const t = setTimeout(() => {
      console.log(`  [dbg] waitFor timeout: ${label}; envelopes=${j(envelopes.map(e => `${e.type}:${e.subtype ?? ''}`))} stderr=${stderr.slice(-400)}`)
      res(undefined)
    }, timeoutMs)
    waiters.push({
      pred,
      res: e => {
        clearTimeout(t)
        res(e)
      },
    })
  })
async function rewind(params: { user_message_id: string; mode: 'code' | 'conversation' | 'both'; dry_run?: boolean }): Promise<Record<string, unknown> | undefined> {
  return host.request('session/rewind', params).then(
    result => result as Record<string, unknown>,
    (error: unknown) => {
      console.log(`  [dbg] session/rewind ${params.mode}: ${error instanceof Error ? error.message : String(error)}`)
      return undefined
    },
  )
}
async function turn(text: string, uuid: string): Promise<Envelope | undefined> {
  const before = envelopes.filter(e => e.type === 'outcome').length
  void host.prompt(text, { id: uuid }).catch(() => undefined)
  return waitFor(e => e.type === 'outcome' && envelopes.filter(x => x.type === 'outcome').length > before, `outcome for ${text}`)
}
const readTranscriptRows = (): string[] => {
  const path = findTranscript(configDir, sessionId)
  return path ? readFileSync(path, 'utf8').split('\n').filter(l => l.trim() !== '') : []
}

const init = await host.initialize().catch(() => null)
check('initialize is answered with the session id', init?.session_id === sessionId, j(init))

const turn1 = randomUUID()
const turn2 = randomUUID()
const r1 = await turn('turn one: set alpha and beta', turn1)
const r2 = await turn('turn two: set alpha again', turn2)
check('the two tool turns settled', r1?.status === 'completed' && r2?.status === 'completed', j({ r1: r1?.status, r2: r2?.status, stderr: stderr.slice(-300) }))
check('alpha holds the turn-2 bytes and beta the turn-1 bytes before any rewind', readFileSync(alpha, 'utf8') === 'alpha-2\n' && readFileSync(beta, 'utf8') === 'beta-1\n', `${readFileSync(alpha, 'utf8')}|${readFileSync(beta, 'utf8')}`)

section('§1 — the facts: capture on, both turns restorable')
{
  const facts = (await host.request('session/facts', {}).catch(() => undefined)) as { file_checkpoints?: { capture?: boolean; restorable?: string[] } } | undefined
  const fc = facts?.file_checkpoints
  check('session/facts carries file_checkpoints with capture ON', fc?.capture === true, j(fc))
  check('…and both turns are restorable (the cockpit offers a code restore there)', Array.isArray(fc?.restorable) && fc.restorable.includes(turn1) && fc.restorable.includes(turn2), j(fc?.restorable))
}

section('§2 — code: a dry run names the file and writes nothing; the restore puts the bytes back')
{
  const dry = (await rewind({ user_message_id: turn2, mode: 'code', dry_run: true })) as Receipt | undefined
  check('the dry run answers applied + dry_run naming alpha with its counts', dry?.outcome === 'applied' && dry.dry_run === true && dry.code?.files_changed.length === 1 && dry.code.files_changed[0]!.endsWith('alpha.txt') && dry.code.insertions === 1 && dry.code.deletions === 1, j(dry))
  check('…and wrote nothing', readFileSync(alpha, 'utf8') === 'alpha-2\n')
  const applied = (await rewind({ user_message_id: turn2, mode: 'code' })) as Receipt | undefined
  check('the restore to turn 2 answers applied naming alpha', applied?.outcome === 'applied' && applied.code?.files_changed.length === 1 && applied.code.files_changed[0]!.endsWith('alpha.txt'), j(applied))
  check('alpha is back to its turn-1 bytes (the state when turn 2 began)', readFileSync(alpha, 'utf8') === 'alpha-1\n', readFileSync(alpha, 'utf8'))
  check('beta, untouched since turn 1, is unchanged', readFileSync(beta, 'utf8') === 'beta-1\n')
  const again = (await rewind({ user_message_id: turn2, mode: 'code' })) as Receipt | undefined
  check('a second restore to the same point is a typed noop (the files already match)', again?.outcome === 'noop', j(again))
  const toOne = (await rewind({ user_message_id: turn1, mode: 'code' })) as Receipt | undefined
  check('the restore to turn 1 puts BOTH files back to their pre-session bytes', toOne?.outcome === 'applied' && readFileSync(alpha, 'utf8') === 'alpha-0\n' && readFileSync(beta, 'utf8') === 'beta-0\n', j({ toOne, alpha: readFileSync(alpha, 'utf8'), beta: readFileSync(beta, 'utf8') }))
}

section('§3 — no checkpoint: a point the store never saw answers typed')
{
  const none = (await rewind({ user_message_id: randomUUID(), mode: 'code' })) as Receipt | undefined
  check("an unknown point answers refused 'not-found' (typed, never an error frame)", none?.outcome === 'refused' && none.refusal === 'not-found', j(none))
}

section('§4 — drift: a hand edit after the session\'s last touch refuses by name, restoring nothing')
{
  writeFileSync(alpha, 'alpha-2\n')
  writeFileSync(beta, 'beta-1\n')
  const past = new Date(Date.now() - 60_000)
  utimesSync(beta, past, past)
  await sleep(20)
  writeFileSync(alpha, 'alpha-HAND\n')
  const future = new Date(Date.now() + 5_000)
  utimesSync(alpha, future, future)
  const drift = (await rewind({ user_message_id: turn1, mode: 'code' })) as Receipt | undefined
  check("the restore refuses 'drift' NAMING alpha", drift?.outcome === 'refused' && drift.refusal === 'drift' && (drift.detail ?? '').includes('alpha.txt'), j(drift))
  check('…the hand edit survives (nothing was restored)', readFileSync(alpha, 'utf8') === 'alpha-HAND\n', readFileSync(alpha, 'utf8'))
  check('…and the sibling beta was NOT restored either (all or nothing)', readFileSync(beta, 'utf8') === 'beta-1\n', readFileSync(beta, 'utf8'))
  writeFileSync(alpha, 'alpha-2\n')
}

section('§5 — conversation: the record lands in THIS transcript and the next model call is the classic truncation')
{
  const rowsBefore = readTranscriptRows().length
  const dry = (await rewind({ user_message_id: turn2, mode: 'conversation', dry_run: true })) as Receipt | undefined
  check('a conversation dry run names the boundary and appends nothing', dry?.outcome === 'applied' && dry.conversation?.turn_uuid === turn2 && readTranscriptRows().length === rowsBefore, j(dry))
  const applied = (await rewind({ user_message_id: turn2, mode: 'conversation' })) as Receipt | undefined
  check('the conversation rewind answers applied with the turn boundary', applied?.outcome === 'applied' && applied.conversation?.turn_uuid === turn2 && (applied.conversation.removed ?? 0) >= 2, j(applied))
  const rows = readTranscriptRows()
  check('the record persisted to THIS session\'s transcript (same id, same file — append-only)', rows.length > rowsBefore && rows.some(l => l.includes('mercury-rewind-record') && l.includes(turn2)), `rows ${rowsBefore} → ${rows.length}`)
  check('…and turn 2\'s own row is still there (nothing deleted)', rows.some(l => l.includes('turn two: set alpha again')))
  const callsBefore = fixture.messageRequests().length
  const turn3 = randomUUID()
  const r3 = await turn('turn three: after the rewind', turn3)
  check('the next turn ran', r3?.status === 'completed', j({ s: r3?.status }))
  const request = fixture.messageRequests()[callsBefore]
  const body = j(request?.body ?? {})
  check('the model saw the first turn', body.includes('turn one: set alpha and beta'))
  check('…and NOT the rewound turn (the classic truncation — the abandoned turn left the model\'s view)', !body.includes('turn two: set alpha again') && !body.includes('TURN-TWO-DONE'), body.slice(0, 300))
  check('…nor the record itself (the operator\'s rewind is not narrated to the model)', !body.includes('mercury-rewind-record'))
  check('…and it saw the new prompt', body.includes('turn three: after the rewind'))
}

section('§6 — both: the files and the boundary in one receipt')
{
  const turn4 = randomUUID()
  const r4 = await turn('turn four: set alpha to four', turn4)
  check('turn four settled with alpha at four', r4?.status === 'completed' && readFileSync(alpha, 'utf8') === 'alpha-4\n', `${r4?.status} ${readFileSync(alpha, 'utf8')}`)
  const both = (await rewind({ user_message_id: turn4, mode: 'both' })) as Receipt | undefined
  check('one receipt carries the files AND the boundary', both?.outcome === 'applied' && both.mode === 'both' && both.code?.files_changed.length === 1 && both.conversation?.turn_uuid === turn4, j(both))
  check('alpha is back to its state when turn four began', readFileSync(alpha, 'utf8') === 'alpha-2\n', readFileSync(alpha, 'utf8'))
  const rows = readTranscriptRows()
  check('the transcript keeps every row and holds the second record', rows.filter(l => l.includes('mercury-rewind-record')).length === 2 && rows.some(l => l.includes('turn four: set alpha to four')))
  const callsBefore = fixture.messageRequests().length
  const r5 = await turn('turn five: after both', randomUUID())
  const body = j(fixture.messageRequests()[callsBefore]?.body ?? {})
  check('the model\'s next call excludes turn four and keeps turn three', r5?.status === 'completed' && !body.includes('turn four: set alpha to four') && body.includes('turn three: after the rewind'), body.slice(0, 300))
}

host.end()
const exit = await exited
check('the runner exited clean', exit === 0, `exit=${exit} stderr=${stderr.slice(-300)}`)
await fixture.close()

console.log('\n' + '═'.repeat(76))
if (failures === 0) console.log('✅ ALL REWIND RESTORE PROOFS PASS')
else console.log(`❌ ${failures} REWIND RESTORE PROOF(S) FAILED`)
console.log('═'.repeat(76))
process.exit(failures === 0 ? 0 : 1)
