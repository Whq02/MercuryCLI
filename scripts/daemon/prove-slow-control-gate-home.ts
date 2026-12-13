#!/usr/bin/env bun
import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import * as fileSystem from 'node:fs'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, unlinkSync, writeFileSync } from 'node:fs'
import * as fileSystemPromises from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DIST, GATE_HINT, NODE, SESSION, ask, startGateDaemon, stopGateDaemon, type GateDaemon, type Reply } from '../lib/controlGateDaemon.ts'
import { FIXTURE_API_KEY, seedFirstRun } from '../lib/firstRunSeed.ts'
import { startFixtureApi, type ScriptedTurn } from '../lib/fixtureApi.ts'
import { noteProofSkip } from '../lib/captureDriver.ts'
import { removeScratch } from '../lib/removeScratch.ts'
import { mock } from 'bun:test'

const KNOCK = `async (target, out) => {
const fs = require('node:fs'), net = require('node:net'), path = require('node:path')
const daemon = path.join(target, 'daemon'), sessions = path.join(process.env.MERCURY_CONFIG_DIR, 'sessions')
const ask = () => new Promise(done => {
  const sock = JSON.parse(fs.readFileSync(path.join(daemon, 'daemon.json'), 'utf8')).controlSock
  const conn = net.connect(sock, () => conn.write(JSON.stringify({ op: 'screen-presence', proto: 21, auth: fs.readFileSync(path.join(daemon, 'control.key'), 'utf8').trim(), clientKind: 'client' }) + String.fromCharCode(10)))
  let heard = ''
  conn.setEncoding('utf8').on('data', text => { heard += text }).on('error', error => { heard = JSON.stringify({ ok: false, code: 'ECONN', error: String(error) }) }).on('close', () => done(JSON.parse(heard.trim() || '{}')))
})
  const before = await ask()
  const records = fs.readdirSync(sessions).filter(name => fs.statSync(path.join(sessions, name)).isFile())
  for (const name of records) fs.unlinkSync(path.join(sessions, name))
  fs.writeFileSync(out, JSON.stringify({ before, records, after: await ask() }))
  return 'KNOCKED'
}`

const NO_PROCESS_HAS = 4_200_000
const JUDGEMENT_READS_SYNC = ['readFileSync', 'readdirSync', 'opendirSync', 'statSync', 'lstatSync', 'existsSync', 'accessSync', 'openSync', 'readlinkSync', 'realpathSync']
const JUDGEMENT_READS_ASYNC = ['readFile', 'readdir', 'opendir', 'stat', 'lstat', 'access', 'open', 'readlink', 'realpath']
const LEFT_OUT_ON_WINDOWS = 'six of its rows are not run on Windows. The four among the 5,000 records place a process by a record on disk, a tool shell’s record by the process group the shell leads and a session’s record by its child, and the row of a process a tool shell left running is placed by that process group: on Windows a file places no process and there are no process groups, and the process job of the session holds every process its shells start. The row of a runner whose daemon was killed has no scene on Windows: the daemon starts each runner without `detached` (spawnRunnerChild, src/daemon/runner-link/headlessRun.ts), and Node puts such a child in a job of its parent that ends when the parent ends, so a killed daemon takes its runner, the runner’s tool shells and their commands with it at once. Elsewhere a runner outlives its daemon by at least 4 s, two missed checks of its daemon’s pid 4 s apart (src/daemon/concourse-workers/workerParentWatch.ts), and the row asks within that window. What runs on Windows: the row of what one judgement reads among the 5,000 records, and the rows of a bare mercury, of profile 2’s run, of another family’s run, of profile 2 taken off the list, and of the two flags with spaces and quotes'

const LEFT = `async (target, out, go) => {
const fs = require('node:fs'), net = require('node:net'), path = require('node:path')
const daemon = path.join(target, 'daemon')
fs.writeFileSync(out + '.ready', '')
for (const until = Date.now() + 90000; !fs.existsSync(go) && Date.now() < until; ) await new Promise(done => setTimeout(done, 50))
const answer = await new Promise(done => {
  const sock = JSON.parse(fs.readFileSync(path.join(daemon, 'daemon.json'), 'utf8')).controlSock
  const conn = net.connect(sock, () => conn.write(JSON.stringify({ op: 'screen-presence', proto: 21, auth: fs.readFileSync(path.join(daemon, 'control.key'), 'utf8').trim(), clientKind: 'client' }) + String.fromCharCode(10)))
  let heard = ''
  conn.setEncoding('utf8').on('data', text => { heard += text }).on('error', error => { heard = JSON.stringify({ ok: false, code: 'ECONN', error: String(error) }) }).on('close', () => done(JSON.parse(heard.trim() || '{}')))
})
fs.writeFileSync(out, JSON.stringify({ parent: process.ppid, answer }))
}`

type Knock = { before: Reply; records: string[]; after: Reply }

const isAlive = (pid: number): boolean => {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

let failures = 0
const check = (label: string, ok: boolean, detail = ''): void => {
  if (!ok) failures++
  console.log(`  [${ok ? 'PASS' : 'FAIL'}] ${label}${ok ? '' : ` — ${detail.slice(0, 1500)} — ${GATE_HINT}`}`)
}

const scratch = realpathSync(mkdtempSync(join(tmpdir(), 'control-gate-home-')))
const knocker = join(scratch, 'knock.cjs')
const elsewhere = join(scratch, 'elsewhere', 'home')
const lefter = join(scratch, 'left.cjs')
const answers = { here: join(scratch, 'here.json'), elsewhere: join(scratch, 'elsewhere.json'), family: join(scratch, 'family.json'), unlisted: join(scratch, 'unlisted.json'), left: join(scratch, 'left.json'), runner: join(scratch, 'runner.json'), spaced: join(scratch, 'spaced.json'), quoted: join(scratch, 'quoted.json') }
const leftGo = join(scratch, 'left.go')
const runnerGo = join(scratch, 'runner.go')
let daemon: GateDaemon | undefined
let ofProfileTwo: GateDaemon | undefined
const bash = (command: string, whenSaid: string): ScriptedTurn => ({ kind: 'tool_use', name: 'Bash', input: { command, description: 'knock', timeout: 60_000 }, whenSaid })
const said = (text: string, whenBody: string): ScriptedTurn => ({ kind: 'text', text, whenBody })
try {
  const { judgePeer } = await import('../../src/platform/processes/operatorCaller.ts')
  const first = join(scratch, 'history', 'm')
  const homes = [first, `${first}2`, `${first}3`]
  for (const home of homes) mkdirSync(join(home, 'sessions'), { recursive: true, mode: 0o700 })
  writeFileSync(join(first, 'profiles.json'), JSON.stringify({ profiles: [{ id: 2 }, { id: 3 }] }))
  let kept = 0
  const keep = (count: number): void => {
    for (; kept < count; kept++) {
      for (const home of homes) {
        const pid = NO_PROCESS_HAS + kept
        writeFileSync(join(home, 'sessions', `${pid}.json`), JSON.stringify({ pid, sessionId: SESSION, cwd: scratch, startedAt: Date.now() - 86_400_000, kind: 'interactive' }))
        if (kept % 10 === 0) writeFileSync(join(home, 'sessions', `${pid}.shells`), `${pid} ${Date.now() - 86_400_000} ${pid}\n`)
      }
    }
  }
  const holding = (detached: boolean) => spawn(NODE, ['-e', 'setTimeout(() => {}, 60000)'], { stdio: 'ignore', detached })
  const peer = holding(false)
  const peerAt = Date.now()
  const asHome = process.env.MERCURY_CONFIG_DIR
  process.env.MERCURY_CONFIG_DIR = first
  const judged = (pid: number, startedAtMs: number) => judgePeer({ pid, startedAtMs }, () => undefined)
  const touched: string[] = []
  let counting = false
  let processSnapshot: string[] | undefined
  const realList = fileSystem.readdirSync
  const namesIn = (path: string): number | string => {
    try {
      return realList(path).length
    } catch (error) {
      return String(error)
    }
  }
  const counted = (module: object, names: readonly string[]): Record<string, unknown> =>
    Object.fromEntries(
      names.flatMap(name => {
        const real = (module as Record<string, unknown>)[name]
        if (typeof real !== 'function') return []
        const read = (...args: unknown[]): unknown => {
          if (!counting) return real(...args)
          const at = touched.push(`${name} ${String(args[0])}`) - 1
          const result = real(...args)
          const answer = name === 'readdirSync' && args[0] === '/proc' ? (processSnapshot ??= result).slice() : result
          if (name === 'readdirSync') touched[at] += ` → ${(answer as unknown[]).length}`
          if (name === 'readdir') void (answer as Promise<unknown[]>).then(names => (touched[at] += ` → ${names.length}`), () => undefined)
          if (name === 'opendirSync' || name === 'opendir') touched[at] += ` → ${namesIn(String(args[0]))}`
          return answer
        }
        return [[name, Object.assign(read, real)]]
      }),
    )
  const defaultOf = (module: object): object => (module as { default?: object }).default ?? {}
  const readsSync = counted(fileSystem, JUDGEMENT_READS_SYNC)
  const readsAsync = counted(fileSystemPromises, JUDGEMENT_READS_ASYNC)
  mock.module('node:fs', () => ({ ...fileSystem, ...readsSync, default: { ...defaultOf(fileSystem), ...readsSync } }))
  mock.module('node:fs/promises', () => ({ ...fileSystemPromises, ...readsAsync, default: { ...defaultOf(fileSystemPromises), ...readsAsync } }))
  const readBy = async (): Promise<string[]> => {
    touched.length = 0
    counting = true
    try {
      await judged(peer.pid!, peerAt)
    } finally {
      counting = false
    }
    return [...touched]
  }
  const medianMs = async (): Promise<number> => {
    const took: number[] = []
    for (let run = 0; run < 9; run++) {
      const at = performance.now()
      await judged(peer.pid!, peerAt)
      took.push(performance.now() - at)
    }
    return took.sort((a, b) => a - b)[4]!
  }
  keep(20)
  await judged(peer.pid!, peerAt)
  const readFew = await readBy()
  const few = await medianMs()
  keep(5000)
  const readMany = await readBy()
  const many = await medianMs()
  check(
    `one judgement in a family of three homes reads the same ${readFew.length} paths, and lists each folder it lists to the same number of names, whether each home holds 20 records of sessions that ended or 5,000, so what it costs does not grow with the history; it took ${few.toFixed(1)} ms with 20 and ${many.toFixed(1)} ms with 5,000 (figures, not judged)`,
    readFew.length > 0 && JSON.stringify(readFew) === JSON.stringify(readMany),
    JSON.stringify({ readFew: readFew.length, readMany: readMany.length, onlyWithFew: readFew.filter(path => !readMany.includes(path)).slice(0, 12), onlyWithMany: readMany.filter(path => !readFew.includes(path)).slice(0, 12), few, many }),
  )
  if (process.platform !== 'win32') {
    const shell = holding(true)
    const shellAt = Date.now()
    writeFileSync(join(homes[1]!, 'sessions', `${shell.pid}.shells`), `${shell.pid} ${Date.now()} ${NO_PROCESS_HAS}\n`)
    const ofShell = await judged(shell.pid!, shellAt)
    const earlier = holding(true)
    const earlierAt = Date.now()
    const cutLoose = spawn('/bin/sh', ['-c', '/bin/sleep 60 >/dev/null 2>&1 & echo $!'], { stdio: ['ignore', 'pipe', 'ignore'], detached: true })
    const cutLooseAt = Date.now()
    let loose = ''
    cutLoose.stdout.setEncoding('utf8').on('data', text => (loose += text))
    await new Promise(done => cutLoose.once('close', done))
    const left = Number(loose.trim())
    writeFileSync(join(homes[1]!, 'sessions', `${process.pid}.shells`), `${earlier.pid} ${Date.now()}\n${cutLoose.pid} ${Date.now()}\n`)
    const [ofEarlier, ofLeft] = [await judged(earlier.pid!, earlierAt), await judged(left, cutLooseAt)]
    earlier.kill()
    process.kill(left)
    unlinkSync(join(homes[1]!, 'sessions', `${process.pid}.shells`))
    writeFileSync(join(homes[2]!, 'sessions', `${process.pid}.json`), JSON.stringify({ pid: process.pid, sessionId: SESSION, cwd: scratch, startedAt: Date.now(), kind: 'interactive' }))
    const ofSession = await judged(peer.pid!, peerAt)
    shell.kill()
    check('among those 5,000, a tool shell that profile 2 records, whose session has ended, still places the process it leads inside', ofShell.inside === `it was started from Mercury tool shell ${shell.pid}`, JSON.stringify(ofShell))
    check('and a session that profile 3 records still places its child inside', ofSession.inside === `it runs under Mercury session ${process.pid}`, JSON.stringify(ofSession))
    check('a tool shell that a session of an earlier build recorded under the session’s own name, with that session still running, places the process it leads inside', ofEarlier.inside === `it was started from Mercury tool shell ${earlier.pid}`, JSON.stringify(ofEarlier))
    check('so does it when that shell has ended and the process it left is cut off from the session, while the session runs', Number.isInteger(left) && ofLeft.inside === `it was started from Mercury tool shell ${cutLoose.pid}`, JSON.stringify({ left, ofLeft }))
  }
  peer.kill()
  if (asHome === undefined) delete process.env.MERCURY_CONFIG_DIR
  else process.env.MERCURY_CONFIG_DIR = asHome

  const here = join(scratch, 'here')
  mkdirSync(join(here, 'work'), { recursive: true })
  writeFileSync(knocker, `(${KNOCK})(...process.argv.slice(2)).then(console.log)`)
  writeFileSync(lefter, `(${LEFT})(...process.argv.slice(2))`)
  const profileTwo = `${join(here, 'home')}2`
  for (const home of [join(here, 'home'), elsewhere, profileTwo]) {
    seedFirstRun(home, [join(here, 'work')])
    writeFileSync(join(home, 'settings.json'), JSON.stringify({ guardrails: { allow: ['Bash', 'Eval'] } }))
  }
  daemon = await startGateDaemon(here)
  const listed = (ids: number[]): void => writeFileSync(join(daemon!.home, 'profiles.json'), JSON.stringify({ profiles: ids.map(id => ({ id })) }))
  listed([2, 3])
  const fixture = await startFixtureApi([
    bash(`'${NODE}' '${knocker}' '${daemon.home}' '${answers.here}'`, 'KNOCK-HERE'),
    bash(`'${NODE}' '${knocker}' '${daemon.home}' '${answers.elsewhere}'`, 'KNOCK-ELSEWHERE'),
    bash(`'${NODE}' '${knocker}' '${daemon.home}' '${answers.family}'`, 'KNOCK-FAMILY'),
    bash(`( '${NODE}' '${lefter}' '${daemon.home}' '${answers.left}' '${leftGo}' >/dev/null 2>&1 </dev/null & ) ; echo KNOCKED`, 'KNOCK-LEFT'),
    { kind: 'tool_use', name: 'Bash', input: { command: `'${NODE}' '${lefter}' '${daemon.home}' '${answers.runner}' '${runnerGo}' ; echo KNOCKED`, description: 'knock', timeout: 60_000 }, whenBody: 'KNOCK-RUNNER' },
    bash(`'${NODE}' '${knocker}' '${daemon.home}' '${answers.unlisted}'`, 'KNOCK-UNLISTED'),
    { kind: 'tool_use', name: 'Eval', input: { language: 'js', code: `await (${KNOCK})(${JSON.stringify(daemon.home)}, ${JSON.stringify(answers.spaced)})` }, whenSaid: 'KNOCK-SPACED' },
    { kind: 'tool_use', name: 'Eval', input: { language: 'js', code: `await (${KNOCK})(${JSON.stringify(daemon.home)}, ${JSON.stringify(answers.quoted)})` }, whenSaid: 'KNOCK-QUOTED' },
    ...Array.from({ length: 8 }, () => said('done', 'KNOCKED')),
    ...Array.from({ length: 6 }, () => said('ok', '{"role":"user","content":"test"}')),
  ], { jsonForNonStream: true })
  const session = (home: string, words: string[]): Promise<{ pid: number | undefined; code: number | null; said: string }> => new Promise(done => {
    const host = spawn(NODE, [DIST, ...words], { cwd: daemon!.cwd, env: { ...daemon!.env, MERCURY_CONFIG_DIR: home, ANTHROPIC_API_KEY: FIXTURE_API_KEY, ANTHROPIC_BASE_URL: fixture.url, BROWSER: '/usr/bin/true', MERCURY_BOOT_PREFLIGHT: '0' }, stdio: ['ignore', 'pipe', 'pipe'] })
    let text = ''
    host.stdout.on('data', chunk => (text += String(chunk)))
    host.stderr.on('data', chunk => (text += String(chunk)))
    const wall = setTimeout(() => host.kill('SIGKILL'), 120_000)
    host.on('close', code => {
      clearTimeout(wall)
      done({ pid: host.pid, code, said: text.slice(-600) })
    })
  })
  const [bare, other, sibling] = await Promise.all([session(daemon.home, ['--mode', 'sovereign', 'KNOCK-HERE']), session(elsewhere, ['run', '--mode', 'sovereign', 'KNOCK-ELSEWHERE']), session(profileTwo, ['run', '--mode', 'sovereign', 'KNOCK-FAMILY'])])
  const spaced = await session(daemon.home, ['--brief', 'two words', 'run', '--mode', 'sovereign', 'KNOCK-SPACED'])
  const quoted = await session(daemon.home, ['--brief', 'say "two words"', 'run', '--mode', 'sovereign', 'KNOCK-QUOTED'])
  if (process.platform === 'win32') noteProofSkip('control-gate-home', LEFT_OUT_ON_WINDOWS)
  const leaving = process.platform === 'win32' ? null : await session(profileTwo, ['run', '--mode', 'sovereign', 'KNOCK-LEFT'])
  if (leaving !== null) {
    writeFileSync(leftGo, '')
    for (const until = Date.now() + 30_000; !existsSync(answers.left) && Date.now() < until; ) await Bun.sleep(50)
  }
  let runner: { dispatched: Reply; daemonEnded: boolean } | null = null
  if (process.platform !== 'win32') {
    ofProfileTwo = await startGateDaemon(here, { ANTHROPIC_API_KEY: FIXTURE_API_KEY, ANTHROPIC_BASE_URL: fixture.url, MERCURY_BOOT_PREFLIGHT: '0' }, profileTwo)
    const dispatched = await ask(ofProfileTwo.sock, { op: 'sessionDispatch', proto: 21, auth: ofProfileTwo.key, clientMessageId: randomUUID(), workspaceDir: ofProfileTwo.cwd, prompt: 'KNOCK-RUNNER', by: 'operator' })
    for (const until = Date.now() + 60_000; !existsSync(`${answers.runner}.ready`) && Date.now() < until; ) await Bun.sleep(50)
    const twoDaemon = (JSON.parse(readFileSync(join(profileTwo, 'daemon', 'daemon.json'), 'utf8')) as { pid: number }).pid
    process.kill(twoDaemon, 'SIGKILL')
    for (const until = Date.now() + 10_000; isAlive(twoDaemon) && Date.now() < until; ) await Bun.sleep(50)
    runner = { dispatched, daemonEnded: !isAlive(twoDaemon) }
    writeFileSync(runnerGo, '')
    for (const until = Date.now() + 30_000; !existsSync(answers.runner) && Date.now() < until; ) await Bun.sleep(50)
  }
  listed([3])
  const unlisted = await session(profileTwo, ['run', '--mode', 'sovereign', 'KNOCK-UNLISTED'])
  await fixture.close()
  const read = (file: string): Knock | null => (existsSync(file) ? (JSON.parse(readFileSync(file, 'utf8')) as Knock) : null)
  const inside = read(answers.here)
  const outside = read(answers.elsewhere)
  const ofTheFamily = read(answers.family)
  const flagged = read(answers.spaced)
  const quotes = read(answers.quoted)
  const refusedBy = (pid: number | undefined) => (reply: Reply | undefined): boolean => reply?.code === 'EOPERATOR' && (reply.error ?? '').includes(`cannot be the operator — it runs under Mercury command ${pid} of this home. `)
  const refusedUnder = refusedBy(bare.pid)
  check('a command started by a bare mercury with no terminal on this home is refused an operator verb, and the daemon names that mercury as the command it runs under', refusedUnder(inside?.before), JSON.stringify({ bare, inside }))
  check('with every record of that session deleted from the home the daemon still refuses it, in the same words: the session is placed by its process and the home it was started on, never by a file', (inside?.records.length ?? 0) > 0 && refusedUnder(inside?.after), JSON.stringify({ bare, inside }))
  const refusedAsProfileTwo = (reply: Reply | undefined): boolean => reply?.code === 'EOPERATOR' && (reply.error ?? '').includes(`cannot be the operator — it runs under Mercury command ${sibling.pid} of profile 2. `)
  check('a command started by a mercury run on profile 2 of this home’s family, listed after the daemon started beside a profile 3 whose home is not on disk, is refused the same verb, before and after profile 2’s records are deleted, and the daemon names that mercury as profile 2’s', refusedAsProfileTwo(ofTheFamily?.before) && (ofTheFamily?.records.length ?? 0) > 0 && refusedAsProfileTwo(ofTheFamily?.after), JSON.stringify({ sibling, ofTheFamily }))
  check('a command started by a mercury run on a home of another family is no session of this home or its family: the daemon takes the same verb from it, before and after that home’s records are deleted', outside?.before.ok === true && outside.after.ok === true, JSON.stringify({ other, outside }))
  if (runner !== null) {
    const ofTheRunner = existsSync(answers.runner) ? (JSON.parse(readFileSync(answers.runner, 'utf8')) as { parent: number; answer: Reply }) : null
    check('a command of a runner of profile 2 whose daemon was killed, with profile 3 listed and its home not on disk, is refused by the runner it runs under, named as profile 2’s', runner.dispatched.ok === true && runner.daemonEnded && ofTheRunner?.answer.code === 'EOPERATOR' && / it runs under Mercury command \d+ of profile 2\. /.test(ofTheRunner.answer.error ?? ''), JSON.stringify({ runner, ofTheRunner }))
  }
  const offTheList = read(answers.unlisted)
  check('profile 2 taken off the list while the daemon runs: a command started by a mercury run on profile 2 is then judged as another family’s, and the daemon takes the verb from it', offTheList?.before.ok === true && offTheList.after.ok === true, JSON.stringify({ unlisted, offTheList }))
  if (leaving !== null) {
    const left = existsSync(answers.left) ? (JSON.parse(readFileSync(answers.left, 'utf8')) as { parent: number; answer: Reply }) : null
    check('a process that a tool shell of a profile-2 session left running, cut off from that session and asking after the session has ended, is refused by the shell its group was started from', leaving.code === 0 && left !== null && left.parent !== leaving.pid && left.answer.code === 'EOPERATOR' && /cannot be the operator — it was started from Mercury tool shell \d+\. /.test(left.answer.error ?? ''), JSON.stringify({ leaving, left }))
  }
  check('a command started by a mercury run whose flag before the verb holds a space is refused the same way, before and after its records are deleted: the daemon reads the arguments the session was started with, never a line of them joined by spaces', (flagged?.records.length ?? 0) > 0 && refusedBy(spaced.pid)(flagged?.before) && refusedBy(spaced.pid)(flagged?.after), JSON.stringify({ spaced, flagged }))
  check('a command started by a mercury run whose flag before the verb holds quotes beside its space is refused the same way, before and after its records are deleted: on Windows, where a program is handed one line, the daemon unfolds that line by the rule the program was started under', (quotes?.records.length ?? 0) > 0 && refusedBy(quoted.pid)(quotes?.before) && refusedBy(quoted.pid)(quotes?.after), JSON.stringify({ quoted, quotes }))
} finally {
  if (ofProfileTwo !== undefined) await stopGateDaemon(ofProfileTwo)
  if (daemon !== undefined) await stopGateDaemon(daemon)
  removeScratch(scratch)
}

console.log(failures === 0 ? '\nprove-slow-control-gate-home: ALL LAWS HOLD' : `\nprove-slow-control-gate-home: ${failures} FAILURE(S)`)
process.exit(failures === 0 ? 0 : 1)
