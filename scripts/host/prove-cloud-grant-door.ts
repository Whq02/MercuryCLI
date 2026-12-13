#!/usr/bin/env bun
import { execFileSync, spawn, type ChildProcess } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { CLOUD_WORDS } from '../../src/commands/cloud/words.ts'
import { predecessorSockPath } from '../../src/daemon/control/controlSocket.ts'
import { noteProofSkip } from '../lib/captureDriver.ts'
import { builtNativePackDir, NATIVE_PACK_DIR_FLAG } from '../lib/nativePackFixture.ts'
import { nodeBinPath } from '../lib/nodeBin.ts'
import { removeScratch } from '../lib/removeScratch.ts'
import { UI_HEAP_ARG } from '../release/launcherTemplates.mjs'

const ROOT = resolve(import.meta.dir, '..', '..')
const NODE = nodeBinPath()
const RUNS = 3
const HINT = 'the door is answer and asksForSession in src/commands/cloud/grant.ts, the command line it accepts is ciArguments there, and the launchers’ Node option is UI_HEAP_ARG in scripts/release/launcherTemplates.mjs'

const DAEMON = `
const net = require('node:net')
const { readFileSync } = require('node:fs')
process.stdin.setEncoding('utf8').once('data', said => {
  const [sock, placing] = JSON.parse(said)
  net.createServer(conn => {
    let text = ''
    conn.setEncoding('utf8').on('data', chunk => {
      text += chunk
      if (!text.includes('\\n')) return
      const frame = JSON.parse(text.slice(0, text.indexOf('\\n')))
      conn.end(JSON.stringify(frame.op === 'process-session' ? { ok: true, op: 'process-session', session: readFileSync(placing, 'utf8') || null } : { ok: true, op: 'ping', version: 'proof', proto: frame.proto }) + '\\n')
    }).on('error', () => conn.destroy())
  }).listen(sock, () => process.stdout.write('ready'))
})
`
const ASKER = `
require('node:module').runMain = () => {}
const socket = require('node:net').connect(process.env.GRANT_ADDRESS)
let heard = ''
socket.setEncoding('utf8').on('data', text => { heard += text }).on('error', error => { heard += String(error) }).on('close', () => { process.stdout.write(heard); process.exit(0) })
`

type Tally = { starts: number; runsLeft: number | null }
type Heard = { said: string; exit: number | undefined }

let failures = 0
const check = (label: string, ok: boolean, detail: unknown = ''): void => {
  if (!ok) failures++
  console.log(`  [${ok ? 'PASS' : 'FAIL'}] ${label}${ok ? '' : ` — ${(typeof detail === 'string' ? detail : JSON.stringify(detail)).slice(0, 1500)} — ${HINT}`}`)
}

if (process.platform === 'win32') {
  noteProofSkip('cloud-grant-door', 'its askers take the place of a program’s start through NODE_OPTIONS and a unix socket in a scratch folder; on Windows the door is a pipe and the same judgement is held by the words of scripts/host/prove-slow-cloud-grant-pin.ts where its drive runs')
  process.exit(0)
}

const scratch = realpathSync(mkdtempSync(join(tmpdir(), 'grant-door-')))
mkdirSync(join(ROOT, 'node_modules', '.cache'), { recursive: true })
const bundle = mkdtempSync(join(ROOT, 'node_modules', '.cache', 'grant-door-'))
const home = join(scratch, 'home')
const repo = join(scratch, 'repo')
const placing = join(scratch, 'placing')
const session = randomUUID()
const children: ChildProcess[] = []

try {
  mkdirSync(join(home, 'daemon'), { recursive: true })
  mkdirSync(join(repo, '.github', 'workflows'), { recursive: true })
  writeFileSync(join(home, 'settings.json'), JSON.stringify({ cloudRunners: { mode: 'ask' } }))
  writeFileSync(join(home, 'daemon', 'control.key'), 'k'.repeat(64), { mode: 0o600 })
  writeFileSync(join(repo, '.github', 'workflows', 'ci.yml'), 'name: CI\non: [push]\njobs:\n  test:\n    runs-on: ubuntu-latest\n    steps:\n      - uses: actions/checkout@v4\n      - name: Test\n        run: sh ci.sh\n')
  writeFileSync(join(repo, 'ci.sh'), 'echo passed\n')
  writeFileSync(join(scratch, 'asker.cjs'), ASKER)
  writeFileSync(placing, session)
  const git = (...args: string[]): string => execFileSync('git', ['-c', 'user.name=proof', '-c', 'user.email=proof@example.invalid', ...args], { cwd: repo, encoding: 'utf8' })
  git('init', '-q')
  git('add', '.')
  git('commit', '-qm', 'ci')

  const built = await Bun.build({ entrypoints: [join(import.meta.dir, 'grantDoorWindow.ts')], target: 'node', format: 'esm', packages: 'external', outdir: bundle, naming: 'mercury.mjs' })
  if (!built.success) throw new Error(`the stand-in window did not build: ${built.logs.map(log => log.message).join('; ')}`)
  const entry = join(bundle, 'mercury.mjs')
  const env = { PATH: process.env.PATH, TMPDIR: process.env.TMPDIR, HOME: scratch, MERCURY_CONFIG_DIR: home, MERCURY_DAEMON_DIR: join(home, 'daemon'), MERCURY_CREDENTIAL_STORE: 'file', MERCURY_LOCAL_PROBE_TARGETS: 'none', [NATIVE_PACK_DIR_FLAG]: builtNativePackDir() }

  const daemon = spawn(NODE, ['-e', DAEMON], { stdio: ['pipe', 'pipe', 'inherit'] })
  children.push(daemon)
  process.env.MERCURY_DAEMON_DIR = join(home, 'daemon')
  const daemonSock = predecessorSockPath(daemon.pid!)
  daemon.stdin!.end(JSON.stringify([daemonSock, placing]))
  await once(daemon.stdout!, 'data')

  const window = spawn(NODE, [entry, repo, session, daemonSock, join(scratch, 'logs'), String(RUNS)], { cwd: repo, env, stdio: ['pipe', 'pipe', 'inherit'] })
  children.push(window)
  const lines: string[] = []
  const waiting: Array<(line: string) => void> = []
  let text = ''
  window.stdout!.setEncoding('utf8').on('data', (chunk: string) => {
    text += chunk
    for (let end = text.indexOf('\n'); end >= 0; end = text.indexOf('\n')) {
      const line = text.slice(0, end)
      text = text.slice(end + 1)
      const next = waiting.shift()
      if (next === undefined) lines.push(line)
      else next(line)
    }
  })
  const windowClosed = once(window, 'close').then(() => 'the stand-in window ended')
  const nextLine = async (): Promise<string> => lines.shift() ?? (await Promise.race([new Promise<string>(next => waiting.push(next)), windowClosed]))
  const up = await nextLine()
  if (up !== 'ready') throw new Error(`the stand-in window did not grant: ${up}`)
  const address = readFileSync(join(home, 'host', 'grants', session), 'utf8').trim()
  const tally = async (): Promise<Tally> => {
    window.stdin!.write('tally\n')
    return JSON.parse(await nextLine()) as Tally
  }
  const ask = async (before: readonly string[], after: readonly string[] = []): Promise<Heard> => {
    const asker = spawn(NODE, [...before, entry, 'cloud', 'ci', ...after], { cwd: repo, env: { ...env, NODE_OPTIONS: `--require ${join(scratch, 'asker.cjs')}`, GRANT_ADDRESS: address }, stdio: ['ignore', 'pipe', 'inherit'] })
    children.push(asker)
    let heard = ''
    asker.stdout!.setEncoding('utf8').on('data', (chunk: string) => { heard += chunk })
    await once(asker, 'close')
    const frames = heard.split('\n').filter(Boolean).map(line => JSON.parse(line) as { say?: string; exit?: number })
    return { said: frames.map(frame => frame.say ?? '').filter(Boolean).join(' | '), exit: frames.find(frame => frame.exit !== undefined)?.exit }
  }

  const asInstalled = await ask([UI_HEAP_ARG])
  const afterInstalled = await tally()
  check(
    `the session’s own ask, started as every installed launcher starts it (node ${UI_HEAP_ARG} <bundle> cloud ci), starts a run and uses one of the ${RUNS} granted`,
    asInstalled.said === CLOUD_WORDS.started('run-1', 'box:proof', RUNS - 1) && asInstalled.exit === 0 && afterInstalled.starts === 1 && afterInstalled.runsLeft === RUNS - 1,
    { asInstalled, afterInstalled },
  )

  const bare = await ask(['--max-old-space-size=4096'], ['--json'])
  const afterBare = await tally()
  check('so does the ask with Node’s other heap size and --json after it', bare.said === CLOUD_WORDS.started('run-2', 'box:proof', RUNS - 2) && bare.exit === 0 && afterBare.starts === 2 && afterBare.runsLeft === RUNS - 2, { bare, afterBare })

  const withAnOption = await ask(['--no-warnings'])
  const withMore = await ask([], ['--target', 'box:other'])
  const afterOdd = await tally()
  check(
    'an ask from the same session with any other Node option before the bundle, or with more after ci, starts nothing, uses no run, and is told to run the plain command',
    withAnOption.said === CLOUD_WORDS.notPlainCi && withAnOption.exit === 1 && withMore.said === CLOUD_WORDS.notPlainCi && withMore.exit === 1 && afterOdd.starts === 2 && afterOdd.runsLeft === RUNS - 2,
    { withAnOption, withMore, afterOdd },
  )

  writeFileSync(placing, randomUUID())
  const elsewhere = await ask([UI_HEAP_ARG])
  writeFileSync(placing, '')
  const nowhere = await ask([UI_HEAP_ARG])
  const afterElsewhere = await tally()
  check(
    'the same command from a process the daemon places in another session, or in none, starts nothing, uses no run, and is told the grant is another session’s',
    elsewhere.said === CLOUD_WORDS.notThisSession && elsewhere.exit === 1 && nowhere.said === CLOUD_WORDS.notThisSession && nowhere.exit === 1 && afterElsewhere.starts === 2 && afterElsewhere.runsLeft === RUNS - 2,
    { elsewhere, nowhere, afterElsewhere },
  )

  writeFileSync(placing, session)
  const last = await ask([])
  const spent = await ask([UI_HEAP_ARG])
  const afterSpent = await tally()
  check(
    'the plain command with no option takes the last run, and the ask after it is told the grant is used up',
    last.said === CLOUD_WORDS.started('run-3', 'box:proof', 0) && last.exit === 0 && spent.said === CLOUD_WORDS.grantUsed(RUNS) && spent.exit === 1 && afterSpent.starts === RUNS && afterSpent.runsLeft === 0,
    { last, spent, afterSpent },
  )
  window.stdin!.write('budget\n')
  const installed = await nextLine()
  const status = await ask([UI_HEAP_ARG], ['status'])
  check('a separate Modal budget on the same chat appears at the same door without adding a manual run', installed === 'budget' && status.exit === 0 && status.said.includes('Modal · $1.00 total · $0.00 spent · $0.00 reserved · $1.00 left') && (await tally()).runsLeft === 0, { installed, status })
  const modal = ['run', '--target', 'modal', '--', 'sh', '-ec', 'hold until stopped']
  const wrong = await ask([], ['run', '--target', 'vast', '--', 'true'])
  writeFileSync(placing, randomUUID())
  const notTheirs = await ask([], modal)
  writeFileSync(placing, session)
  check('the window rejects an ungranted provider and the right command from the wrong session before a start', wrong.exit === 1 && wrong.said.includes('no Vast.ai CI budget') && notTheirs.said === CLOUD_WORDS.notThisSession && (await tally()).starts === RUNS, { wrong, notTheirs })
  const running = ask([UI_HEAP_ARG], modal)
  const opening = await Promise.race([nextLine(), running.then(result => { throw new Error(`the first start did not hold: ${result.said}`) })])
  const overlapping = await ask([], ['run', '--target', 'modal', '--', 'true'])
  const held = await tally()
  check('with one start held, the window refuses the next start on the same balance and does not touch the manual grant', opening === 'holding' && overlapping.exit === 1 && overlapping.said.includes('$0.75 reserved · $0.25 left') && held.starts === RUNS + 1 && held.runsLeft === 0, { opening, overlapping, held })
  window.stdin!.write('finish\n')
  const finished = await running
  check('the agent sees the provider balance after the run', finished.exit === 0 && finished.said.includes('$0.025 spent (estimated)') && finished.said.includes('$0.975 left'), finished)
  const withdrawing = ask([], modal)
  await nextLine()
  window.stdin!.write('take\n')
  const taken = await nextLine()
  const ended = await withdrawing
  const afterTake = await ask([], ['run', '--target', 'modal', '--', 'true'])
  const manual = await ask([])
  check('take-back cancels the running rental, stops new starts and leaves the manual grant unchanged', taken === 'taken' && ended.said.includes('cancelled') && ended.exit === 1 && afterTake.exit === 1 && afterTake.said.includes('no Modal CI budget') && manual.said === CLOUD_WORDS.grantUsed(RUNS) && (await tally()).starts === RUNS + 2, { taken, ended, afterTake, manual })
  window.stdin!.end()
  await windowClosed
} finally {
  for (const child of children) if (child.exitCode === null && child.signalCode === null) child.kill()
  rmSync(bundle, { recursive: true, force: true })
  removeScratch(scratch)
}

console.log(failures === 0 ? '\nprove-cloud-grant-door: ALL LAWS HOLD' : `\nprove-cloud-grant-door: ${failures} FAILURE(S)`)
process.exit(failures === 0 ? 0 : 1)
