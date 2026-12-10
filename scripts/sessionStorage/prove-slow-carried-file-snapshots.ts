import { createHash, randomUUID } from 'node:crypto'
import { appendFileSync, closeSync, existsSync, openSync, readdirSync, readFileSync, readSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { dist, sceneRoot } from '../hooks/lib/runDoor.ts'
import { spawnDirect } from '../lib/cutRun.ts'
import { startFixtureApi, type CapturedRequest, type ScriptedTurn } from '../lib/fixtureApi.ts'
import { removeScratch } from '../lib/removeScratch.ts'
import { encodeSeedTranscript } from '../lib/seedTranscript.ts'

const PLANTED_BYTES = 320 * 1024 * 1024
const TRACKED_FILES = 2600
const FIRST_REQUEST_MS = 60_000
const PEAK_MB = 700
const LIVE_AFTER_FOLD_BYTES = 8 * 1024 * 1024

let failed = 0
function check(label: string, ok: boolean, detail: string): void {
  if (!ok) failed++
  console.log(`${ok ? 'PASS' : 'FAIL'} ${label}${ok ? '' : `: ${detail}`}`)
}

const paths = sceneRoot('carried-file-snapshots-')
const probe = join(paths.root, 'peak.cjs')
writeFileSync(probe, "process.on('exit', () => { require('node:fs').appendFileSync(process.env.PEAK_FILE, process.resourceUsage().maxRSS + '\\n') })\n")
writeFileSync(join(paths.home, 'settings.json'), '{}')

type Run = { code: number | null; firstRequestMs: number | null; peakMb: number; wire: CapturedRequest[]; stdout: string; stderr: string }

const long = (mark: string): string => `${Array.from({ length: 1024 }, (_, index) => createHash('sha256').update(`${mark}${index}`).digest('hex')).join('\n')}\n${mark}`
const answer = (mark: string, inputTokens: number): ScriptedTurn => ({ kind: 'text', text: long(mark), usage: { input_tokens: inputTokens, output_tokens: 24_000 } })
const summary = (words: string): ScriptedTurn => ({ kind: 'text', text: `Where Work Stands: ${words}`, usage: { input_tokens: 59_000, output_tokens: 40 } })
const LATER = ['fourth', 'fifth', 'sixth', 'seventh']
const fixture = await startFixtureApi([
  answer('FIRST-ANSWER', 35_000),
  answer('SECOND-ANSWER', 60_000),
  summary('two long answers were given; nothing is open.'),
  { kind: 'text', text: 'BESIDE-ANSWER' },
  answer('THIRD-ANSWER', 60_000),
  ...LATER.map((word, at) => answer(`${word.toUpperCase()}-ANSWER`, 84_000 + at * 24_000)),
  summary('seven long answers were given; nothing is open.'),
  { kind: 'text', text: 'EIGHTH-ANSWER' },
])

async function run(args: string[], prompt: string): Promise<Run> {
  const before = fixture.messageRequests().length
  const peakFile = join(paths.root, `peak-${randomUUID()}`)
  const started = Date.now()
  let firstRequestMs: number | null = null
  void fixture.messageRequestStarted(before + 1).then(() => { firstRequestMs = Date.now() - started })
  const door = spawnDirect('node', [dist, 'run', '--format', 'rows', ...args, prompt], {
    cwd: paths.cwd,
    env: {
      ...process.env,
      MERCURY_CONFIG_DIR: paths.home,
      MERCURY_CREDENTIAL_STORE: 'file',
      ANTHROPIC_API_KEY: 'proof-key-ci-gate-not-a-real-key',
      ANTHROPIC_BASE_URL: fixture.url,
      MERCURY_LOCAL_PROBE_TARGETS: 'none',
      MERCURY_TRUST_DIALOG_ACCEPTED: '1',
      NODE_OPTIONS: `${process.env.NODE_OPTIONS ?? ''} --require ${JSON.stringify(probe)}`.trim(),
      PEAK_FILE: peakFile,
    },
  })
  const guard = setTimeout(() => { door.cut('SIGKILL') }, 180_000)
  const { code, stdout, stderr } = await door.done
  clearTimeout(guard)
  const wire = fixture.messageRequests().slice(before)
  const peaks = existsSync(peakFile) ? readFileSync(peakFile, 'utf8').split('\n').filter(Boolean).map(Number) : []
  return { code, firstRequestMs, peakMb: peaks.length === 0 ? Infinity : Math.round(Math.max(...peaks) / 1024), wire, stdout, stderr }
}

function transcriptOf(session: string): string {
  const projects = join(paths.home, 'projects')
  for (const dir of readdirSync(projects)) {
    const file = join(projects, dir, `${session}.jsonl`)
    if (existsSync(file)) return file
  }
  throw new Error(`no transcript for ${session}`)
}

function firstLineOf(file: string): string {
  const fd = openSync(file, 'r')
  try {
    const head = Buffer.alloc(4096)
    const n = readSync(fd, head, 0, head.length, 0)
    return head.toString('utf8', 0, head.subarray(0, n).indexOf(10))
  } finally { closeSync(fd) }
}

function plantSnapshots(file: string, session: string): number {
  const text = readFileSync(file, 'utf8')
  const nl = text.indexOf('\n')
  const header = JSON.parse(text.slice(0, nl)) as { annotations: { historyPart: number; before: number; carry: number; boundary: string } }
  const trackedFileBackups: Record<string, unknown> = {}
  for (let index = 0; index < TRACKED_FILES; index++) {
    const key = `src/area-${index % 97}/module-${index}/a-tracked-source-file-${index}.ts`
    trackedFileBackups[key] = { backupFileName: `${createHash('sha256').update(key).digest('hex').slice(0, 16)}@v${1 + (index % 7)}`, version: 1 + (index % 7), backupTime: '2026-11-01T10:00:00.000Z', sourceSize: 1000 + index, sourceMtimeMs: 1_796_000_000_000 + index, sourceMode: 33188 }
  }
  const messageId = randomUUID()
  const template = encodeSeedTranscript([{ type: 'file-history-snapshot', messageId, snapshot: { messageId, trackedFileBackups, timestamp: '2026-11-01T10:00:00.000Z' }, isSnapshotUpdate: false }], session)
  const recordId = (JSON.parse(template) as { recordId: string }).recordId
  const count = Math.ceil(PLANTED_BYTES / Buffer.byteLength(template))
  header.annotations.carry += count * Buffer.byteLength(template)
  writeFileSync(file, `${JSON.stringify(header)}\n`)
  for (let index = 0; index < count; index++) appendFileSync(file, template.replaceAll(messageId, randomUUID()).replace(recordId, randomUUID()))
  appendFileSync(file, text.slice(nl + 1))
  return count
}

try {
  const opened = await run([], 'first prompt')
  const session = String(opened.stdout.split('\n').filter(Boolean).map(line => JSON.parse(line) as Record<string, unknown>).find(row => row.type === 'session')?.session_id ?? '')
  const resume = ['--resume', session]
  const second = await run(resume, 'second prompt')
  const folded = await run(resume, '/compact')
  const file = transcriptOf(session)
  const sealed = firstLineOf(file).includes('"historyPart":1')
  check('the scene: a real session of two turns folds once, and its live transcript opens with the part header a fold leaves', opened.code === 0 && second.code === 0 && folded.code === 0 && sealed, `rc ${opened.code}/${second.code}/${folded.code}; first line ${firstLineOf(file).slice(0, 160)}; ${folded.stdout.slice(-400)} ${folded.stderr.slice(-400)}`)
  const planted = plantSnapshots(file, session)
  const plantedMb = Math.round(statSync(file).size / 1024 / 1024)
  console.log(`planted ${planted} file-history snapshots of ${TRACKED_FILES} files each, of messages that are no longer on the conversation, in front of the boundary: the transcript is ${plantedMb} MB`)

  const beside = await run([], 'a new session beside it')
  check(`a new session in that project sends its first request within ${FIRST_REQUEST_MS / 1000} s and stays under ${PEAK_MB} MB`, beside.code === 0 && beside.firstRequestMs !== null && beside.firstRequestMs < FIRST_REQUEST_MS && beside.peakMb < PEAK_MB, `rc ${beside.code}, first request ${beside.firstRequestMs} ms, peak ${beside.peakMb} MB; ${beside.stderr.slice(-400)}`)

  const resumed = await run(resume, 'third prompt')
  const sent = JSON.stringify(resumed.wire[0]?.body ?? '')
  check(`the session itself resumes: its first request leaves within ${FIRST_REQUEST_MS / 1000} s`, resumed.code === 0 && resumed.firstRequestMs !== null && resumed.firstRequestMs < FIRST_REQUEST_MS, `rc ${resumed.code}, first request ${resumed.firstRequestMs} ms; ${resumed.stderr.slice(-400)}`)
  check(`…and loading it holds no snapshot of a message that is not on the conversation: the process stays under ${PEAK_MB} MB beside a ${plantedMb} MB transcript`, resumed.peakMb < PEAK_MB, `peak ${resumed.peakMb} MB; a snapshot is read only for a message the load keeps (src/sessions/transcripts/streamFold.ts)`)
  check('…and the request still carries the fold and what came after it', sent.includes('Where Work Stands: two long answers were given') && sent.includes('third prompt'), sent.slice(0, 400))

  const later: Run[] = []
  for (const word of LATER) later.push(await run(resume, `${word} prompt`))
  const refolded = await run(resume, '/compact')
  const liveBytes = statSync(file).size
  const keptWhole = readFileSync(file, 'utf8').includes('"preservedSegment":{')
  check('the session folds again, and this fold keeps its last turns whole', later.every(turn => turn.code === 0) && refolded.code === 0 && keptWhole, `rc ${later.map(turn => turn.code).join('/')}/${refolded.code}, kept whole ${keptWhole}; ${refolded.stdout.slice(-300)}`)
  check(`…and it carries a snapshot only for a message it keeps: the live transcript falls under ${LIVE_AFTER_FOLD_BYTES / 1024 / 1024} MB`, liveBytes < LIVE_AFTER_FOLD_BYTES, `live transcript ${Math.round(liveBytes / 1024 / 1024)} MB; the carry is built in src/sessions/transcripts/writer/sealPart.ts`)

  const after = await run(resume, 'eighth prompt')
  const afterSent = JSON.stringify(after.wire[0]?.body ?? '')
  check('…and the session goes on from that fold', after.code === 0 && afterSent.includes('Where Work Stands: seven long answers were given') && afterSent.includes('SEVENTH-ANSWER') && afterSent.includes('eighth prompt') && after.peakMb < PEAK_MB, `rc ${after.code}, peak ${after.peakMb} MB; ${afterSent.slice(0, 400)}`)
} finally {
  await fixture.close()
  removeScratch(paths.root)
}
console.log(failed === 0 ? 'ALL PASS' : `${failed} FAILED`)
process.exit(failed === 0 ? 0 : 1)
