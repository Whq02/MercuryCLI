#!/usr/bin/env bun
import { spawnSync } from 'node:child_process'
import { chmodSync, lstatSync, mkdirSync, readdirSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, isAbsolute, join } from 'node:path'
import { BOOT_FACE_READY } from '../lib/bootFace.ts'
import { builtDist, FIXTURE_MODEL } from '../lib/builtProduct.ts'
import { ask, startGateDaemon, stopGateDaemon } from '../lib/controlGateDaemon.ts'
import { startFixtureApi } from '../lib/fixtureApi.ts'
import { FIXTURE_API_KEY } from '../lib/firstRunSeed.ts'
import { nodeBinPath } from '../lib/nodeBin.ts'
import { driveWindow, dropWindowHomes, windowHome } from '../lib/windowDrive.ts'

const at = windowHome('window-and-daemon-sharing-one-address-in-a-home-too-long-for-a-control-socket')
const windowTemp = join(at.home, 'window-temp')
mkdirSync(windowTemp)
let failures = 0
function check(label: string, ok: boolean, detail: unknown): void {
  if (!ok) failures++
  console.log(`[${ok ? 'PASS' : 'FAIL'}] ${label}${ok ? '' : ` — ${JSON.stringify(detail)} — the daemon and its clients must choose the same control address in src/daemon/control/controlSocket.ts`}`)
}

async function drive(name: string, daemonTemp: string, screenTemp: string): Promise<string> {
  const prompt = `Where are you, ${name}?`
  const answer = `MEETING-${name}-CONFIRMED`
  const api = await startFixtureApi([{ kind: 'text', whenSaid: prompt, text: answer }])
  try {
    const credentials = { ANTHROPIC_API_KEY: FIXTURE_API_KEY, ANTHROPIC_BASE_URL: api.url }
    const daemon = await startGateDaemon(join(at.home, 'service'), { ...credentials, TMPDIR: daemonTemp }, at.home)
    try {
      const before = await ask(daemon.sock, { op: 'hello' })
      const screen = await driveWindow({ ...at, name, env: { ...at.env, ...credentials, TMPDIR: screenTemp } }, ['--model', FIXTURE_MODEL], [
        { awaitText: '↑↓', awaitPattern: BOOT_FACE_READY, awaitSettleTicks: 2, data: '\r' },
        { awaitText: '? for shortcuts', awaitSettleTicks: 3, data: `${prompt}\r` },
        { awaitText: answer, awaitSettleTicks: 2, data: '', mark: 'answer' },
      ])
      const after = await ask(daemon.sock, { op: 'hello' })
      check(`${name}: a window opened from another folder gets its answer while the same daemon serves`,
        at.cwd !== daemon.cwd && before.ready === true && after.ready === true && before.pid !== undefined && before.pid === after.pid && screen.reached && screen.frame('answer').includes(answer),
        { before: before.pid, after: after.pid, reach: screen.reach, screen: screen.last.slice(-500) })
      return daemon.sock
    } finally { await stopGateDaemon(daemon) }
  } finally { await api.close() }
}

function checkPosixFolder(plane: string): void {
  const uid = process.getuid!()
  const name = `mercury-${uid}`
  const folder = dirname(plane)
  const stats = lstatSync(folder)
  check('the long address is in a real temp folder owned by this user that nobody else can write',
    folder === join('/tmp', name) && stats.isDirectory() && stats.uid === uid && (stats.mode & 0o022) === 0,
    { folder, uid: stats.uid, mode: (stats.mode & 0o777).toString(8) })

  const preload = join(at.home, 'temp-root.cjs')
  writeFileSync(preload, `
const path = require('node:path'), fs = require('node:fs')
const join = path.join, stat = fs.lstatSync
const base = process.env.PROOF_TEMP_BASE
const folder = join(base, ${JSON.stringify(name)})
path.join = (root, ...rest) => join(root === '/tmp' ? base : root, ...rest)
fs.lstatSync = (file, ...args) => {
  const entry = stat(file, ...args)
  if (entry && file === folder && process.env.PROOF_OTHER_OWNER) Object.defineProperty(entry, 'uid', { value: process.getuid() + 1 })
  return entry
}
require('node:module').syncBuiltinESMExports()
`)
  for (const [kind, reason] of [
    ['link', 'not a link'],
    ['another owner', 'belongs to another user'],
    ['writable by others', 'other users can write'],
  ] as const) {
    const base = join(at.home, kind)
    const candidate = join(base, name)
    const target = join(at.home, `target-${kind}`)
    mkdirSync(base)
    mkdirSync(target)
    if (kind === 'link') symlinkSync(target, candidate)
    else mkdirSync(candidate, { mode: 0o700 })
    if (kind === 'writable by others') chmodSync(candidate, 0o722)
    for (const verb of ['status', 'run']) {
      const daemon = join(at.home, `daemon-${kind}-${verb}`)
      mkdirSync(daemon)
      if (verb === 'status') writeFileSync(join(daemon, 'daemon.json'), JSON.stringify({ pid: process.pid, startedAt: Date.now(), controlSock: join(base, 'hermes-daemon-0123456789ab.sock') }))
      const env = { ...at.env, MERCURY_DAEMON_DIR: daemon, PROOF_TEMP_BASE: base, PROOF_OTHER_OWNER: kind === 'another owner' ? '1' : '' }
      const ran = spawnSync(nodeBinPath(), ['--require', preload, builtDist(), 'daemon', verb], { cwd: at.cwd, env, encoding: 'utf8', timeout: 15_000 })
      const words = `${ran.stdout}\n${ran.stderr}`
      const clean = readdirSync(base).join() === name && readdirSync(candidate).length === 0 && readdirSync(target).length === 0
      check(`daemon ${verb} refuses the control folder by name (${kind}) and leaves no socket in the shared folder or its target`,
        ran.status === 1 && words.includes(candidate) && words.includes('control socket') && words.includes(reason) && clean,
        { code: ran.status, error: ran.error?.message, clean, words: words.slice(0, 330) })
    }
  }
}

try {
  const absolute = await drive('distinct-absolute-temps', tmpdir(), windowTemp)
  const relative = await drive('same-relative-temp', '.', '.')
  check('the address in the same long daemon home is absolute and independent of both temp folders', isAbsolute(absolute) && absolute === relative, { absolute, relative })
  if (process.platform !== 'win32') checkPosixFolder(absolute)
} finally { dropWindowHomes() }
process.exitCode = failures === 0 ? 0 : 1
