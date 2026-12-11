#!/usr/bin/env bun
import { createHash } from 'node:crypto'
import { existsSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'
import { afterBootFace } from '../lib/bootFace.ts'
import { posixPtyDriverOrSkip } from '../lib/captureDriver.ts'
import { spawnDirect } from '../lib/cutRun.ts'
import { handoffTurn, startFixtureApi, type ScriptedTurn } from '../lib/fixtureApi.ts'
import { DIST, firstPtyVisibility, requireDist, runArtifactArena, type ArenaRun } from '../streaming/artifactArena.ts'

posixPtyDriverOrSkip('history-folder-gone-drive')
const distAt = process.argv.indexOf('--dist')
const distPath = distAt < 0 ? undefined : process.argv[distAt + 1]
if (distPath === undefined) requireDist()
const dist = distPath ?? DIST

const ANSWER = 'An answer given after the history folder went.'
const NOTICE = 'Older history of this session is not on this computer'
const HINT_WALK = 'what to change: the walk over the sealed parts is sealedExtents in src/sessions/transcripts/historyParts.ts; a window draws a turn from the records it could write'
const HINT_NOTICE = 'what to change: the line is untoldMissingHistoryLines in src/sessions/transcripts/missingHistory.ts, said with the first message in src/engine/user-input/processUserInput.ts'

let failures = 0
function check(label: string, cond: boolean, detail = ''): void {
  if (!cond) failures++
  console.log(`  [${cond ? 'PASS' : 'FAIL'}] ${label}${!cond && detail ? ` — ${detail.slice(0, 700)}` : ''}`)
}
const section = (t: string): void => console.log('\n' + '─'.repeat(76) + '\n' + t)
const squash = (s: string): string => s.replace(/\s+/g, '')
const painted = (run: ArenaRun, words: string): boolean => firstPtyVisibility(run.ptyReads, squash(words), 0) !== undefined

const long = (mark: string): string => `${Array.from({ length: 1024 }, (_, index) => createHash('sha256').update(`${mark}${index}`).digest('hex')).join('\n')}\n${mark}`
const answer = (mark: string, inputTokens: number): ScriptedTurn => ({ kind: 'text', text: long(mark), usage: { input_tokens: inputTokens, output_tokens: 24_000 } })

const window = (turns: ScriptedTurn[], sends: string[], seconds: number, world?: { home: string; cwd: string }): Promise<ArenaRun> =>
  runArtifactArena({ turns, sends, seconds, cols: 120, rows: 40, keep: true, anchor: null, ...(distPath === undefined ? {} : { distPath }), ...(world === undefined ? {} : { world, passBootFace: false }) })

const opened = await window([], ['after:Type a prompt:1200:/exit', 'after:Type a prompt:2200:\\r'], 40)
const world = { home: opened.paths.home, cwd: opened.paths.cwd }
const configDir = join(world.home, '.mercury')
try {
  section('§1 the scene: a session of two long turns, folded once without a window, and its history folder removed')
  const fixture = await startFixtureApi([answer('FIRST-ANSWER', 35_000), answer('SECOND-ANSWER', 60_000), { kind: 'text', text: 'Where Work Stands: two long answers were given; nothing is open.', usage: { input_tokens: 59_000, output_tokens: 40 } }])
  const headless = async (args: string[], prompt: string): Promise<{ code: number | null; stdout: string }> => {
    const door = spawnDirect('node', [dist, 'run', '--format', 'rows', ...args, prompt], {
      cwd: world.cwd,
      env: { ...process.env, HOME: world.home, MERCURY_CONFIG_DIR: configDir, MERCURY_CREDENTIAL_STORE: 'file', ANTHROPIC_API_KEY: 'fixture-key-000', ANTHROPIC_BASE_URL: fixture.url, MERCURY_LOCAL_PROBE_TARGETS: 'none' },
    })
    const guard = setTimeout(() => { door.cut('SIGKILL') }, 180_000)
    const { code, stdout } = await door.done
    clearTimeout(guard)
    return { code, stdout }
  }
  const first = await headless([], 'first prompt')
  const session = String(first.stdout.split('\n').filter(line => line.startsWith('{')).map(line => JSON.parse(line) as Record<string, unknown>).find(row => row.type === 'session')?.session_id ?? '')
  const second = await headless(['--resume', session], 'second prompt')
  const folded = await headless(['--resume', session], '/compact')
  await fixture.close()
  const projects = join(configDir, 'projects')
  const file = readdirSync(projects).map(dir => join(projects, dir, `${session}.jsonl`)).find(path => existsSync(path)) ?? ''
  const historyDir = join(dirname(file), basename(file, '.jsonl'), 'history')
  const sealed = file !== '' && readFileSync(file, 'utf8').startsWith('{"annotations":{"historyPart":1,') && existsSync(historyDir)
  check('two turns fold once and the live transcript names a part in the history folder', first.code === 0 && second.code === 0 && folded.code === 0 && sealed, `rc ${first.code}/${second.code}/${folded.code}; ${folded.stdout.slice(-300)}`)
  rmSync(historyDir, { recursive: true, force: true })

  section('§2 Continue Last Session in a window, one prompt: the answer is on the screen and the session says its older history is gone')
  const resumed = await window(
    [{ kind: 'text', text: ANSWER }, handoffTurn()],
    [afterBootFace(900, '\\x1b[B'), 'after:❯ Continue Last Session:600:\\r', 'after:resumed:2500:third prompt', 'after:third prompt:600:\\r', `after:${ANSWER}:1500:/exit`, `after:${ANSWER}:2600:\\r`],
    45,
    world,
  )
  check('the session resumes and takes the prompt', painted(resumed, 'resumed') && painted(resumed, 'third prompt'), `the window did not resume the session, so nothing below is the fault under test · ${resumed.outcome.reason ?? resumed.driverOut.slice(-300)}`)
  check('the answer is on the screen', painted(resumed, ANSWER), `${HINT_WALK} · ${resumed.outcome.reason ?? ''}`)
  check('the turn is saved in the live transcript', readFileSync(file, 'utf8').includes(ANSWER), HINT_WALK)
  check('the session says its older history is not on this computer, and that it goes on from its last fold', painted(resumed, NOTICE) && painted(resumed, 'The session goes on from its last fold'), HINT_NOTICE)
} finally {
  opened.cleanup()
}

console.log(`\nprove-history-folder-gone-drive: ${failures === 0 ? 'ALL PASS' : `${failures} FAILED`}`)
process.exit(failures === 0 ? 0 : 1)
