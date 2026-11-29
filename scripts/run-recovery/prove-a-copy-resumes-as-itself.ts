#!/usr/bin/env bun
;(globalThis as Record<string, unknown>).MACRO = { VERSION: '1.0.0' }

import { spawn } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { copyFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, delimiter, dirname, join } from 'node:path'
import { distBuildInputs } from '../lib/distProvenance.ts'
import { startFixtureApi } from '../lib/fixtureApi.ts'
import { nodeBinPath } from '../lib/nodeBin.ts'
import { removeScratch } from '../lib/removeScratch.ts'
import { hostRunner } from '../lib/runnerHost.ts'

const ROOT = join(import.meta.dir, '..', '..')
const DIST = process.env.MERCURY_PROOF_DIST ?? join(ROOT, 'dist', 'mercury.mjs')
const built = process.env.MERCURY_PROOF_DIST === undefined ? distBuildInputs(ROOT) : { stale: false, line: '' }
if (!existsSync(DIST) || built.stale) {
  console.log(`❌ ${existsSync(DIST) ? built.line : `${DIST} is absent`}: build first (\`bun run build.ts\` in ${ROOT}), then run this proof again`)
  process.exit(1)
}

const scratch = realpathSync(mkdtempSync(join(tmpdir(), 'copy-resumes-')))
const home = join(scratch, 'home')
const cwd = join(scratch, 'project')
mkdirSync(join(home, '.mercury'), { recursive: true })
mkdirSync(cwd)
process.env.MERCURY_CONFIG_DIR = join(home, '.mercury')
process.env.MERCURY_CREDENTIAL_STORE = 'file'
delete process.env.NODE_ENV

const { enableConfigs } = await import('../../src/platform/settings/config.ts')
enableConfigs()
const { createBranchSession } = await import('../../src/sessions/branches/branchManifest.ts')
const { transcriptMessageIndex } = await import('../../src/sessions/transcripts/materialize.ts')
const { loadTranscriptFile } = await import('../../src/sessions/transcripts/sessionStorage.ts')
const { buildConcourseWorkerSpec } = await import('../../src/daemon/concourse-workers/concourseWorkers.ts')
const { RUNNER_PROTOCOL } = await import('../../src/daemon/runner-wire/methods.ts')

const HINT = "a session file answers by its path as the session its name says, and the run writes into that session's file: walkTranscriptFile in src/sessions/resume/conversationRecovery.ts, which adopt in src/daemon/runner/resume.ts switches to"
const WHOLE = "a copy is made whole once: the saved files its points name are brought under its own id and the rows it is owed (its brief, its model, mode and title, content replacements) are written under its own id, by completeBranchSession in src/sessions/branches/branchManifest.ts, which createBranchSession calls at its making and loadConversationForResume (src/sessions/resume/conversationRecovery.ts) at the first opening of a copy nobody sat in"
const counts = { checks: 0, failures: 0 }
function check(label: string, ok: boolean, detail = '', hint = HINT): void {
  counts.checks++
  if (!ok) counts.failures++
  console.log(`  [${ok ? 'PASS' : 'FAIL'}] ${label}${ok ? '' : ` — ${detail === '' ? '' : `${detail.slice(0, 600)}; `}${hint}`}`)
}
function section(title: string): void {
  console.log(`\n${title}`)
}
const j = (value: unknown): string => JSON.stringify(value) ?? ''
const guard = setTimeout(() => {
  console.log('\n❌ TIMEOUT — the proof exceeded 420s')
  process.exit(1)
}, 420_000)
guard.unref?.()

const MODEL = 'claude-opus-4-8'
const FIRST = 'PARENT first prompt.'
const SECOND = 'PARENT second prompt.'
const reply = (n: number): string => `REPLY-${String(n).padStart(2, '0')}.`
const BRIEF = 'ORIGIN-BRIEF-MARK stands in the brief.'
const ORIGIN_MODEL = 'claude-sonnet-4-6'
const ORIGIN_TITLE = 'ORIGIN-TITLE-MARK'
const CARRIED = ['model', 'mode', 'custom-title']
const tree = join(scratch, 'tree')
const note = join(tree, 'note.txt')
const keep = join(tree, 'keep.txt')
const reads = (file: string, mark: string) => ({ kind: 'tool_use' as const, name: 'Read', input: { file_path: file }, whenBody: mark })
const writes = (file: string, content: string, mark: string) => ({ kind: 'tool_use' as const, name: 'Write', input: { file_path: file, content }, whenBody: mark })
const says = (text: string, mark: string) => ({ kind: 'text' as const, text, whenBody: mark })
const api = await startFixtureApi([
  reads(note, 'STEP-P1'), writes(note, 'ONE\n', 'STEP-P1'), reads(keep, 'STEP-P1'), writes(keep, 'K1\n', 'STEP-P1'), says('STEP-REPLY-01.', 'STEP-P1'),
  writes(note, 'TWO\n', 'STEP-P2'), says('STEP-REPLY-02.', 'STEP-P2'),
  says('STEP-REPLY-03.', 'STEP-P3'),
  ...['STEP-C1', 'STEP-C2', 'STEP-C3', 'STEP-C4'].flatMap(mark => [reads(note, mark), writes(note, `${mark}\n`, mark), says('STEP-REPLY-COPY.', mark)]),
  ...Array.from({ length: 60 }, (_, n) => ({ kind: 'text' as const, text: reply(n + 1) })),
])
const node = nodeBinPath()
const env: Record<string, string> = {
  HOME: home,
  PATH: ['/usr/bin', '/bin', dirname(node)].join(delimiter),
  TERM: 'dumb',
  MERCURY_CONFIG_DIR: join(home, '.mercury'),
  MERCURY_DAEMON_DIR: join(home, 'daemon'),
  MERCURY_TMPDIR: join(scratch, 'tmp'),
  MERCURY_CREDENTIAL_STORE: 'file',
  MERCURY_LOCAL_PROBE_TARGETS: 'none',
  MERCURY_DISABLE_NONESSENTIAL_TRAFFIC: '1',
  MERCURY_VERIFY_EVIDENCE: '0',
  MERCURY_TRUST_DIALOG_ACCEPTED: '1',
  ANTHROPIC_API_KEY: 'fixture-key-000',
  ANTHROPIC_BASE_URL: api.url,
}

type Ran = { exit: number | null; session: string; said: string; stderr: string }
function saidOf(marker: string): string {
  const request = api.messageRequests().findLast(entry => entry.raw.includes(marker))
  if (request === undefined) return ''
  return (JSON.parse(request.raw) as { messages: Array<{ role: string; content: unknown }> }).messages.map(message => `${message.role}:${j(message.content).replace(/<system-reminder>.*?<\/system-reminder>/g, '')}`).join('\n')
}
function run(prompt: string, how: string[], from = cwd, model: string | null = MODEL): Promise<Ran> {
  return new Promise(resolve => {
    const child = spawn(node, [DIST, 'run', prompt, ...how, ...(model === null ? [] : ['--model', model]), '--format', 'json'], { cwd: from, env, stdio: ['ignore', 'pipe', 'pipe'] })
    let stdout = ''
    let stderr = ''
    child.stdout.on('data', chunk => (stdout += String(chunk)))
    child.stderr.on('data', chunk => (stderr += String(chunk)))
    const killer = setTimeout(() => child.kill('SIGKILL'), 90_000)
    child.on('close', exit => {
      clearTimeout(killer)
      let session = ''
      try {
        session = String((JSON.parse(stdout.trim().split('\n').at(-1) ?? '{}') as { session_id?: unknown }).session_id ?? '')
      } catch {
        session = ''
      }
      resolve({ exit, session, said: saidOf(prompt), stderr: stderr.slice(-300) })
    })
  })
}
function fileOf(dir: string, name: string): string | undefined {
  if (!existsSync(dir)) return undefined
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      const found = fileOf(join(dir, entry.name), name)
      if (found !== undefined) return found
    } else if (entry.name === name) return join(dir, entry.name)
  }
  return undefined
}
const bytesOf = (file: string): string => createHash('sha256').update(readFileSync(file)).digest('hex')
const holds = (file: string, words: string): boolean => existsSync(file) && readFileSync(file, 'utf8').includes(words)
const onward = (): string => `ONWARD-${randomUUID().slice(0, 8)} prompt.`

type Copy = { id: string; file: string }
let parent = ''
let parentFile = ''
let project = ''
let asWritten = ''
const snapshot = join(scratch, 'the-project-as-the-parent-left-it')
function restored(dir = project, from = snapshot): void {
  rmSync(dir, { recursive: true, force: true })
  cpSync(from, dir, { recursive: true })
}
async function ordinalOf(kind: 'fork' | 'rewind' | 'end', source: string, words: string, where: string): Promise<number> {
  if (kind === 'end') {
    const past = createBranchSession({ sourceTranscriptPath: source, forkOrdinal: Number.MAX_SAFE_INTEGER, boundaryKind: 'fork', cwd: where, providerOrigin: MODEL })
    return Number(/1\.\.(\d+)/.exec(past.ok ? '' : past.reason)?.[1] ?? 0)
  }
  const rows = [...(await loadTranscriptFile(source)).messages.values()]
  const chosen = rows.find(row => row.type === 'user' && j(row.message.content).includes(words))
  if (chosen === undefined) throw new Error(`the parent's record holds no row for ${words}`)
  const at = transcriptMessageIndex(source, chosen.uuid)
  return kind === 'fork' ? at + 1 : at
}
async function copyAt(kind: 'fork' | 'rewind' | 'end', source = parentFile, words = SECOND, where = cwd): Promise<Copy> {
  const made = createBranchSession({ sourceTranscriptPath: source, forkOrdinal: await ordinalOf(kind, source, words, where), boundaryKind: kind === 'rewind' ? 'rewind' : 'fork', cwd: where, providerOrigin: MODEL })
  if (!made.ok) throw new Error(`the copy was not made: ${made.reason}`)
  return { id: made.manifest.branchSessionId, file: made.branchTranscriptPath }
}
type Host = ReturnType<typeof hostRunner>
const sleep = (ms: number): Promise<void> => new Promise(done => setTimeout(done, ms))
const store = (id: string): string => join(home, '.mercury', 'file-history', id)
const stored = (id: string): string[] => (existsSync(store(id)) ? readdirSync(store(id)).sort().map(name => `${name}:${bytesOf(join(store(id), name)).slice(0, 12)}`) : [])
const ownRows = (file: string, id: string, kind: string): number => readFileSync(file, 'utf8').split('\n').filter(line => line.includes(`"sessionId":"${id}"`) && line.includes(`"metaKind":"${kind}"`)).length
const briefSent = (marker: string): boolean => {
  const request = api.messageRequests().findLast(entry => entry.raw.includes(marker))
  return request !== undefined && j((JSON.parse(request.raw) as { system?: unknown }).system).includes(BRIEF)
}
const modelSent = (marker: string): string => {
  const request = api.messageRequests().findLast(entry => entry.raw.includes(marker))
  return request === undefined ? 'no request' : String((JSON.parse(request.raw) as { model?: unknown }).model)
}
function seated(argv: string[], extra: Record<string, string | undefined> = {}, model = MODEL): Host {
  const host = hostRunner({ dist: DIST, node, cwd: tree, home: env.MERCURY_CONFIG_DIR, env: { ...env, ...extra }, argv: ['--model', model, '--mode', 'sovereign', ...argv] })
  host.onAsk(() => ({ outcome: 'allow' }))
  return host
}
function worker(sessionId: string, resume: boolean, runnerArgv: string[] = [], model = MODEL, title?: string): Host {
  const spec = buildConcourseWorkerSpec({ runnerId: 'concourse-w1', workspaceId: tree, modelKey: model, sessionId, resume, runnerArgv, ...(title === undefined ? {} : { title }) })
  return seated(['--host-brief-add', spec.appendSystemPrompt, ...(spec.extraArgv ?? [])], { ...spec.extraEnv, MERCURY_CONCOURSE_WORKER: '1' }, model)
}
async function turn(host: Host, prompt: string, id: string): Promise<Record<string, unknown>> {
  const from = host.rows.length
  await host.prompt(prompt, { id })
  return host.waitFor(`the outcome of ${prompt}`, row => row.type === 'outcome' && host.rows.indexOf(row) >= from, 120_000)
}
const rewound = (host: Host, id: string): Promise<{ outcome?: unknown; refusal?: unknown }> =>
  host.request('session/rewind', { user_message_id: id, mode: 'code', dry_run: false }, 40_000).catch((error: unknown) => ({ outcome: String(error).slice(0, 200) }))
const noteNow = (): string => readFileSync(note, 'utf8')
function itsOwn(label: string, copy: Copy, ran: Ran, prompt: string): void {
  check(`${label}: the run answers the copy's own session id`, ran.exit === 0 && ran.session === copy.id, `exit ${ran.exit}; it answered ${ran.session === parent ? "the parent's id" : j(ran.session)} ${ran.stderr}`)
  check(`${label}: the parent's file is byte for byte as it was, and the new turn stands in the copy's file`, bytesOf(parentFile) === asWritten && holds(copy.file, prompt) && !holds(parentFile, prompt), `the parent's file ${bytesOf(parentFile) === asWritten ? 'is unchanged' : 'CHANGED'}; the new prompt is in the copy's file: ${holds(copy.file, prompt)}, in the parent's: ${holds(parentFile, prompt)}`)
}

try {
  parent = randomUUID()
  const first = await run(FIRST, ['--session-id', parent])
  const second = await run(SECOND, ['--resume', parent])
  parentFile = fileOf(join(home, '.mercury', 'projects'), `${parent}.jsonl`) ?? ''
  if (parentFile === '') throw new Error(`the parent session wrote no file: exits ${first.exit} and ${second.exit} ${first.stderr} ${second.stderr}`)
  project = dirname(parentFile)
  cpSync(project, snapshot, { recursive: true })
  asWritten = bytesOf(parentFile)

  section("§1 the picker's branch (a copy that ends on the chosen prompt), nobody sat in it: resumed headless by its file")
  {
    const copy = await copyAt('fork')
    const rows = [...(await loadTranscriptFile(copy.file)).messages.values()]
    check("control: the copy's rows carry the parent's session id and none carries its own, and the file is named by the copy's own", rows.some(row => row.sessionId === parent) && !rows.some(row => row.sessionId === copy.id) && basename(copy.file) === `${copy.id}.jsonl` && copy.id !== parent, j([...new Set(rows.map(row => row.sessionId))]))
    const one = onward()
    const ran = await run(one, ['--resume', copy.file])
    itsOwn('by its file', copy, ran, one)
    check("by its file: the conversation sent is the copy's: the first turn and the chosen prompt, without the answer the parent went on to get", ran.said.includes(FIRST) && ran.said.includes(reply(1)) && ran.said.includes(SECOND) && !ran.said.includes(reply(2)), ran.said.slice(0, 500))
    const two = onward()
    const again = await run(two, ['--resume', copy.file])
    check('by its file a second time: the same session, and the first resumed turn is in the conversation', again.exit === 0 && again.session === copy.id && again.said.includes(one) && bytesOf(parentFile) === asWritten, `it answered ${again.session === parent ? "the parent's id" : j(again.session)}; the first resumed turn is in the request: ${again.said.includes(one)}`)
    const later = onward()
    const source = await run(later, ['--resume', parent])
    check('the parent, resumed afterwards by its id, ends on its own last answer and holds no turn of the copy', source.exit === 0 && source.session === parent && source.said.includes(reply(2)) && !source.said.includes(one) && !source.said.includes(two), `it answered ${j(source.session)}; its own last answer is in the request: ${source.said.includes(reply(2))}; the copy's turns: ${source.said.includes(one)}, ${source.said.includes(two)}`)
  }

  section("§2 the picker's rerun (a copy that stops before the chosen prompt), nobody sat in it: resumed headless by its file")
  {
    restored()
    const copy = await copyAt('rewind')
    const one = onward()
    const ran = await run(one, ['--resume', copy.file])
    itsOwn('by its file', copy, ran, one)
    check("by its file: the conversation sent is the copy's: the first turn, and neither the chosen prompt nor its answer", ran.said.includes(FIRST) && ran.said.includes(reply(1)) && !ran.said.includes(SECOND) && !ran.said.includes(reply(2)), ran.said.slice(0, 500))
  }

  section('§3 the Session Manager opens the copy: a session worker started cold to resume its id, in the home the daemon pins')
  {
    restored()
    const copy = await copyAt('rewind')
    const spec = buildConcourseWorkerSpec({ runnerId: 'concourse-w1', workspaceId: cwd, modelKey: MODEL, sessionId: copy.id, resume: true, runnerArgv: [] })
    check("control: the worker is told to resume the copy's id and its home is pinned to the folder both files are in", j(spec.extraArgv) === j(['--resume', copy.id]) && spec.extraEnv?.MERCURY_SESSION_HOME === project, j({ argv: spec.extraArgv, home: spec.extraEnv?.MERCURY_SESSION_HOME, project }))
    const host = hostRunner({ dist: DIST, node, cwd, home: env.MERCURY_CONFIG_DIR, env: { ...env, ...spec.extraEnv, MERCURY_CONCOURSE_WORKER: '1' }, argv: ['--model', MODEL, '--host-brief-add', spec.appendSystemPrompt, ...(spec.extraArgv ?? [])] })
    const one = onward()
    try {
      await host.initialize({}, 90_000)
      await host.prompt(one)
      const outcome = await host.waitFor('the outcome of the resumed turn', row => row.type === 'outcome', 90_000)
      await host.stop(20_000)
      check("the turn's rows carry the copy's own session id", outcome.status === 'completed' && outcome.session_id === copy.id, `the turn ended ${String(outcome.status)} as ${outcome.session_id === parent ? "the parent's id" : j(outcome.session_id)}`)
      check("the parent's file is byte for byte as it was, and the new turn stands in the copy's file", bytesOf(parentFile) === asWritten && holds(copy.file, one) && !holds(parentFile, one), `the parent's file ${bytesOf(parentFile) === asWritten ? 'is unchanged' : 'CHANGED'}; the new prompt is in the copy's file: ${holds(copy.file, one)}, in the parent's: ${holds(parentFile, one)}`)
    } finally {
      await host.stop().catch(() => null)
    }
  }

  section('§4 a plain copy of the file under another id, made by hand: the same law')
  {
    restored()
    const copy: Copy = { id: randomUUID(), file: '' }
    copy.file = join(project, `${copy.id}.jsonl`)
    copyFileSync(parentFile, copy.file)
    const one = onward()
    itsOwn('by its file', copy, await run(one, ['--resume', copy.file]), one)
  }

  section('§5 what reads right today stays as it is')
  {
    restored()
    const copy = await copyAt('fork')
    const one = onward()
    const byId = await run(one, ['--resume', copy.id])
    check("the copy by its id: the copy's own session, the parent's file untouched", byId.exit === 0 && byId.session === copy.id && bytesOf(parentFile) === asWritten && holds(copy.file, one), `it answered ${j(byId.session)} ${byId.stderr}`)
    restored()
    await copyAt('fork')
    const two = onward()
    const last = await run(two, ['-c'])
    check('run -c beside a copy nobody sat in continues the conversation last used, the parent', last.exit === 0 && last.session === parent && last.said.includes(reply(2)) && holds(parentFile, two), `it answered ${j(last.session)}; the parent's last answer is in the request: ${last.said.includes(reply(2))}`)
    restored()
    const three = onward()
    const own = await run(three, ['--resume', parentFile])
    check("the parent by its own file: the parent's session, and the turn goes into its file", own.exit === 0 && own.session === parent && holds(parentFile, three), `it answered ${j(own.session)} ${own.stderr}`)
    restored()
    const elsewhere = join(scratch, 'kept-elsewhere')
    mkdirSync(elsewhere)
    copyFileSync(parentFile, join(elsewhere, 'kept.jsonl'))
    const four = onward()
    const named = await run(four, ['--resume', join(elsewhere, 'kept.jsonl')])
    check("a file whose name is no session's id answers the session its rows carry, as before", named.exit === 0 && named.session === parent && bytesOf(parentFile) === asWritten, `it answered ${j(named.session)} ${named.stderr}`)
  }

  section('§6 a copy is whole: a parent that saved its files at each prompt and has a brief of its own; its copies by every door')
  {
    mkdirSync(tree)
    writeFileSync(note, 'ZERO\n')
    writeFileSync(keep, 'K0\n')
    const origin = randomUUID()
    const points = { first: randomUUID(), second: randomUUID(), third: randomUUID() }
    const seat = worker(origin, false, ['--brief-add', BRIEF], ORIGIN_MODEL, ORIGIN_TITLE)
    try {
      await seat.initialize({}, 90_000)
      for (const [id, words] of [[points.first, 'STEP-P1'], [points.second, 'STEP-P2'], [points.third, 'STEP-P3']] as const) {
        await sleep(2_600)
        await turn(seat, `ORIGIN prompt ${words}.`, id)
      }
    } finally {
      await seat.stop(20_000).catch(() => null)
    }
    const originFile = fileOf(join(home, '.mercury', 'projects'), `${origin}.jsonl`) ?? ''
    if (originFile === '') throw new Error('the hosted parent wrote no file')
    const originProject = dirname(originFile)
    const originSnapshot = join(scratch, 'the-project-as-the-origin-left-it')
    cpSync(originProject, originSnapshot, { recursive: true })
    const originBytes = bytesOf(originFile)
    const originStore = stored(origin)
    const untouched = (): boolean => bytesOf(originFile) === originBytes && j(stored(origin)) === j(originStore)
    const left = (): string => `the parent's file ${bytesOf(originFile) === originBytes ? 'is unchanged' : 'CHANGED'}; its saved files ${j(stored(origin)) === j(originStore) ? 'are unchanged' : 'CHANGED'}`
    check("control: the parent's brief is in its system text, it saved its files at its prompts, and it left note.txt at its second write", briefSent('STEP-P3') && originStore.length >= 4 && noteNow() === 'TWO\n' && readFileSync(keep, 'utf8') === 'K1\n', `${originStore.length} saved files; note.txt ${j(noteNow())}; the brief sent: ${briefSent('STEP-P3')}`, WHOLE)
    const recorded = CARRIED.filter(kind => ownRows(originFile, origin, kind) > 0)
    check("control: the parent ran a model that is not the default and has a title, and its file records both under its id", modelSent('STEP-P3') === ORIGIN_MODEL && recorded.includes('model') && recorded.includes('custom-title') && holds(originFile, ORIGIN_TITLE), `its requests name ${modelSent('STEP-P3')}; its file records ${j(recorded)}`, WHOLE)

    let copy = await copyAt('fork', originFile, 'STEP-P3', tree)
    check("the copy as made holds, under its own id, the saved files its points name (each the parent's bytes) and the parent's brief once", stored(copy.id).length > 0 && stored(copy.id).every(blob => originStore.includes(blob)) && ownRows(copy.file, copy.id, 'session-brief-add') === 1, `${stored(copy.id).length} saved files under its id; ${ownRows(copy.file, copy.id, 'session-brief-add')} brief rows under its id`, WHOLE)
    check("the copy as made holds, under its own id, the model, the mode and the title the parent recorded", recorded.length > 0 && j(CARRIED.filter(kind => ownRows(copy.file, copy.id, kind) > 0)) === j(recorded), `under its id: ${j(CARRIED.filter(kind => ownRows(copy.file, copy.id, kind) > 0))}; the parent recorded ${j(recorded)}`, WHOLE)
    let host = worker(copy.id, true)
    try {
      await host.initialize({}, 90_000)
      const own = randomUUID()
      const outcome = await turn(host, 'COPY prompt STEP-C1.', own)
      check("the Session Manager's cold road: the copy answers as itself, the brief in its system text, and its turn writes the tree", outcome.session_id === copy.id && briefSent('STEP-C1') && noteNow() === 'STEP-C1\n', `it answered ${outcome.session_id === origin ? "the parent's id" : j(outcome.session_id)}; the brief sent: ${briefSent('STEP-C1')}; note.txt ${j(noteNow())}`, WHOLE)
      const toOwn = await rewound(host, own)
      check("by that road a rewind of code to the copy's OWN prompt restores the tree it had then", toOwn.outcome === 'applied' && noteNow() === 'TWO\n', `${j(toOwn).slice(0, 300)}; note.txt ${j(noteNow())}`, WHOLE)
      const toSecond = await rewound(host, points.second)
      check("and to a prompt of THE PARENT's restores the tree the parent had then", toSecond.outcome === 'applied' && noteNow() === 'ONE\n' && readFileSync(keep, 'utf8') === 'K1\n', `${j(toSecond).slice(0, 300)}; note.txt ${j(noteNow())}`, WHOLE)
    } finally {
      await host.stop(20_000).catch(() => null)
    }
    check("after those rewinds the parent's file and its saved files are byte for byte as they were", untouched(), left(), WHOLE)
    host = worker(copy.id, true)
    try {
      await host.initialize({}, 90_000)
      await turn(host, 'COPY prompt STEP-C2.', randomUUID())
      check('the same copy opened a SECOND time by that road still has the brief', briefSent('STEP-C2'), `the brief sent: ${briefSent('STEP-C2')}`, WHOLE)
    } finally {
      await host.stop(20_000).catch(() => null)
    }

    restored(originProject, originSnapshot)
    copy = await copyAt('fork', originFile, 'STEP-P3', tree)
    host = seated(['--resume', copy.file])
    try {
      await host.peer.request('initialize', { protocol: RUNNER_PROTOCOL, host: { name: 'prove-a-copy-resumes-as-itself', version: '0' }, capabilities: { holds_asks: true, elicitation: false, partial_rows: false }, file_checkpoints: true }, { deadlineMs: 90_000 })
      const before = noteNow()
      const own = randomUUID()
      await turn(host, 'COPY prompt STEP-C3.', own)
      const wrote = noteNow()
      const toOwn = await rewound(host, own)
      const afterOwn = noteNow()
      const toSecond = await rewound(host, points.second)
      check("by its FILE, a hosted run that asks for file checkpoints: a rewind of code to the copy's own prompt and one to a prompt of the parent's both restore", wrote === 'STEP-C3\n' && toOwn.outcome === 'applied' && afterOwn === before && toSecond.outcome === 'applied' && noteNow() === 'ONE\n', `its turn left ${j(wrote)}; to its own prompt ${j(toOwn).slice(0, 200)} left ${j(afterOwn)} (before the turn: ${j(before)}); to the parent's ${j(toSecond).slice(0, 200)} left ${j(noteNow())}`, WHOLE)
    } finally {
      await host.stop(20_000).catch(() => null)
    }
    check("after those rewinds the parent's file and its saved files are byte for byte as they were", untouched(), left(), WHOLE)
    const again = onward()
    await run(again, ['--resume', copy.file], tree)
    const byItsId = onward()
    await run(byItsId, ['--resume', copy.id], tree)
    check('the same copy by its file a SECOND time, and then by its id: the brief is in its system text both times', briefSent(again) && briefSent(byItsId), `by its file again: ${briefSent(again)}; by its id: ${briefSent(byItsId)}`, WHOLE)

    restored(originProject, originSnapshot)
    copy = await copyAt('fork', originFile, 'STEP-P3', tree)
    const fresh = onward()
    const ranFresh = await run(fresh, ['--resume', copy.id], tree, null)
    check('a copy nobody sat in, by its id: it answers as itself with the brief in its system text', ranFresh.exit === 0 && ranFresh.session === copy.id && briefSent(fresh), `it answered ${j(ranFresh.session)}; the brief sent: ${briefSent(fresh)} ${ranFresh.stderr}`, WHOLE)
    check("and, given no model, its request names the model the parent recorded: one answer by its id as by its file", modelSent(fresh) === ORIGIN_MODEL, `its request names ${modelSent(fresh)}`, WHOLE)
    const byFile = onward()
    await run(byFile, ['--resume', copy.file], tree, null)
    check('the same copy by its file, given no model: the same model', modelSent(byFile) === ORIGIN_MODEL, `its request names ${modelSent(byFile)}`, WHOLE)

    restored(originProject, originSnapshot)
    const older: Copy = { id: randomUUID(), file: '' }
    older.file = join(originProject, `${older.id}.jsonl`)
    copyFileSync(originFile, older.file)
    const opened = onward()
    const ranOlder = await run(opened, ['--resume', older.id], tree, null)
    check('a copy made without them (the file copied plain under another id, as an older build left its copies), at its first opening by its id: the brief is there, written under its own id once', ranOlder.exit === 0 && ranOlder.session === older.id && briefSent(opened) && ownRows(older.file, older.id, 'session-brief-add') === 1, `it answered ${j(ranOlder.session)}; the brief sent: ${briefSent(opened)}; ${ownRows(older.file, older.id, 'session-brief-add')} brief rows under its id ${ranOlder.stderr}`, WHOLE)
    check("and, given no model, that first opening names the model the parent recorded, with the parent's title under its own id", modelSent(opened) === ORIGIN_MODEL && ownRows(older.file, older.id, 'custom-title') > 0, `its request names ${modelSent(opened)}; ${ownRows(older.file, older.id, 'custom-title')} title rows under its id`, WHOLE)
    host = worker(older.id, true)
    try {
      await host.initialize({}, 90_000)
      await turn(host, 'COPY prompt STEP-C4.', randomUUID())
      const wrote = noteNow()
      const back = await rewound(host, points.second)
      check("and its points restore from its own store: after a turn of its own that writes the tree, a rewind of code to a prompt of the parent's", wrote === 'STEP-C4\n' && back.outcome === 'applied' && noteNow() === 'ONE\n', `its turn left ${j(wrote)}; ${j(back).slice(0, 300)}; note.txt ${j(noteNow())}`, WHOLE)
    } finally {
      await host.stop(20_000).catch(() => null)
    }
    check("after it the parent's file and its saved files are byte for byte as they were", untouched(), left(), WHOLE)

    restored(originProject, originSnapshot)
    copy = await copyAt('end', originFile, '', tree)
    const tied = onward()
    const ranTied = await run(tied, ['-c'], tree)
    check("run -c beside a copy that ends on the parent's own last row and was written after it: the session last used is the parent, and it is continued", ranTied.exit === 0 && ranTied.session === origin && holds(originFile, tied) && !holds(copy.file, tied), `it answered ${ranTied.session === copy.id ? "the copy's id" : j(ranTied.session)}; the turn is in the parent's file: ${holds(originFile, tied)}, in the copy's: ${holds(copy.file, tied)} ${ranTied.stderr}`, 'at a tie on last use run -c continues the session that was made first, never a copy nobody has sat in: the continue branch of loadInitialMessages in src/daemon/runner/resume.ts')
  }
} finally {
  await api.close()
  removeScratch(scratch)
}

console.log(counts.failures === 0 ? `\nA COPY RESUMES AS ITSELF: ${counts.checks} checks hold` : `\n${counts.failures} of ${counts.checks} CHECKS FAILED`)
process.exit(counts.failures === 0 ? 0 : 1)
