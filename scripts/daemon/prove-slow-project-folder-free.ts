#!/usr/bin/env bun
import { existsSync, mkdtempSync, readFileSync, realpathSync, renameSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { MERCURY_DAEMON_PROTO } from '../../src/daemon/control/protocol.ts'
import { ask } from '../lib/controlGateDaemon.ts'
import { startFixtureApi } from '../lib/fixtureApi.ts'
import { processesStandingIn } from '../lib/processFolder.ts'
import { removeScratch } from '../lib/removeScratch.ts'
import { untilAsync } from '../lib/untilAsync.ts'
import { driveKept, place } from '../lib/windowDrive.ts'

const { reapDaemonFoldersSync } = createRequire(import.meta.url)('../lib/proofScratch.cjs') as { reapDaemonFoldersSync: (folders: string[]) => void }

const HINT = 'a daemon enters its own folder as it starts (standInDaemonHome in src/daemon/control/daemonHome.ts) and a spare runner leaves a folder with the last window on it (aWindowWent in src/daemon/run/owner.ts); rebuild with bun run build.ts'
const ANSWER = 'fixture-folder-free'
const SETTLES_WITHIN_MS = 20_000

let failures = 0
function check(label: string, ok: boolean, detail: unknown = ''): void {
  if (!ok) failures++
  console.log(`  [${ok ? 'PASS' : 'FAIL'}] ${label}${ok ? '' : ` — ${typeof detail === 'string' ? detail : JSON.stringify(detail)} — ${HINT}`}`)
}

const alive = (pid: number): boolean => {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

const scratch = realpathSync(mkdtempSync(join(tmpdir(), 'folder-free-')))
const at = place(scratch, 'window')
const api = await startFixtureApi([{ kind: 'text', text: ANSWER }])
try {
  const window = await driveKept(at, 'leave', [
    { awaitText: 'New Session', requireAwait: true, awaitSettleTicks: 4, data: '\r' },
    { awaitText: 'Type a prompt', requireAwait: true, awaitSettleTicks: 5, data: 'say done' },
    { afterPrevTicks: 3, data: '\r' },
    { awaitText: ANSWER, requireAwait: true, awaitSettleTicks: 5, data: '/exit', mark: 'answer' },
    { afterPrevTicks: 4, data: '\r' },
  ], { env: { HOME: at.home, USERPROFILE: at.home, ANTHROPIC_BASE_URL: api.url, MERCURY_DAEMON_PERSIST: '1' }, total: 300, budgetMs: 90_000 })
  check('a window answers one turn and leaves with /exit', window.exit === '0' && window.seen(ANSWER), { exit: window.exit, end: window.endReason, last: window.frame().slice(-600) })

  const kept = JSON.parse(readFileSync(join(at.home, 'daemon', 'daemon.json'), 'utf8')) as { pid: number; dir: string; controlSock: string }
  const hello = await ask(kept.controlSock, { op: 'hello' })
  check('its daemon, started to outlive it, still answers and still serves the folder the window was opened in', hello.ready === true && hello.pid === kept.pid && realpathSync(kept.dir) === realpathSync(at.work), { hello, dir: kept.dir })
  const log = (): string => readFileSync(join(at.home, 'daemon', 'daemon.log'), 'utf8')
  check('while the window was open the daemon kept a spare runner in that folder', /warm runner pre-spawned: /.test(log()), log().split('\n').filter(line => line.includes('warm')).slice(-6))

  const until = Date.now() + SETTLES_WITHIN_MS
  let stand = processesStandingIn(at.work)
  while (stand !== null && stand.length > 0 && Date.now() < until) {
    await Bun.sleep(250)
    stand = processesStandingIn(at.work)
  }
  if (stand !== null) check('once the last window is gone, no process stands in the folder', stand.length === 0, stand)

  const moved = `${at.work}-moved`
  const renameUntil = Date.now() + SETTLES_WITHIN_MS
  let refused = ''
  for (;;) {
    try {
      renameSync(at.work, moved)
      refused = ''
      break
    } catch (error) {
      refused = String(error)
      if (Date.now() > renameUntil) break
      await Bun.sleep(250)
    }
  }
  check('the folder is moved while the daemon runs on', refused === '' && existsSync(moved) && !existsSync(at.work), refused)
  const after = await ask(kept.controlSock, { op: 'hello' })
  check('and the daemon answers afterwards as the same process', after.ready === true && after.pid === kept.pid, after)
  await ask(kept.controlSock, { op: 'shutdown', proto: MERCURY_DAEMON_PROTO, auth: readFileSync(join(at.home, 'daemon', 'control.key'), 'utf8').trim() })
  check('asked to stop, the daemon is gone within fifteen seconds', await untilAsync(() => !alive(kept.pid), 15_000, 100), { daemon: kept.pid })
} finally {
  await api.close()
  reapDaemonFoldersSync([at.home])
  removeScratch(scratch)
}

console.log(failures === 0 ? '\nALL HOLD' : `\n${failures} FAILED`)
process.exit(failures === 0 ? 0 : 1)
