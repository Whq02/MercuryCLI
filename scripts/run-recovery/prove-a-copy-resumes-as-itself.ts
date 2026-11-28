#!/usr/bin/env bun
;(globalThis as Record<string, unknown>).MACRO = { VERSION: '1.0.0' }

import { spawn } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { copyFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync } from 'node:fs'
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

const HINT = "a session file answers by its path as the session its name says, and the run writes into that session's file: walkTranscriptFile in src/sessions/resume/conversationRecovery.ts, which adopt in src/daemon/runner/resume.ts switches to"
const counts = { checks: 0, failures: 0 }
function check(label: string, ok: boolean, detail = ''): void {
  counts.checks++
  if (!ok) counts.failures++
  console.log(`  [${ok ? 'PASS' : 'FAIL'}] ${label}${ok ? '' : ` — ${detail === '' ? '' : `${detail.slice(0, 600)}; `}${HINT}`}`)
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
const api = await startFixtureApi(Array.from({ length: 24 }, (_, n) => ({ kind: 'text' as const, text: reply(n + 1) })))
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
function run(prompt: string, how: string[], from = cwd): Promise<Ran> {
  return new Promise(resolve => {
    const child = spawn(node, [DIST, 'run', prompt, ...how, '--model', MODEL, '--format', 'json'], { cwd: from, env, stdio: ['ignore', 'pipe', 'pipe'] })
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
function restored(): void {
  rmSync(project, { recursive: true, force: true })
  cpSync(snapshot, project, { recursive: true })
}
async function copyAt(kind: 'fork' | 'rewind'): Promise<Copy> {
  const rows = [...(await loadTranscriptFile(parentFile)).messages.values()]
  const chosen = rows.find(row => row.type === 'user' && j(row.message.content).includes(SECOND))
  if (chosen === undefined) throw new Error(`the parent's record holds no row for ${SECOND}`)
  const at = transcriptMessageIndex(parentFile, chosen.uuid)
  const made = createBranchSession({ sourceTranscriptPath: parentFile, forkOrdinal: kind === 'fork' ? at + 1 : at, boundaryKind: kind, cwd, providerOrigin: MODEL })
  if (!made.ok) throw new Error(`the copy was not made: ${made.reason}`)
  return { id: made.manifest.branchSessionId, file: made.branchTranscriptPath }
}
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
} finally {
  await api.close()
  removeScratch(scratch)
}

console.log(counts.failures === 0 ? `\nA COPY RESUMES AS ITSELF: ${counts.checks} checks hold` : `\n${counts.failures} of ${counts.checks} CHECKS FAILED`)
process.exit(counts.failures === 0 ? 0 : 1)
