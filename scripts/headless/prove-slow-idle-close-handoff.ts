#!/usr/bin/env bun
import { spawn } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { builtDist } from '../lib/builtProduct.ts'
import { seedFirstRun } from '../lib/firstRunSeed.ts'
import { handoffTurn, isHandoffRequest, startFixtureApi } from '../lib/fixtureApi.ts'
import { startLocalEngineFixture } from '../provider-compat/localEngineFixture.ts'
import { hostRunner } from '../lib/runnerHost.ts'
import { searchPath } from '../lib/platformPath.ts'

const DIST = builtDist()
const vendoredNode = join(dirname(DIST), 'vendor', 'node', process.platform === 'win32' ? 'node.exe' : 'bin/node')
const NODE = existsSync(vendoredNode) ? vendoredNode : Bun.which('node') ?? 'node'
const API_KEY = 'fixture-key-000'
const MODEL = 'claude-opus-4-8'
const NOTE = 'The note left when the input closed while the run was idle.'
const LONG_NOTE = Array.from({ length: 250 }, (_, line) => `Line ${line + 1} of a note longer than a note may be.`).join(' ')
const LOCAL_MODEL = 'qwen3.5-4b'
const GONE_CEILING_MS = 5_000
const HELD_MS = 3_000

let failures = 0
let failHint = ''
const check = (label: string, ok: boolean, detail = ''): void => {
  console.log(`  [${ok ? 'PASS' : 'FAIL'}] ${label}${!ok && detail ? ' — ' + detail : ''}${!ok && failHint !== '' ? ' | to fix: ' + failHint : ''}`)
  if (!ok) failures++
}

type LedgerEntry = { sessionId: string; endedAt?: string | null; handoff?: { text?: string; workedAfter?: true } | null }
function world(prefix: string): { home: string; cwd: string; configDir: string; env: (url: string) => Record<string, string> } {
  const home = realpathSync(mkdtempSync(join(tmpdir(), prefix)))
  const cwd = join(home, 'project')
  const configDir = join(home, '.mercury')
  mkdirSync(cwd, { recursive: true })
  mkdirSync(configDir, { recursive: true })
  writeFileSync(join(cwd, 'README.md'), '# fixture\n')
  writeFileSync(join(configDir, '.config.json'), JSON.stringify({
    theme: 'dark',
    hasCompletedOnboarding: true,
    customApiKeyResponses: { approved: [API_KEY.slice(-20)] },
    projects: { [cwd]: { hasTrustDialogAccepted: true, hasCompletedProjectOnboarding: true } },
  }))
  return {
    home, cwd, configDir,
    env: url => ({
      HOME: home,
      PATH: searchPath('/usr/bin', '/bin', '/usr/sbin', '/sbin', dirname(NODE)),
      TERM: 'dumb',
      MERCURY_CONFIG_DIR: configDir,
      MERCURY_CREDENTIAL_STORE: 'file',
      MERCURY_DAEMON_DIR: join(home, 'daemon'),
      MERCURY_LOCAL_PROBE_TARGETS: 'none',
      ANTHROPIC_BASE_URL: url,
      ANTHROPIC_API_KEY: API_KEY,
    }),
  }
}
function ledgerEntriesOf(configDir: string): LedgerEntry[] {
  const projects = join(configDir, 'projects')
  if (!existsSync(projects)) return []
  const latest = new Map<string, LedgerEntry>()
  for (const key of readdirSync(projects)) {
    const ledger = join(projects, key, 'lineage', 'ledger.jsonl')
    if (!existsSync(ledger)) continue
    for (const line of readFileSync(ledger, 'utf8').split('\n')) {
      if (!line.startsWith('{')) continue
      try {
        const entry = JSON.parse(line) as LedgerEntry
        latest.set(entry.sessionId, entry)
      } catch {}
    }
  }
  return [...latest.values()]
}

console.log('\n§1 mercury run --input rows: the input closes while the run is idle (the host waited for the answer) — nothing more is asked of the model')
failHint = 'mercury run must exit 0 after the input closes on an idle run and ask the model for nothing more: no road writes a note at an exit (the close of the output is closeOutput in src/daemon/runner/runnerDriver.ts)'
{
  const { home, cwd, configDir, env } = world('idle-close-run-')
  const fixture = await startFixtureApi([{ kind: 'text' as const, text: 'The run answered.' }, handoffTurn(NOTE)])
  const child = spawn(NODE, [DIST, 'run', '--input', 'rows', '--format', 'rows', '--model', MODEL], { cwd, env: env(fixture.url), stdio: ['pipe', 'pipe', 'pipe'] })
  let stdout = ''
  let stderr = ''
  child.stderr.on('data', chunk => (stderr += chunk))
  const rows = (): Array<Record<string, unknown>> => stdout.split('\n').filter(line => line.startsWith('{')).flatMap(line => {
    try { return [JSON.parse(line) as Record<string, unknown>] } catch { return [] }
  })
  let closedAfterOutcome = false
  child.stdout.on('data', chunk => {
    stdout += chunk
    if (!closedAfterOutcome && rows().some(row => row.type === 'outcome')) {
      closedAfterOutcome = true
      child.stdin.end()
    }
  })
  child.stdin.write(JSON.stringify({ type: 'prompt', content: 'say hello' }) + '\n')
  const killer = setTimeout(() => child.kill('SIGKILL'), 90_000)
  const exitCode = await new Promise<number | null>(resolveExit => child.on('close', code => { clearTimeout(killer); resolveExit(code) }))
  check('the input was closed only after the outcome row (the run was idle)', closedAfterOutcome)
  check('the run exits 0', exitCode === 0, `exit ${String(exitCode)} · ${stderr.slice(-300)}`)
  const requests = fixture.messageRequests()
  check('one request reached the model: the answer, and never the closing ask (the fixture\'s note turn stayed unserved)', requests.length === 1 && !requests.some(request => isHandoffRequest(request)), `${requests.length} requests, ${requests.filter(request => isHandoffRequest(request)).length} asks`)
  check('one outcome row, and the stream ends on it with no close row', rows().filter(row => row.type === 'outcome').length === 1 && rows().at(-1)?.type === 'outcome' && !rows().some(row => row.type === 'close'), rows().map(row => row.type).join(','))
  check('no warning or error row rides the close', rows().every(row => row.type !== 'notice'), JSON.stringify(rows().filter(row => row.type === 'notice')))
  const entries = ledgerEntriesOf(configDir)
  check('the ledger entry closes with no note: the next session reads that this one left none', entries.length === 1 && entries[0]!.endedAt !== null && entries[0]!.endedAt !== undefined && entries[0]!.handoff === null, JSON.stringify(entries))
  await fixture.close()
  rmSync(home, { recursive: true, force: true })
}

console.log('\n§2 mercury runner: a host waited for the answer, then closed its end — nothing more is asked, no close row is sent, the entry closes with no note')
failHint = 'mercury runner must end when its host closes the input without asking the model for a note or sending a close row; the end of a runner is closeOutput in src/daemon/runner/runnerDriver.ts, and the only writer of a note is /handoff (src/commands/handoff/handoff.ts)'
{
  const { home, cwd, configDir, env } = world('idle-close-runner-')
  const fixture = await startFixtureApi([{ kind: 'text' as const, text: 'The run answered.' }, handoffTurn(NOTE)])
  const host = hostRunner({ node: NODE, dist: DIST, cwd, home, env: env(fixture.url), argv: ['--model', MODEL] })
  const killer = setTimeout(() => host.child.kill('SIGKILL'), 90_000)
  try {
    await host.initialize()
    await host.prompt('say hello', { id: 'idle-close-1' })
    await host.waitFor('the outcome row', row => row.type === 'outcome', 60_000)
    host.end()
    const exitCode = await host.exited
    check('the runner exits 0', exitCode === 0, `exit ${String(exitCode)} · ${host.stderr().slice(-300)}`)
    const requests = fixture.messageRequests()
    check('one request reached the model: the answer, and no ask for a note (the fixture\'s note turn stayed unserved)', requests.length === 1 && !requests.some(request => isHandoffRequest(request)), `${requests.length} requests, ${requests.filter(request => isHandoffRequest(request)).length} of them for a note`)
    check('one outcome row, and no close row after it', host.rows.filter(row => row.type === 'outcome').length === 1 && !host.rows.some(row => row.type === 'close'), host.rows.map(row => String(row.type)).join(' '))
    const entries = ledgerEntriesOf(configDir)
    check('the ledger entry holds no note', entries.length === 1 && entries[0]!.handoff === null, JSON.stringify(entries))
  } finally {
    clearTimeout(killer)
    await host.stop()
    await fixture.close()
    rmSync(home, { recursive: true, force: true })
  }
}

console.log('\n§3 mercury runner: /handoff sent as a prompt — the note is written, the turn\'s answer carries its text, the session stays, and a request made after it marks the note')
failHint = '/handoff over the runner\'s wire is the session half of src/commands/handoff/handoff.ts: it asks on the conversation\'s own prefix (askForHandoff in src/sessions/mneme/handoffAsk.ts), keeps the note with the session\'s ledger entry and answers with the note\'s text; the first request after it marks the note (recordAsked in src/sessions/mneme/ledger.ts)'
{
  const { home, cwd, configDir, env } = world('handoff-over-the-wire-')
  const fixture = await startFixtureApi([{ kind: 'text' as const, text: 'The run answered.' }, handoffTurn(NOTE), { kind: 'text' as const, text: 'The run went on.' }])
  const host = hostRunner({ node: NODE, dist: DIST, cwd, home, env: env(fixture.url), argv: ['--model', MODEL] })
  const killer = setTimeout(() => host.child.kill('SIGKILL'), 120_000)
  const outcomeOf = (turn: number): Promise<Record<string, unknown>> => host.waitFor(`the outcome of turn ${turn}`, row => row.type === 'outcome' && row.turn === turn, 60_000) as Promise<Record<string, unknown>>
  const noteNow = (): LedgerEntry['handoff'] => ledgerEntriesOf(configDir)[0]?.handoff ?? null
  try {
    await host.initialize()
    await host.prompt('say hello', { id: 'handoff-wire-1' })
    const first = await outcomeOf(1)
    await host.prompt('/handoff', { id: 'handoff-wire-2' })
    const handed = await outcomeOf(2)
    check('the turn of /handoff completes and its answer is the note, word for word', handed.status === 'completed' && handed.answer === NOTE, JSON.stringify({ status: handed.status, answer: handed.answer, error: handed.error }))
    check('the note is kept with the session\'s ledger entry as the model wrote it, unmarked', ledgerEntriesOf(configDir).length === 1 && noteNow()?.text === NOTE && noteNow()?.workedAfter === undefined, JSON.stringify(ledgerEntriesOf(configDir)))
    const requests = fixture.messageRequests()
    const [answered, asked] = [requests[0]?.body as { system?: unknown; tools?: unknown } | undefined, requests[1]?.body as { system?: unknown; tools?: unknown } | undefined]
    check('the ask is one request, and it rides the turn\'s own prefix: the same system prompt and the same tools, byte for byte, with the conversation before it', requests.length === 2 && isHandoffRequest(requests[1]!) && JSON.stringify(asked?.system) === JSON.stringify(answered?.system) && JSON.stringify(asked?.tools) === JSON.stringify(answered?.tools) && (requests[1]!.raw ?? '').includes('The run answered.'), `${requests.length} requests; same system ${JSON.stringify(asked?.system) === JSON.stringify(answered?.system)}; same tools ${JSON.stringify(asked?.tools) === JSON.stringify(answered?.tools)}`)
    check('the session stays: the same session answers, and no session was born', handed.session_id === first.session_id && ledgerEntriesOf(configDir).length === 1, JSON.stringify([first.session_id, handed.session_id]))
    await host.prompt('go on', { id: 'handoff-wire-3' })
    const after = await outcomeOf(3)
    check('a request made after the note marks it as one that work followed, and keeps its words', after.status === 'completed' && noteNow()?.workedAfter === true && noteNow()?.text === NOTE, JSON.stringify(noteNow()))
    host.end()
    const exitCode = await host.exited
    check('the host closes its end: the runner exits 0, having asked for no second note and sent no close row', exitCode === 0 && fixture.messageRequests().length === 3 && fixture.messageRequests().filter(request => isHandoffRequest(request)).length === 1 && !host.rows.some(row => row.type === 'close'), `exit ${String(exitCode)}, ${fixture.messageRequests().length} requests · ${host.stderr().slice(-300)}`)
  } finally {
    clearTimeout(killer)
    await host.stop()
    await fixture.close()
    rmSync(home, { recursive: true, force: true })
  }
}

console.log('\n§4 mercury runner: /handoff answered with a note longer than a note may be — nothing is kept, and the answer says how long it was')
failHint = 'a note is kept exactly as written or not at all: over HANDOFF_TEXT_CAP (src/sessions/mneme/ledger.ts) askForHandoff stores nothing and handoffNotice (src/sessions/mneme/handoffAsk.ts) says the count'
{
  const { home, cwd, configDir, env } = world('handoff-too-long-')
  const fixture = await startFixtureApi([{ kind: 'text' as const, text: 'The run answered.' }, handoffTurn(LONG_NOTE)])
  const host = hostRunner({ node: NODE, dist: DIST, cwd, home, env: env(fixture.url), argv: ['--model', MODEL] })
  const killer = setTimeout(() => host.child.kill('SIGKILL'), 120_000)
  try {
    await host.initialize()
    await host.prompt('say hello', { id: 'handoff-long-1' })
    await host.waitFor('the outcome of turn 1', row => row.type === 'outcome' && row.turn === 1, 60_000)
    await host.prompt('/handoff', { id: 'handoff-long-2' })
    const refused = (await host.waitFor('the outcome of turn 2', row => row.type === 'outcome' && row.turn === 2, 60_000)) as Record<string, unknown>
    const words = `No note was kept: it was ${LONG_NOTE.length.toLocaleString('en-US')} characters, and a note is kept exactly as written only up to 8,000.`
    check(`the turn completes and answers "${words}"`, refused.status === 'completed' && refused.answer === words, JSON.stringify({ status: refused.status, answer: String(refused.answer).slice(0, 200) }))
    check('the ledger entry holds no note, not a cut one', ledgerEntriesOf(configDir).length === 1 && ledgerEntriesOf(configDir)[0]!.handoff === null, JSON.stringify(ledgerEntriesOf(configDir)).slice(0, 300))
  } finally {
    clearTimeout(killer)
    await host.stop()
    await fixture.close()
    rmSync(home, { recursive: true, force: true })
  }
}

console.log(`\n§5 mercury runner on local/${LOCAL_MODEL}: /handoff with the engine stopped is not waited for; with the engine slow it is`)
failHint = 'askForHandoff (src/sessions/mneme/handoffAsk.ts) gives up at the first refused connection of a local engine (it waits for no reconnect) and otherwise waits for the reply; /handoff then answers with handoffNotice or the note'
for (const engine of ['stopped', 'slow'] as const) {
  const local = startLocalEngineFixture({ model: LOCAL_MODEL })
  const home = realpathSync(mkdtempSync(join(tmpdir(), `handoff-engine-${engine}-`)))
  const cwd = join(home, 'project')
  const configDir = join(home, '.mercury')
  mkdirSync(join(configDir, 'tmp'), { recursive: true })
  mkdirSync(cwd, { recursive: true })
  writeFileSync(join(cwd, 'README.md'), '# fixture\n')
  seedFirstRun(configDir, [cwd])
  const env = { HOME: home, USERPROFILE: home, TERM: 'dumb', MERCURY_CONFIG_DIR: configDir, MERCURY_TMPDIR: join(configDir, 'tmp'), MERCURY_DAEMON_DIR: join(home, 'daemon'), MERCURY_LOCAL_PROBE_TARGETS: `mercury=${local.root}`, MERCURY_CREDENTIAL_STORE: 'file' }
  const host = hostRunner({ node: NODE, dist: DIST, cwd, home, env, argv: ['--model', `local/${LOCAL_MODEL}`] })
  const killer = setTimeout(() => host.child.kill('SIGKILL'), 120_000)
  try {
    await host.initialize()
    local.reply({ reasoning: 'Five words about the sea.', text: 'Deep blue waves crash endlessly.' })
    await host.prompt('Reply with exactly five words about the sea.', { id: `handoff-${engine}-1` })
    await host.waitFor('the outcome of turn 1', row => row.type === 'outcome' && row.turn === 1, 60_000)
    if (engine === 'stopped') local.stop()
    else {
      local.holdNext(HELD_MS)
      local.reply({ text: NOTE })
    }
    await new Promise(resolve => setTimeout(resolve, 300))
    const started = Date.now()
    await host.prompt('/handoff', { id: `handoff-${engine}-2` })
    const handed = (await host.waitFor('the outcome of turn 2', row => row.type === 'outcome' && row.turn === 2, 60_000)) as Record<string, unknown>
    const ms = Date.now() - started
    const kept = ledgerEntriesOf(configDir)[0]?.handoff ?? null
    if (engine === 'stopped') check(`its engine stopped: the turn answers "No note was kept: the model gave none." inside ${GONE_CEILING_MS / 1000} s and nothing is kept`, handed.status === 'completed' && handed.answer === 'No note was kept: the model gave none.' && ms < GONE_CEILING_MS && kept === null, `${ms} ms · ${JSON.stringify({ status: handed.status, answer: handed.answer })} · ${JSON.stringify(kept)}`)
    else check(`its engine there and slow: a reply held ${HELD_MS / 1000} s is waited for, and the turn answers with the note that is kept`, handed.status === 'completed' && handed.answer === NOTE && ms >= HELD_MS - 100 && kept?.text === NOTE, `${ms} ms · ${JSON.stringify({ status: handed.status, answer: handed.answer })} · ${JSON.stringify(kept)}`)
  } finally {
    clearTimeout(killer)
    await host.stop()
    if (engine !== 'stopped') local.stop()
    rmSync(home, { recursive: true, force: true })
  }
}

console.log('\n§6 mercury runner: a host leaves with session/leave, as the 0.3 packages do — the answer carries the ledger and the note "none" those packages require, and nothing is asked of the model')
failHint = 'session/leave answers {ledger, note: "none"}: the result is declared in src/daemon/runner-wire/sessionVerbs.ts and returned by the leave arm in src/daemon/runner/runnerArms.ts; no note is written at a leave, so the note is always "none"'
{
  const { home, cwd, configDir, env } = world('leave-old-hosts-')
  const fixture = await startFixtureApi([{ kind: 'text' as const, text: 'The run answered.' }, handoffTurn(NOTE)])
  const host = hostRunner({ node: NODE, dist: DIST, cwd, home, env: env(fixture.url), argv: ['--model', MODEL] })
  const killer = setTimeout(() => host.child.kill('SIGKILL'), 90_000)
  try {
    await host.initialize()
    await host.prompt('say hello', { id: 'leave-old-hosts-1' })
    await host.waitFor('the outcome row', row => row.type === 'outcome', 60_000)
    const left = await host.request('session/leave', {})
    check('the answer is {ledger: "closed", note: "none"}', JSON.stringify(left) === JSON.stringify({ ledger: 'closed', note: 'none' }), JSON.stringify(left))
    const requests = fixture.messageRequests()
    check('one request reached the model: the answer, and no ask for a note', requests.length === 1 && !requests.some(request => isHandoffRequest(request)), `${requests.length} requests, ${requests.filter(request => isHandoffRequest(request)).length} of them for a note`)
    const entries = ledgerEntriesOf(configDir)
    check('the ledger entry closes with no note', entries.length === 1 && typeof entries[0]!.endedAt === 'string' && entries[0]!.handoff === null, JSON.stringify(entries))
    host.end()
    check('the host closes its end: the runner exits 0', (await host.exited) === 0, host.stderr().slice(-300))
  } finally {
    clearTimeout(killer)
    await host.stop()
    await fixture.close()
    rmSync(home, { recursive: true, force: true })
  }
}

console.log(failures === 0 ? '\nprove-slow-idle-close-handoff: ALL LAWS HOLD' : `\nprove-slow-idle-close-handoff: ${failures} FAILURE(S)`)
process.exit(failures === 0 ? 0 : 1)
