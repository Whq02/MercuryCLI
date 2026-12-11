#!/usr/bin/env bun
import { spawn, spawnSync } from 'node:child_process'
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { captureEngineEntry, posixCaptureDriverOrSkip, vshotBudgetMs } from '../lib/captureDriver.ts'
import { FIXTURE_API_KEY, seedFirstRun } from '../lib/firstRunSeed.ts'
import { startFixtureApi } from '../lib/fixtureApi.ts'
import { pinRecorderTerminal } from '../lib/proofHome.ts'
import { removeScratch } from '../lib/removeScratch.ts'
import { untilAsync } from '../lib/untilAsync.ts'

const driver = posixCaptureDriverOrSkip('profile-family-drive')

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..')
const distArg = process.argv.indexOf('--dist')
const DIST = distArg < 0 ? join(ROOT, 'dist', 'mercury.mjs') : resolve(process.argv[distArg + 1]!)
if (!existsSync(DIST)) {
  console.error(`${DIST} is absent: build first with bun run build.ts`)
  process.exit(1)
}
const VENDORED_NODE = join(dirname(DIST), 'vendor', 'node', 'bin', 'node')
const NODE = existsSync(VENDORED_NODE) ? VENDORED_NODE : (Bun.which('node') ?? 'node')
const FIX = 'a home is read as a profile by standingOf in src/platform/profiles/profiles.ts (its marker, then the folder it stands beside and that folder\'s profiles.json); the page is src/screen/boot-face/BootProfilesScreen.tsx'
const END = '\u001b[F'
const GATE = { atTick: 999, requireAwait: true, minTick: 2, awaitSettleTicks: 4 }

type Grid = Array<Array<{ c?: string }>>
const textOf = (grid: Grid | undefined): string => (grid ?? []).map(row => row.map(cell => cell.c || ' ').join('').trimEnd()).join('\n')
const squash = (text: string): string => text.replace(/\s+/g, '')
function paneOf(frame: string): string {
  const rows = frame.split('\n')
  const top = rows.findIndex(row => row.includes('╭') && row.includes('╮'))
  if (top < 0) return squash(frame)
  const right = rows[top]!.indexOf('╮')
  return squash(rows.slice(top).map(row => row.slice(right + 1)).join(''))
}
const rowOf = (frame: string, id: number): string => {
  const line = frame.split('\n').find(row => new RegExp(`^[│❯\\s]*${id} · `).test(row)) ?? ''
  return line.slice(0, line.lastIndexOf('│') + 1).trim()
}

let checks = 0
let failures = 0
function check(label: string, ok: boolean, detail: string): void {
  checks++
  if (!ok) failures++
  console.log(`  [${ok ? 'PASS' : 'FAIL'}] ${label}${ok ? '' : ` — ${detail} — ${FIX}`}`)
}

const scratch = realpathSync(mkdtempSync(join(tmpdir(), 'profile-family-')))
const cwd = join(scratch, 'project')
const first = join(scratch, 'user', '.mercury')
const homeOf = (id: number): string => (id === 1 ? first : `${first}${id}`)
mkdirSync(cwd, { recursive: true })
for (const id of [1, 2, 3, 4, 5]) seedFirstRun(homeOf(id), [cwd])
writeFileSync(join(first, 'profiles.json'), JSON.stringify({ profiles: [{ id: 2 }, { id: 3, name: 'Work' }, { id: 4 }] }))
for (const id of [3, 4]) writeFileSync(join(homeOf(id), 'profile.json'), `${JSON.stringify({ first, id })}\n`)
cpSync(homeOf(3), homeOf(6), { recursive: true })

const fixture = await startFixtureApi([])

function envFor(home: string): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    HOME: join(scratch, 'user'),
    MERCURY_CONFIG_DIR: home,
    MERCURY_DAEMON_DIR: join(home, 'daemon'),
    MERCURY_CREDENTIAL_STORE: 'file',
    MERCURY_LOCAL_PROBE_TARGETS: 'none',
    MERCURY_REDUCED_MOTION: '1',
    MERCURY_UPDATE_NOTICE: '0',
    MERCURY_DISABLE_NONESSENTIAL_TRAFFIC: '1',
    ANTHROPIC_BASE_URL: fixture.url,
    ANTHROPIC_API_KEY: FIXTURE_API_KEY,
    BROWSER: '/usr/bin/true',
    TERM: 'xterm-256color',
  }
  for (const key of ['MERCURY_CRITTER', 'MERCURY_HOME', 'MERCURY_DIST', 'ANTHROPIC_AUTH_TOKEN', 'NODE_ENV', 'CI']) delete env[key]
  return pinRecorderTerminal(env)
}

async function daemonGone(home: string, env: NodeJS.ProcessEnv): Promise<boolean> {
  const record = join(home, 'daemon', 'daemon.json')
  const pid = existsSync(record) ? (JSON.parse(readFileSync(record, 'utf8')) as { pid?: number }).pid : undefined
  spawnSync(NODE, [DIST, 'daemon', 'stop'], { cwd, env, timeout: 30_000, stdio: 'ignore' })
  if (pid === undefined) return true
  return untilAsync(() => {
    try {
      process.kill(pid, 0)
      return false
    } catch {
      return true
    }
  }, 30_000)
}

async function page(name: string, home: string, last: { awaitText: string; data: string; ready: string }): Promise<{ list: string; end: string }> {
  const out = join(scratch, `${name}.json`)
  const config = join(scratch, `${name}.cfg.json`)
  writeFileSync(config, JSON.stringify({
    argv: [NODE, DIST],
    cols: 120,
    rows: 40,
    total: 200,
    out,
    title: name,
    sends: [
      { ...GATE, awaitText: 'New Session', data: `${END}\r` },
      { ...GATE, awaitText: last.awaitText, data: last.data, mark: 'list' },
    ],
    readyText: last.ready,
    readySettleTicks: 6,
  }))
  const env = envFor(home)
  const ended = await new Promise<{ code: number | null; said: string }>(resolveRun => {
    const child = spawn(driver.python, [captureEngineEntry(driver, ROOT), config], { cwd, env, stdio: ['ignore', 'pipe', 'pipe'] })
    let said = ''
    child.stdout.on('data', chunk => { said += String(chunk) })
    child.stderr.on('data', chunk => { said += String(chunk) })
    const wall = setTimeout(() => child.kill('SIGKILL'), vshotBudgetMs(150_000))
    child.on('exit', code => {
      clearTimeout(wall)
      resolveRun({ code, said })
    })
  })
  const stopped = await daemonGone(home, env)
  const capture = (existsSync(out) ? JSON.parse(readFileSync(out, 'utf8')) : {}) as { grid?: Grid; marks?: Array<{ label: string; grid: Grid }> }
  const list = textOf(capture.marks?.find(mark => mark.label === 'list')?.grid)
  const end = textOf(capture.grid)
  check(`${name}: the Profiles page opened and the window left no daemon behind`, ended.code === 0 && list !== '' && stopped, `the drive ended ${String(ended.code)}, daemon stopped ${String(stopped)}: ${ended.said.trim().slice(-400)}`)
  return { list, end }
}

try {
  console.log('a family of four: the first home lists profiles 2, 3 (Work) and 4; the folder of profile 2 was deleted and made again, so it holds no marker')
  const remade = await page('remade', homeOf(2), { awaitText: '1 · Profile 1', data: '', ready: '1 · Profile 1' })
  check('in the remade folder the page lists all four profiles by their numbers', [1, 2, 3, 4].every(id => rowOf(remade.list, id) !== '') && rowOf(remade.list, 3).includes('Work'), `the rows read: ${[1, 2, 3, 4, 5].map(id => rowOf(remade.list, id) || `no row ${id}`).join(' | ')}`)
  check('in the remade folder the row marked this one is profile 2, and Profile 1 is not marked', rowOf(remade.list, 2).includes('this one') && !rowOf(remade.list, 1).includes('this one') && /This one\s+Profile 2/.test(remade.list), `row 1: ${rowOf(remade.list, 1) || 'none'} | row 2: ${rowOf(remade.list, 2) || 'none'}`)
  const mended = existsSync(join(homeOf(2), 'profile.json')) ? readFileSync(join(homeOf(2), 'profile.json'), 'utf8') : '(no file)'
  check('the remade folder holds its marker again: the first home and the number 2', mended === `${JSON.stringify({ first, id: 2 })}\n`, `profile.json in it reads: ${mended.trim()}`)

  const fromFirst = await page('first', first, { awaitText: '1 · Profile 1', data: '', ready: '1 · Profile 1' })
  check('from the first home the same four rows show, and the first is this one', [1, 2, 3, 4].every(id => rowOf(fromFirst.list, id) !== '') && rowOf(fromFirst.list, 1).includes('this one') && !rowOf(fromFirst.list, 2).includes('this one') && rowOf(fromFirst.list, 5) === '', `the rows read: ${[1, 2, 3, 4, 5].map(id => rowOf(fromFirst.list, id) || `no row ${id}`).join(' | ')}`)

  console.log('a folder beside the first home, named with 5 on the end and started by hand: the list does not hold it')
  const beside = await page('beside', homeOf(5), { awaitText: '1 · Profile 1', data: END, ready: '❯ 5 · Profile 5' })
  check('it shows the family and itself as profile 5, this one', [1, 2, 3, 4, 5].every(id => rowOf(beside.list, id) !== '') && rowOf(beside.list, 5).includes('this one') && !rowOf(beside.list, 1).includes('this one'), `the rows read: ${[1, 2, 3, 4, 5].map(id => rowOf(beside.list, id) || `no row ${id}`).join(' | ')}`)
  check('with its row chosen the page says it is not in the list and that n puts it back', paneOf(beside.end).includes(squash('it is not in the list: n puts it back')), `the page reads: ${beside.end.split('\n').map(line => line.trim()).filter(Boolean).slice(-14).join(' | ')}`)
  check('a folder the list does not hold is given no marker', !existsSync(join(homeOf(5), 'profile.json')), 'profile.json was written in it')

  console.log('a copy of profile 3\'s folder under another name, its marker copied with it')
  const copy = await page('copy', homeOf(6), { awaitText: 'esc back', data: '', ready: 'esc back' })
  check('the copy is not shown as profile 3: no row is drawn and the page says the folder was copied or moved, naming the marker to remove', rowOf(copy.list, 3) === '' && rowOf(copy.list, 1) === '' && paneOf(copy.list).includes(squash('it was copied or moved')) && paneOf(copy.list).includes(squash(join(homeOf(6), 'profile.json'))), `the page reads: ${copy.list.split('\n').map(line => line.trim()).filter(Boolean).slice(-14).join(' | ')}`)
} catch (error) {
  check('the built product can be driven', false, error instanceof Error ? error.message : String(error))
} finally {
  await fixture.close()
  removeScratch(scratch)
}

console.log(`\nprofile-family-drive: ${checks} checks, ${failures} failed`)
process.exit(failures === 0 ? 0 : 1)
