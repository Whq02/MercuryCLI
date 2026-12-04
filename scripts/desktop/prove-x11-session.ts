#!/usr/bin/env bun
import { spawn, spawnSync, type ChildProcess } from 'node:child_process'
import { existsSync, mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

const ROOT = resolve(import.meta.dir, '..', '..')
const INSIDE = process.argv[2] === '--inside' ? (process.argv[3] ?? '') : ''
const X_SOCKETS = '/tmp/.X11-unix'
const BUTTON_1 = 0x100
const SOURCE_HINT = 'change native/desktop/src/x11.rs'

const warn = (line: string): void => console.log(`  [WARN] ${line}`)
const sleep = (ms: number): Promise<void> => new Promise(done => setTimeout(done, ms))

if (INSIDE === '') {
  if (process.platform !== 'linux') {
    warn('the X11 driver is the Linux road — these rows run on Linux only')
    console.log('\nprove-x11-session: green (not Linux)')
    process.exit(0)
  }
  if (spawnSync('Xvfb', ['-version'], { stdio: 'ignore' }).error) {
    warn('no Xvfb on PATH — the rows drive a bare X server of their own (Debian/Ubuntu: apt-get install xvfb)')
    console.log('\nprove-x11-session: green (no Xvfb: nothing was driven)')
    process.exit(0)
  }
  let number = 90
  while (existsSync(`${X_SOCKETS}/X${number}`) || existsSync(`/tmp/.X${number}-lock`)) number++
  const env: Record<string, string> = {}
  for (const [key, value] of Object.entries(process.env)) if (value !== undefined && !['XAUTHORITY', 'WAYLAND_DISPLAY', 'XDG_SESSION_TYPE'].includes(key)) env[key] = value
  env.DISPLAY = `:${number}`
  const run = spawnSync(process.execPath, [import.meta.path, '--inside', env.DISPLAY], { cwd: ROOT, env, stdio: 'inherit', timeout: 180_000 })
  process.exit(run.status ?? 1)
}

const SCRATCH = realpathSync(mkdtempSync(join(tmpdir(), 'x11-session-')))
process.env.MERCURY_CONFIG_DIR = join(SCRATCH, 'home')
process.env.MERCURY_CREDENTIAL_STORE = 'file'
process.env.MERCURY_DAEMON_DIR = join(SCRATCH, 'daemon')
process.env.NODE_ENV = 'test'
process.env.BROWSER = '/usr/bin/true'
;(globalThis as Record<string, unknown>).MACRO = { VERSION: '1.0.0' }
process.chdir(ROOT)

let failures = 0
const check = (label: string, cond: boolean, detail = ''): void => {
  console.log(`  [${cond ? 'PASS' : 'FAIL'}] ${label}${!cond && detail ? ' — ' + detail.slice(0, 400) : ''}`)
  if (!cond) failures++
}

const socket = `${X_SOCKETS}/X${INSIDE.slice(1)}`
const startServer = async (): Promise<ChildProcess> => {
  const server = spawn('Xvfb', [INSIDE, '-screen', '0', '1280x800x24', '-nolisten', 'tcp'], { stdio: 'ignore' })
  for (let i = 0; i < 100 && !existsSync(socket); i++) await sleep(50)
  await sleep(200)
  return server
}
const stopServer = (server: ChildProcess): Promise<void> =>
  new Promise(done => {
    server.once('exit', () => done())
    server.kill('SIGTERM')
  })

type Seen = { ok: true; mask: number } | { ok: false; note: string }
const pointerAtServer = (): Seen | null => {
  const { dlopen, FFIType, ptr } = require('bun:ffi') as typeof import('bun:ffi')
  let lib
  try {
    lib = dlopen('libX11.so.6', {
      XOpenDisplay: { args: [FFIType.ptr], returns: FFIType.ptr },
      XDefaultRootWindow: { args: [FFIType.ptr], returns: FFIType.u64 },
      XQueryPointer: { args: [FFIType.ptr, FFIType.u64, FFIType.ptr, FFIType.ptr, FFIType.ptr, FFIType.ptr, FFIType.ptr, FFIType.ptr, FFIType.ptr], returns: FFIType.i32 },
      XCloseDisplay: { args: [FFIType.ptr], returns: FFIType.i32 },
    })
  } catch {
    return null
  }
  const display = lib.symbols.XOpenDisplay(null)
  if (!display) return { ok: false, note: `a second client could not open ${INSIDE}` }
  const windows = [new BigUint64Array(1), new BigUint64Array(1)]
  const places = [new Int32Array(1), new Int32Array(1), new Int32Array(1), new Int32Array(1)]
  const mask = new Uint32Array(1)
  lib.symbols.XQueryPointer(display, lib.symbols.XDefaultRootWindow(display), ptr(windows[0]!), ptr(windows[1]!), ptr(places[0]!), ptr(places[1]!), ptr(places[2]!), ptr(places[3]!), ptr(mask))
  lib.symbols.XCloseDisplay(display)
  return { ok: true, mask: mask[0]! }
}

const finish: (note: string) => never = note => {
  rmSync(SCRATCH, { recursive: true, force: true })
  console.log(failures > 0 ? `\nprove-x11-session: RED (${failures})` : `\nprove-x11-session: green${note ? ` (${note})` : ''}`)
  process.exit(failures > 0 ? 1 : 0)
}

const native = await import('../../src/integrations/desktop/nativeDriver.js')
let server = await startServer()
const resolved = native.resolveNativeDesktopDriver()
if (resolved.state !== 'ok') {
  await stopServer(server)
  warn(`no desktop driver on this host, so nothing was driven: ${resolved.note}`)
  finish('no pack')
}
const driver = resolved.driver
const signal = new AbortController().signal
console.log(`a bare X server of this proof's own on ${INSIDE}: no window manager, no other client, no monitor marked primary`)

console.log('\n[1] the display list')
const list = await driver.displays()
const shown = list.ok ? list.value.displays : []
check('a server that marks no monitor primary still answers one primary display, first in the list', list.ok && shown.filter(display => display.primary).length === 1 && shown[0]?.primary === true, `${SOURCE_HINT} (displays); ${list.ok ? JSON.stringify(shown) : list.error.note}`)

console.log('\n[2] one call after another on a server with no other client')
const lost: string[] = []
for (let i = 0; i < 40; i++) {
  const moved = await driver.mouseMove({ x: 20 + i, y: 30 }, signal)
  const at = await driver.cursor()
  if (!moved.ok) lost.push(moved.error.note)
  else if (!at.ok) lost.push(at.error.note)
  else if (at.value.x !== 20 + i || at.value.y !== 30) lost.push(`moved to ${20 + i},30 and read ${at.value.x},${at.value.y}`)
}
check('forty moves, each read back by the next call, all answer', lost.length === 0, `${SOURCE_HINT} (connect: the server resets when its last client leaves); ${lost.length} of 40 lost, the first: ${lost[0] ?? ''}`)
const down = await driver.mouseDown('left', signal)
await sleep(300)
const whileHeld = pointerAtServer()
if (whileHeld === null) {
  warn('no libX11 on this host — the two rows that ask the server itself are skipped')
  await driver.releaseAll()
} else {
  check('a button pressed in one call is still down at the server 300 ms later', down.ok && whileHeld.ok && (whileHeld.mask & BUTTON_1) !== 0, `${SOURCE_HINT} (connect); ${down.ok ? JSON.stringify(whileHeld) : down.error.note}`)
  const released = await driver.releaseAll()
  await sleep(300)
  const after = pointerAtServer()
  check('releaseAll lets it go at the server', released.ok && after !== null && after.ok && (after.mask & BUTTON_1) === 0, `${SOURCE_HINT}; ${JSON.stringify(after)}`)
}
const started = performance.now()
for (let i = 0; i < 200; i++) await driver.cursor()
console.log(`  · 200 cursor() calls: ${((performance.now() - started) / 200).toFixed(3)} ms each`)

console.log('\n[3] a server that goes away')
await stopServer(server)
server = await startServer()
const again = await driver.cursor()
check('after another server takes the display, the next call answers', again.ok, `${SOURCE_HINT} (connect: a held connection the server has closed must be replaced once); ${again.ok ? '' : again.error.note}`)
await stopServer(server)
const gone = await driver.cursor()
check('with no server left, the call says the X server could not be reached', !gone.ok && gone.error.note.includes('the X server could not be reached'), `${SOURCE_HINT} (connect); ${JSON.stringify(gone)}`)
finish('')
