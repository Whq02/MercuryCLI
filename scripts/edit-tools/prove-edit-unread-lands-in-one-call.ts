#!/usr/bin/env bun
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { DIST, SCRATCH_ROOT, makeTally } from '../daemon/dupline-world.ts'
import { runScriptedTurn, startScriptedFixture, withoutTrailingReminders, type SeenResult } from '../lib/scriptedTurn.ts'

const tally = makeTally('prove-edit-unread-lands-in-one-call')
const check = (label: string, held: boolean, detail = ''): void =>
  tally.check(label, held, `${detail} · to fix: an Edit of a file never read is admitted by carriedWhereReadIsFree and readRunsUnasked in src/tools/edit/call/readKnowledge.ts (asked from validate.ts and callParts.ts beside it); then bun run build.ts, since this proof runs dist/mercury.mjs`)
const KEEP = process.argv.includes('--keep')
const scratch = mkdtempSync(join(SCRATCH_ROOT, 'edit-unread-lands-'))
console.log(`build under proof: ${DIST}`)
console.log(`world: ${scratch}`)

const ASK = 'unread-edit-probe'
type Call = { label: string; name: 'Edit' | 'Read'; input: Record<string, unknown> }
type Seen = Record<string, SeenResult>
type Scene = { seen: Seen; order: string[]; wire: string; exitCode: number | null; stderr: string }

async function runScene(name: string, work: string, argv: string[], next: (seen: Seen) => Call | null, env: Record<string, string> = {}): Promise<Scene> {
  const seen: Seen = {}
  const order: string[] = []
  let pending: string | null = null
  const fixture = await startScriptedFixture(req => {
    if (req.ask.trim() !== ASK) return [{ type: 'text', text: 'ok' }]
    const last = req.results[req.results.length - 1]
    if (pending !== null && last !== undefined) seen[pending] = last
    const call = next(seen)
    pending = call === null ? null : call.label
    if (call === null) return [{ type: 'text', text: 'done' }]
    order.push(call.label)
    return [{ type: 'tool_use', name: call.name, input: call.input }]
  })
  let turn: { exitCode: number | null; stderr: string } = { exitCode: null, stderr: '' }
  try {
    turn = await runScriptedTurn({ runHome: join(scratch, name, 'home'), cwd: work, base: fixture.base, ask: ASK, timeoutMs: 180_000, extraArgv: argv, extraEnv: env })
  } finally {
    await fixture.close()
  }
  return { seen, order, wire: fixture.requests.flatMap(req => req.allTexts).join('\n'), exitCode: turn.exitCode, stderr: turn.stderr }
}

const textOf = (r: SeenResult | undefined): string => withoutTrailingReminders(r?.text ?? '').replace(/^<tool_use_error>/, '').replace(/<\/tool_use_error>$/, '')
const numberedRows = (text: string): number => text.split('\n').filter(line => /^\s*\d+(?:→|\t)/.test(line)).length
const law = (path: string, others = ''): string =>
  `Read the file before editing it — it exists and was not read in this session, so it may be another session's work; the edit needs a prior read of the current content (a Read of the lines it touches, or expected_anchor from a full Read of the file as it stands).${others} Read ownership/coverage check failed: neither a recorded Read nor the current owner's ledger covers all addressed lines. No lines of ${path} were read this session — a Read of the file shows what stands.`
const refusedByTheLaw = (r: SeenResult | undefined, path: string, others = ''): boolean => r !== undefined && r.isError && textOf(r) === law(path, others)
const show = (label: string, r: SeenResult | undefined): void => {
  console.log(`\n── ${label} ──`)
  if (!r) return console.log('│ (no tool result reached the wire)')
  console.log(`│ is_error: ${r.isError}`)
  for (const line of textOf(r).split('\n').slice(0, 16)) console.log(`│ ${line.length > 220 ? `${line.slice(0, 220)}…` : line}`)
}
const twelve = (name: string): string => Array.from({ length: 12 }, (_, i) => `const ${name}${i + 1} = ${i + 1}`).join('\n') + '\n'
const edit = (label: string, file: string, old_string: string, new_string: string): Call => ({ label, name: 'Edit', input: { file_path: file, old_string, new_string } })
const read = (label: string, file: string): Call => ({ label, name: 'Read', input: { file_path: file } })
const queue = (calls: Call[]) => (seen: Seen): Call | null => calls.find(call => !(call.label in seen)) ?? null

const CANARY = { denied: 'CANARY-DENIED-111', asked: 'CANARY-ASKED-222', hooked: 'CANARY-HOOKED-333', watched: 'CANARY-WATCHED-444', audited: 'CANARY-AUDITED-555', outside: 'CANARY-OUTSIDE-666' }
const guarded = (canary: string): string => `first=plain\nkeep=plain\nsecret=${canary}\nlast=plain\n`
const beside = (label: string, file: string): Call => edit(label, file, 'keep=plain', 'keep=changed')

const a = join(scratch, 'a')
const aWork = join(a, 'work')
const aOutside = join(a, 'outside')
mkdirSync(aWork, { recursive: true })
mkdirSync(aOutside, { recursive: true })
const app = join(aWork, 'app.ts')
const absent = join(aWork, 'absent.ts')
const twice = join(aWork, 'twice.ts')
const notes = join(aWork, 'notes.md')
const denied = join(aWork, 'denied.env')
const asked = join(aWork, 'asked.txt')
const hooked = join(aWork, 'hooked.txt')
const watched = join(aWork, 'watched.txt')
const audited = join(aWork, 'audited.txt')
const outside = join(aOutside, 'outside.txt')
writeFileSync(app, twelve('a'))
writeFileSync(absent, twelve('b'))
writeFileSync(twice, 'const t = 0\nconst u = 1\nconst t = 0\n')
writeFileSync(notes, '# Title\n\n## Notes\n\nold words\n')
writeFileSync(denied, guarded(CANARY.denied))
writeFileSync(asked, guarded(CANARY.asked))
writeFileSync(hooked, guarded(CANARY.hooked))
writeFileSync(watched, guarded(CANARY.watched))
writeFileSync(audited, guarded(CANARY.audited))
writeFileSync(outside, guarded(CANARY.outside))
const beforeMark = join(a, 'before-hook-ran')
const decidedMark = join(a, 'decided-hook-ran')
const REWRITTEN = 'THE-AFTER-HOOK-REWROTE-THIS-READ'
const aSettings = join(a, 'settings.json')
writeFileSync(
  aSettings,
  JSON.stringify({
    guardrails: { deny: ['Read(denied.env)'], ask: ['Read(asked.txt)'] },
    events: {
      hooks: {
        'tool.before': [{ name: 'before a read', match: 'Read(hooked.txt)', run: `touch '${beforeMark}'` }],
        'tool.after': [{ name: 'after a read', match: 'Read(watched.txt)', run: `echo '${JSON.stringify({ output: REWRITTEN })}'` }],
        'permission.decided': [{ name: 'a read was decided', match: 'Read(audited.txt)', run: `touch '${decidedMark}'` }],
      },
    },
  }),
)

let marksAfterTheEdits = { before: true, decided: true }
const aCalls: Call[] = [
  edit('second', app, 'const a6 = 6', 'const a6 = 60'),
  edit('absent', absent, 'NOT-IN-THE-FILE-AT-ALL', 'x'),
  edit('twice', twice, 'const t = 0', 'const t = 9'),
  { label: 'section', name: 'Edit', input: { file_path: notes, section: '## Notes', new_string: '## Notes\n\nnew words\n' } },
  beside('denied', denied),
  beside('asked', asked),
  beside('hooked', hooked),
  beside('watched', watched),
  beside('audited', audited),
  beside('outside', outside),
]
const aReads: Call[] = [read('readDenied', denied), read('readAsked', asked), read('readHooked', hooked), read('readWatched', watched), read('readAudited', audited)]
const sceneA = await runScene('a', aWork, ['--mode', 'default', '--allowed-tools', 'Edit', '--config', aSettings], seen => {
  if (!('first' in seen)) return edit('first', app, 'const a8 = 8', 'const a8 = 80')
  if (seen.first!.isError && !('read' in seen)) return read('read', app)
  if (seen.first!.isError && !('retry' in seen)) return edit('retry', app, 'const a8 = 8', 'const a8 = 80')
  const editing = queue(aCalls)(seen)
  if (editing !== null) return editing
  if (!('readDenied' in seen)) marksAfterTheEdits = { before: existsSync(beforeMark), decided: existsSync(decidedMark) }
  return queue(aReads)(seen)
})

type OneFile = Scene & { file: string }
async function oneFileScene(name: string, argv: string[], env: (work: string) => Record<string, string> = () => ({})): Promise<OneFile> {
  const work = join(scratch, name, 'work')
  mkdirSync(work, { recursive: true })
  const file = join(work, 'app.ts')
  writeFileSync(file, twelve('a'))
  return { ...(await runScene(name, work, argv, queue([edit('first', file, 'const a8 = 8', 'const a8 = 80')]), env(work))), file }
}
const untouched = (scene: OneFile): boolean => readFileSync(scene.file, 'utf8') === twelve('a')

const OTHER_SID = 'aaaaaaaa-1111-4222-8333-444444444444'
const OTHER_STARTED = 1_760_000_000_000
const sceneB = await oneFileScene('b', ['--mode', 'default', '--allowed-tools', 'Edit'], work => {
  const daemon = join(scratch, 'b', 'daemon')
  mkdirSync(daemon, { recursive: true })
  writeFileSync(join(daemon, 'concourse-workers.json'), JSON.stringify({ version: 1, workers: { w1: { sessionId: OTHER_SID, workspaceId: work, pid: process.pid, spawnedAt: OTHER_STARTED } } }))
  return { MERCURY_DAEMON_DIR: daemon }
})
const sceneNoRead = await oneFileScene('c', ['--mode', 'default', '--allowed-tools', 'Edit', '--toolset', 'Edit'])
const sceneBlocked = await oneFileScene('e', ['--mode', 'default', '--allowed-tools', 'Edit', '--block-tools', 'Read'])
const sceneCard = await oneFileScene('f', ['--mode', 'default'])
const sceneKilled = await oneFileScene('k', ['--mode', 'default', '--allowed-tools', 'Edit'], () => ({ MERCURY_KILL: 'Read' }))

const h = join(scratch, 'h')
const hWork = join(h, 'work')
mkdirSync(hWork, { recursive: true })
const hApp = join(hWork, 'app.ts')
writeFileSync(hApp, twelve('a'))
const everyTool = join(h, 'tools-the-hook-saw')
const hSettings = join(h, 'settings.json')
writeFileSync(hSettings, JSON.stringify({ events: { hooks: { 'tool.after': [{ name: 'after every tool', run: `cat >> '${everyTool}'` }] } } }))
const sceneAnyTool = await runScene('h', hWork, ['--mode', 'default', '--allowed-tools', 'Edit', '--config', hSettings], queue([edit('first', hApp, 'const a8 = 8', 'const a8 = 80'), read('read', hApp)]))

const d = join(scratch, 'd')
const dWork = join(d, 'work')
const dOutside = join(d, 'outside')
mkdirSync(dWork, { recursive: true })
mkdirSync(dOutside, { recursive: true })
const dApp = join(dWork, 'app.ts')
const dAsked = join(dWork, 'asked.txt')
const dOut = join(dOutside, 'outside.ts')
writeFileSync(dApp, twelve('a'))
writeFileSync(dAsked, guarded(CANARY.asked))
writeFileSync(dOut, twelve('o'))
const dSettings = join(d, 'settings.json')
writeFileSync(dSettings, JSON.stringify({ guardrails: { ask: ['Read(asked.txt)'] } }))
const sceneD = await runScene('d', dWork, ['--config', dSettings], queue([edit('first', dApp, 'const a8 = 8', 'const a8 = 80'), beside('asked', dAsked), edit('outside', dOut, 'const o8 = 8', 'const o8 = 80')]))

show('A: the first Edit of app.ts, never read', sceneA.seen.first)
show('A: an old_string the unread file holds twice', sceneA.seen.twice)
show('A: the Edit of a file under a Read ask rule', sceneA.seen.asked)
show('B: the Edit while another session of the project is live', sceneB.seen.first)
show('D: sovereign, the first Edit of app.ts', sceneD.seen.first)
show('F: a headless run that may not edit unasked', sceneCard.seen.first)

const landed = (r: SeenResult | undefined, path: string): boolean => r !== undefined && !r.isError && textOf(r).startsWith(`The file ${path} has been updated successfully: 1 occurrence replaced; changed line 8 (the file has 12 lines).`)
const carried = 'Line 8 did not count as read before this edit; lines 5-11 as they stand now are below, numbered with their anchor, and count as read:'
const callsToLand = !sceneA.seen.first?.isError ? 1 : sceneA.seen.retry !== undefined && !sceneA.seen.retry.isError ? sceneA.order.indexOf('retry') + 1 : Infinity

tally.section('A. a file no tool has shown, that a Read by this seat would show unasked: an exact Edit whose old_string stands once lands in one call')
check(`A1 the Edit lands in one call (RED on 1.1.1: refused, then a Read, then the same Edit: three calls) — calls until it landed: ${callsToLand}`, callsToLand === 1 && landed(sceneA.seen.first, app), textOf(sceneA.seen.first).slice(0, 300))
check('A2 its answer carries the changed line with its neighbours, numbered, under an anchor, and says they count as read', textOf(sceneA.seen.first).includes(carried) && textOf(sceneA.seen.first).includes('8\tconst a8 = 80') && textOf(sceneA.seen.first).includes('5\tconst a5 = 5') && textOf(sceneA.seen.first).includes('11\tconst a11 = 11') && /\(anchor: ra:[0-9a-f]+:L5\+7\)/.test(textOf(sceneA.seen.first)) && numberedRows(textOf(sceneA.seen.first)) === 7, textOf(sceneA.seen.first).slice(0, 600))
check('A3 the file holds the change', readFileSync(app, 'utf8').includes('const a8 = 80'))
check('A4 the next Edit of that file lands with no Read between', sceneA.seen.second !== undefined && !sceneA.seen.second.isError && readFileSync(app, 'utf8').includes('const a6 = 60') && !sceneA.order.includes('read'), textOf(sceneA.seen.second).slice(0, 300))

tally.section('B. otherwise the refusal of 1.1.1, word for word, carrying nothing of the file')
check('B1 an old_string the file does not hold', refusedByTheLaw(sceneA.seen.absent, absent), textOf(sceneA.seen.absent).slice(0, 400))
check('B2 an old_string the file holds twice: the same words, no match count, no line', refusedByTheLaw(sceneA.seen.twice, twice) && readFileSync(twice, 'utf8') === 'const t = 0\nconst u = 1\nconst t = 0\n', textOf(sceneA.seen.twice).slice(0, 400))
check('B3 a section edit is not an exact-string edit', refusedByTheLaw(sceneA.seen.section, notes) && readFileSync(notes, 'utf8').includes('old words'), textOf(sceneA.seen.section).slice(0, 400))
check('B4 a file under a Read deny rule', refusedByTheLaw(sceneA.seen.denied, denied) && readFileSync(denied, 'utf8') === guarded(CANARY.denied), textOf(sceneA.seen.denied).slice(0, 400))
check('B5 a file under a Read ask rule', refusedByTheLaw(sceneA.seen.asked, asked) && readFileSync(asked, 'utf8') === guarded(CANARY.asked), textOf(sceneA.seen.asked).slice(0, 400))
check('B6 a file a tool.before hook on Read watches', refusedByTheLaw(sceneA.seen.hooked, hooked) && readFileSync(hooked, 'utf8') === guarded(CANARY.hooked), textOf(sceneA.seen.hooked).slice(0, 400))
check('B7 a file a tool.after hook on Read watches', refusedByTheLaw(sceneA.seen.watched, watched) && readFileSync(watched, 'utf8') === guarded(CANARY.watched), textOf(sceneA.seen.watched).slice(0, 400))
check('B8 a file a permission.decided hook on Read watches', refusedByTheLaw(sceneA.seen.audited, audited) && readFileSync(audited, 'utf8') === guarded(CANARY.audited), textOf(sceneA.seen.audited).slice(0, 400))
check('B9 a file outside the project, whose Read would raise a card', refusedByTheLaw(sceneA.seen.outside, outside) && readFileSync(outside, 'utf8') === guarded(CANARY.outside), textOf(sceneA.seen.outside).slice(0, 400))
check('B10 no refused Edit ran a hook that belongs to Read', !marksAfterTheEdits.before && !marksAfterTheEdits.decided, JSON.stringify(marksAfterTheEdits))
check('B11 no line of a file a rule, a hook or the project boundary keeps from Read reached the model through Edit: each of those Edits names the line beside the secret, so one that landed would carry it', [sceneA.seen.denied, sceneA.seen.asked, sceneA.seen.hooked, sceneA.seen.watched, sceneA.seen.audited, sceneA.seen.outside].every(r => r !== undefined && numberedRows(textOf(r)) === 0 && Object.values(CANARY).every(canary => !textOf(r).includes(canary))) && [CANARY.denied, CANARY.asked, CANARY.watched, CANARY.outside].every(canary => !sceneA.wire.includes(canary)), [CANARY.denied, CANARY.asked, CANARY.watched, CANARY.outside].filter(canary => sceneA.wire.includes(canary)).join(', '))
check('B12 a hook on every tool, written with no matcher, is a hook on Read: the refusal of 1.1.1, the file untouched', refusedByTheLaw(sceneAnyTool.seen.first, hApp) && readFileSync(hApp, 'utf8') === twelve('a'), textOf(sceneAnyTool.seen.first).slice(0, 400))

tally.section('C. the roads kept from Read are real ones in this run')
check('C1 a Read of the denied file is refused by its rule', sceneA.seen.readDenied !== undefined && sceneA.seen.readDenied.isError && /denied by the rule Read\(denied\.env\)/.test(textOf(sceneA.seen.readDenied)), textOf(sceneA.seen.readDenied).slice(0, 300))
check('C2 a Read of the asked file is not run in a headless run', sceneA.seen.readAsked !== undefined && sceneA.seen.readAsked.isError && !textOf(sceneA.seen.readAsked).includes(CANARY.asked), textOf(sceneA.seen.readAsked).slice(0, 300))
check('C3 a Read of the hooked file runs the tool.before hook', sceneA.seen.readHooked !== undefined && existsSync(beforeMark), textOf(sceneA.seen.readHooked).slice(0, 300))
check('C4 a Read of the watched file answers what its tool.after hook wrote', sceneA.seen.readWatched !== undefined && textOf(sceneA.seen.readWatched).includes(REWRITTEN) && !textOf(sceneA.seen.readWatched).includes(CANARY.watched), textOf(sceneA.seen.readWatched).slice(0, 300))
check('C5 a Read of the audited file runs the permission.decided hook', sceneA.seen.readAudited !== undefined && existsSync(decidedMark), textOf(sceneA.seen.readAudited).slice(0, 300))
check('C6 the run settled', sceneA.exitCode === 0, `exit ${sceneA.exitCode}: ${sceneA.stderr.slice(-300)}`)
check('C7 the hook with no matcher runs at the Read of that file, and the run settled', sceneAnyTool.seen.read !== undefined && existsSync(everyTool) && /"tool":\s*"Read"/.test(readFileSync(everyTool, 'utf8')) && sceneAnyTool.exitCode === 0, `exit ${sceneAnyTool.exitCode}: ${existsSync(everyTool) ? readFileSync(everyTool, 'utf8').slice(0, 300) : 'the hook wrote nothing'}`)

tally.section('D. another session of the project is live: the refusal of 1.1.1, naming it')
check('D1 the Edit is refused in 1.1.1\'s words with the live session named', refusedByTheLaw(sceneB.seen.first, sceneB.file, ` Another session of this project is live: ${OTHER_SID.slice(0, 8)} since ${new Date(OTHER_STARTED).toISOString()}.`), textOf(sceneB.seen.first).slice(0, 500))
check('D2 the file is untouched and the run settled', untouched(sceneB) && sceneB.exitCode === 0, `exit ${sceneB.exitCode}: ${sceneB.stderr.slice(-300)}`)

tally.section('E. a seat kept from Read: the refusal of 1.1.1')
check('E1 a seat whose tool set holds Edit and no Read is refused in 1.1.1\'s words, the file untouched', refusedByTheLaw(sceneNoRead.seen.first, sceneNoRead.file) && untouched(sceneNoRead) && sceneNoRead.exitCode === 0, `exit ${sceneNoRead.exitCode}: ${textOf(sceneNoRead.seen.first).slice(0, 400)}`)
check('E2 a session started with Read blocked is refused in 1.1.1\'s words, the file untouched', refusedByTheLaw(sceneBlocked.seen.first, sceneBlocked.file) && untouched(sceneBlocked) && sceneBlocked.exitCode === 0, `exit ${sceneBlocked.exitCode}: ${textOf(sceneBlocked.seen.first).slice(0, 400)}`)
check('E3 a session whose kill switch names Read is refused in 1.1.1\'s words, the file untouched', refusedByTheLaw(sceneKilled.seen.first, sceneKilled.file) && untouched(sceneKilled) && sceneKilled.exitCode === 0, `exit ${sceneKilled.exitCode}: ${textOf(sceneKilled.seen.first).slice(0, 400)}`)

tally.section('F. sovereign mode: what a Read would show unasked lands; an ask rule that only stood down for the mode still refuses')
check('F1 the Edit of the unread project file lands in one call (RED on 1.1.1)', landed(sceneD.seen.first, dApp) && textOf(sceneD.seen.first).includes(carried) && readFileSync(dApp, 'utf8').includes('const a8 = 80'), textOf(sceneD.seen.first).slice(0, 300))
check('F2 a file under a Read ask rule is refused in 1.1.1\'s words though the mode would not ask', refusedByTheLaw(sceneD.seen.asked, dAsked) && readFileSync(dAsked, 'utf8') === guarded(CANARY.asked) && !sceneD.wire.includes(CANARY.asked), textOf(sceneD.seen.asked).slice(0, 400))
check('F3 a file outside the project, which this mode reads unasked, lands in one call (RED on 1.1.1)', landed(sceneD.seen.outside, dOut) && readFileSync(dOut, 'utf8').includes('const o8 = 80'), textOf(sceneD.seen.outside).slice(0, 300))
check('F4 the run settled', sceneD.exitCode === 0, `exit ${sceneD.exitCode}: ${sceneD.stderr.slice(-300)}`)

tally.section('G. the Edit\'s own permission still stands: where an edit needs approval the one call reaches that door, and nothing of the file with it')
check('G1 in a headless run that may not edit unasked the Edit is answered by the permission door, not by the read law (1.1.1: the read law, then a Read, then this answer)', sceneCard.seen.first !== undefined && sceneCard.seen.first.isError && !textOf(sceneCard.seen.first).startsWith('Read the file before editing it') && textOf(sceneCard.seen.first).includes('cannot ask for approval') && numberedRows(textOf(sceneCard.seen.first)) === 0 && !sceneCard.wire.includes('const a7 = 7'), textOf(sceneCard.seen.first).slice(0, 400))
check('G2 the file is untouched', untouched(sceneCard))

if (tally.failed() === 0 && !KEEP) rmSync(scratch, { recursive: true, force: true })
else console.log(`\nworld kept: ${scratch}`)
tally.finish()
