#!/usr/bin/env bun
import { spawn, spawnSync, type ChildProcess } from 'node:child_process'
import { chmodSync, constants, copyFileSync, existsSync, lstatSync, mkdirSync, mkdtempSync, openSync, readdirSync, readFileSync, readlinkSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { removeScratch } from '../lib/removeScratch.ts'
import { stageInstall } from '../lib/stagedInstall.ts'
import { untilAsync } from '../lib/untilAsync.ts'
import { skipProof } from '../lib/captureDriver.ts'

if (process.platform === 'win32') {
  skipProof('old-window-daemon-node', 'the source deploy is a POSIX install')
}

let failures = 0
const check = (label: string, ok: boolean, detail = ''): void => {
  if (!ok) failures++
  console.log(`  [${ok ? 'PASS' : 'FAIL'}] ${label}${ok ? '' : ` — ${detail} — the daemon a window starts must run on the Node beside the script it starts (spawnOwnedDaemon in src/daemon/control/ownedDaemon.ts, nodeForBuild in src/daemon/control/daemonBuild.ts)`}`)
}

const SCRATCH = realpathSync(mkdtempSync(join(tmpdir(), 'owd-')))
const staged = stageInstall('source', join(SCRATCH, 'h'))
const runtime = join(staged.home, 'runtime')
const project = join(SCRATCH, 'p')
mkdirSync(project)

const build = (name: string, tree: string): string => {
  const from = join(runtime, 'builds', 'staged')
  const to = join(runtime, 'builds', name)
  mkdirSync(to)
  for (const entry of readdirSync(from)) {
    if (lstatSync(join(from, entry)).isSymbolicLink()) symlinkSync(readlinkSync(join(from, entry)), join(to, entry))
    else copyFileSync(join(from, entry), join(to, entry), constants.COPYFILE_FICLONE)
  }
  const manifest = JSON.parse(readFileSync(join(to, 'manifest.json'), 'utf8')) as { buildTree: string }
  writeFileSync(join(to, 'manifest.json'), JSON.stringify({ ...manifest, buildTree: tree + manifest.buildTree.slice(tree.length) }))
  return join(to, 'mercury.mjs')
}
const running = build('running', 'a1a1a1a1a1a1')
const window = build('window', 'c3c3c3c3c3c3')
const shipped = realpathSync(join(runtime, 'builds', 'staged', 'vendor', 'node', 'bin', 'node'))
const oldNode = join(SCRATCH, 'old-node', 'bin', 'node')
mkdirSync(dirname(oldNode), { recursive: true })
copyFileSync(shipped, oldNode, constants.COPYFILE_FICLONE)
chmodSync(oldNode, 0o755)

const daemonPid = (): number | null => {
  try {
    return (JSON.parse(readFileSync(join(staged.home, 'daemon', 'daemon.json'), 'utf8')) as { pid?: number }).pid ?? null
  } catch {
    return null
  }
}
const startedWith = (pid: number): string => spawnSync('ps', ['-o', 'args=', '-p', String(pid)], { encoding: 'utf8' }).stdout.trim()

console.log('============================================================')
console.log(' a window running on another Node restarts its daemon on the Node beside the daemon\'s script')
console.log('============================================================')
const log = join(SCRATCH, 'daemon.log')
let first: ChildProcess | undefined
try {
  first = spawn(shipped, [running, 'daemon', 'run', project], { cwd: project, env: staged.env, stdio: ['ignore', openSync(log, 'a'), openSync(log, 'a')], detached: true })
  const up = await untilAsync(() => existsSync(join(staged.home, 'daemon', 'control.sock')) && daemonPid() === first?.pid, 60_000)
  check('a daemon of another build runs in the home', up, readFileSync(log, 'utf8').slice(-400))
  const restart = spawnSync(oldNode, [window, 'daemon', 'restart'], { cwd: project, env: staged.env, encoding: 'utf8', timeout: 60_000 })
  const successor = await untilAsync(() => {
    const pid = daemonPid()
    return pid !== null && pid !== first?.pid && existsSync(join(staged.home, 'daemon', 'control.sock'))
  }, 60_000)
  check('the window started a new daemon', successor, `rc=${restart.status} ${restart.stderr.trim().slice(-400)}`)
  const pid = daemonPid()
  const args = pid === null ? '' : startedWith(pid)
  check('the new daemon runs the window\'s script on the Node beside it', args.startsWith(`${shipped} `) && args.includes(window), args)
  check('the new daemon does not run on the Node the window was started with', !args.startsWith(oldNode), args)
} finally {
  spawnSync(shipped, [window, 'daemon', 'stop'], { cwd: project, env: staged.env, timeout: 60_000 })
  for (const pid of [first?.pid, daemonPid()]) {
    try {
      if (pid !== undefined && pid !== null) process.kill(-pid, 'SIGKILL')
    } catch {
      continue
    }
  }
  removeScratch(SCRATCH)
}

console.log(failures === 0 ? '\nprove-slow-old-window-daemon-node: ALL HOLD' : `\nprove-slow-old-window-daemon-node: ${failures} FAIL`)
process.exit(failures === 0 ? 0 : 1)
