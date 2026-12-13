#!/usr/bin/env bun
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readlinkSync, realpathSync, renameSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { MERCURY_DAEMON_PROTO } from '../../src/daemon/control/protocol.ts'
import { sameCommandFor } from '../../src/daemon/run/restart.ts'
import { DIST, NODE, ask, type Reply } from '../lib/controlGateDaemon.ts'
import { removeScratch } from '../lib/removeScratch.ts'
import { untilAsync } from '../lib/untilAsync.ts'

const { reapDaemonFoldersSync, spawnScratchDaemon } = createRequire(import.meta.url)('../lib/proofScratch.cjs') as {
  reapDaemonFoldersSync: (folders: string[]) => void
  spawnScratchDaemon: typeof import('node:child_process').spawn
}

const HINT = 'a daemon enters its own folder as it starts (standInDaemonHome in src/daemon/control/daemonHome.ts, called by daemonRun in src/daemon/control/main.ts) and its successor is given the folder it serves whole (sameCommandFor in src/daemon/run/restart.ts); rebuild with bun run build.ts'

let failures = 0
function check(label: string, ok: boolean, detail: unknown = ''): void {
  if (!ok) failures++
  console.log(`  [${ok ? 'PASS' : 'FAIL'}] ${label}${ok ? '' : ` — ${typeof detail === 'string' ? detail : JSON.stringify(detail)} — ${HINT}`}`)
}

type Kept = { pid: number; dir: string; controlSock: string }
type Daemon = Kept & { home: string; key: string }

function standsIn(pid: number): string | null {
  try {
    if (process.platform === 'linux') return realpathSync(readlinkSync(`/proc/${pid}/cwd`))
    if (process.platform === 'darwin') {
      const named = /^n(.+)$/m.exec(execFileSync('/usr/sbin/lsof', ['-a', '-p', String(pid), '-d', 'cwd', '-Fn'], { encoding: 'utf8' }))?.[1]
      return named === undefined ? null : realpathSync(named)
    }
  } catch (error) {
    return `unread: ${String(error)}`
  }
  return null
}

function recordOf(home: string): Kept | null {
  try {
    return JSON.parse(readFileSync(join(home, 'daemon', 'daemon.json'), 'utf8')) as Kept
  } catch {
    return null
  }
}

async function answering(home: string, not: number | undefined): Promise<Daemon> {
  const until = Date.now() + 60_000
  for (;;) {
    const record = recordOf(home)
    if (record !== null && record.pid !== not && existsSync(join(home, 'daemon', 'control.key'))) {
      const hello = await ask(record.controlSock, { op: 'hello' })
      if (hello.ready === true && hello.pid === record.pid) return { ...record, home, key: readFileSync(join(home, 'daemon', 'control.key'), 'utf8').trim() }
    }
    if (Date.now() > until) throw new Error(`no daemon came up in ${home}${not === undefined ? '' : ` after process ${not}`}: ${JSON.stringify(record)}`)
    await Bun.sleep(100)
  }
}

function start(home: string, bornIn: string, words: string[]): Promise<Daemon> {
  mkdirSync(home, { recursive: true })
  const env: NodeJS.ProcessEnv = { PATH: process.env.PATH, HOME: join(home, '..'), USERPROFILE: join(home, '..'), SystemRoot: process.env.SystemRoot, TMPDIR: process.env.TMPDIR, MERCURY_CONFIG_DIR: home, MERCURY_CREDENTIAL_STORE: 'file', MERCURY_LOCAL_PROBE_TARGETS: 'none' }
  spawnScratchDaemon(NODE, [DIST, 'daemon', 'run', ...words], { cwd: bornIn, env, stdio: 'ignore', detached: true, windowsHide: true }).unref()
  return answering(home, undefined)
}

const alive = (pid: number): boolean => {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

async function stopped(daemon: Daemon): Promise<boolean> {
  await says(daemon, { op: 'shutdown' })
  return untilAsync(() => !alive(daemon.pid), 15_000, 100)
}

const says = (daemon: Daemon, frame: Record<string, unknown>): Promise<Reply> => ask(daemon.controlSock, { proto: MERCURY_DAEMON_PROTO, auth: daemon.key, by: 'operator', ...frame })

function outsideOf(folder: string, daemon: Daemon): { holds: boolean; detail: unknown } {
  const stands = standsIn(daemon.pid)
  const own = realpathSync(join(daemon.home, 'daemon'))
  return { holds: stands === null || stands === own, detail: { stands, folder, own } }
}

const words = ['daemon', 'run']
check('a successor of a daemon started with no folder named is given the folder whole', JSON.stringify(sameCommandFor(words, undefined, '/at/work')) === JSON.stringify(['daemon', 'run', '/at/work']), sameCommandFor(words, undefined, '/at/work'))
check('a successor of a daemon started with a folder named from where it stood is given that folder whole, in its place', JSON.stringify(sameCommandFor(['--debug', 'daemon', 'run', 'work'], 'work', '/at/work')) === JSON.stringify(['--debug', 'daemon', 'run', '/at/work']), sameCommandFor(['--debug', 'daemon', 'run', 'work'], 'work', '/at/work'))
check('a folder named as the verb is spelled is replaced where the folder stands, not where the verb does', JSON.stringify(sameCommandFor(['daemon', 'run', 'run'], 'run', '/at/run')) === JSON.stringify(['daemon', 'run', '/at/run']), sameCommandFor(['daemon', 'run', 'run'], 'run', '/at/run'))

const scratch = realpathSync(mkdtempSync(join(tmpdir(), 'daemon-own-folder-')))
const homes: string[] = []
try {
  const project = join(scratch, 'one', 'project')
  mkdirSync(project, { recursive: true })
  homes.push(join(scratch, 'one', 'home'))
  const first = await start(homes[0]!, project, [project])
  check('a daemon started in a project folder, for that folder, serves it: its record names the folder', first.dir === project, first.dir)
  const outside = outsideOf(project, first)
  check('that daemon does not stand in the project folder: it stands in its own', outside.holds, outside.detail)
  const moved = `${project}-moved`
  let renamed = ''
  try {
    renameSync(project, moved)
  } catch (error) {
    renamed = String(error)
  }
  check('the project folder is moved while the daemon runs', renamed === '' && existsSync(moved) && !existsSync(project), renamed)
  const after = await says(first, { op: 'hello' })
  check('and the daemon answers afterwards as the same process', after.ready === true && after.pid === first.pid, after)
  check('asked to stop, it is gone within fifteen seconds', await stopped(first), first.pid)

  const above = join(scratch, 'two')
  const work = join(above, 'work')
  mkdirSync(work, { recursive: true })
  homes.push(join(above, 'home'))
  const named = await start(homes[1]!, above, ['work'])
  check('a daemon started with its folder named from where it stood serves that folder whole', named.dir === work, named.dir)
  const restart = await says(named, { op: 'restart-when-idle' })
  const successor = await answering(homes[1]!, named.pid).catch(error => String(error))
  if (typeof successor === 'string') check('a restart brings a successor', false, { restart, successor })
  else {
    check('the daemon that follows a restart serves the same folder', successor.dir === work && successor.pid !== named.pid, { before: named.dir, after: successor.dir })
    const stands = outsideOf(work, successor)
    check('and it does not stand in that folder either', stands.holds, stands.detail)
    let gone = ''
    try {
      removeScratch(work)
    } catch (error) {
      gone = String(error)
    }
    check('the folder is removed while the successor runs', gone === '' && !existsSync(work), gone)
    check('asked to stop, the successor is gone within fifteen seconds', await stopped(successor), successor.pid)
  }
} finally {
  reapDaemonFoldersSync(homes)
  removeScratch(scratch)
}

console.log(failures === 0 ? '\nALL HOLD' : `\n${failures} FAILED`)
process.exit(failures === 0 ? 0 : 1)
