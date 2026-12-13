#!/usr/bin/env bun
import { closeSync, existsSync, mkdirSync, mkdtempSync, openSync, readFileSync, realpathSync, renameSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { MERCURY_DAEMON_PROTO } from '../../src/daemon/control/protocol.ts'
import { sameCommandFor } from '../../src/daemon/run/restart.ts'
import { DIST, NODE, ask, type Reply } from '../lib/controlGateDaemon.ts'
import { folderOfProcess } from '../lib/processFolder.ts'
import { removeScratch } from '../lib/removeScratch.ts'
import { untilAsync } from '../lib/untilAsync.ts'

const { reapDaemonFoldersSync, spawnScratchDaemon } = createRequire(import.meta.url)('../lib/proofScratch.cjs') as {
  reapDaemonFoldersSync: (folders: string[]) => void
  spawnScratchDaemon: typeof import('node:child_process').spawn
}

const HINT = 'a daemon enters its own folder as it starts (standInDaemonHome in src/daemon/control/daemonHome.ts), its successor is given the folder it serves whole (sameCommandFor in src/daemon/run/restart.ts), and it takes the lock within the wait for its predecessor (daemonRun in src/daemon/control/main.ts); rebuild with bun run build.ts'

let failures = 0
function check(label: string, ok: boolean, detail: unknown = ''): void {
  if (!ok) failures++
  console.log(`  [${ok ? 'PASS' : 'FAIL'}] ${label}${ok ? '' : ` — ${typeof detail === 'string' ? detail : JSON.stringify(detail)} — ${HINT}`}`)
}

type Kept = { pid: number; dir: string; controlSock: string }
type Daemon = Kept & { home: string; key: string }

function recordOf(home: string): Kept | null {
  try {
    return JSON.parse(readFileSync(join(home, 'daemon', 'daemon.json'), 'utf8')) as Kept
  } catch {
    return null
  }
}

const daemonLog = (home: string): string => join(home, 'daemon', 'daemon.log')

function showDaemonLog(home: string): void {
  try {
    console.error(`daemon.log in ${home}:\n${readFileSync(daemonLog(home), 'utf8').trimEnd()}`)
  } catch (error) {
    console.error(`could not read ${daemonLog(home)}: ${error}`)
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

function start(home: string, bornIn: string, words: string[], preload?: string): Promise<Daemon> {
  mkdirSync(join(home, 'daemon'), { recursive: true })
  const env: NodeJS.ProcessEnv = { PATH: process.env.PATH, HOME: join(home, '..'), USERPROFILE: join(home, '..'), SystemRoot: process.env.SystemRoot, TMPDIR: process.env.TMPDIR, MERCURY_CONFIG_DIR: home, MERCURY_CREDENTIAL_STORE: 'file', MERCURY_LOCAL_PROBE_TARGETS: 'none' }
  if (preload) env.NODE_OPTIONS = `--require="${preload.replaceAll('\\', '/')}"`
  const log = openSync(daemonLog(home), 'a', 0o600)
  try {
    spawnScratchDaemon(NODE, [DIST, 'daemon', 'run', ...words], { cwd: bornIn, env, stdio: ['ignore', log, log], detached: true, windowsHide: true }).unref()
  } finally {
    closeSync(log)
  }
  return answering(home, undefined).catch(error => {
    showDaemonLog(home)
    throw error
  })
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

async function restarted(daemon: Daemon): Promise<Daemon | null> {
  const restart = await says(daemon, { op: 'restart-when-idle' })
  try {
    return await answering(daemon.home, daemon.pid)
  } catch (error) {
    showDaemonLog(daemon.home)
    check('a restart brings a successor', false, { restart, successor: String(error) })
    return null
  }
}

function outsideOf(folder: string, daemon: Daemon): { holds: boolean; detail: unknown } {
  const stands = folderOfProcess(daemon.pid)
  const own = realpathSync(join(daemon.home, 'daemon'))
  return { holds: stands === null || stands === own, detail: { stands, folder, own } }
}

const BUSY_CLAIM = `if (process.argv[2] === 'daemon' && process.env.MERCURY_DAEMON_SUCCESSOR_OF) {
  const fs = require('node:fs/promises')
  const link = fs.link
  let first = true
  fs.link = async (from, to) => {
    if (!first || require('node:path').basename(to) !== 'daemon.lock') return link(from, to)
    first = false
    await fs.writeFile(to + '.busy', String(process.pid))
    throw Object.assign(new Error('the lock file is busy'), { code: 'EBUSY' })
  }
  require('node:module').syncBuiltinESMExports()
}`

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
  const successor = await restarted(named)
  if (successor !== null) {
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

  const third = join(scratch, 'three', 'work')
  mkdirSync(third, { recursive: true })
  const preload = join(scratch, 'busy-claim.cjs')
  writeFileSync(preload, BUSY_CLAIM)
  homes.push(join(scratch, 'three', 'home'))
  const bare = await start(homes[2]!, third, [], preload)
  const again = await restarted(bare)
  const lock = join(bare.home, 'daemon', 'daemon.lock')
  const tried = existsSync(`${lock}.busy`) ? Number(readFileSync(`${lock}.busy`, 'utf8')) : null
  const holder = existsSync(lock) ? JSON.parse(readFileSync(lock, 'utf8')).pid : null
  check('the same successor that found the lock file busy takes it and answers for the original folder', again !== null && tried === again.pid && holder === tried && again.dir === third, { tried, holder, pid: again?.pid, dir: again?.dir })
  if (again !== null) check('asked to stop after taking the lock, it is gone within fifteen seconds', await stopped(again), again.pid)
} finally {
  reapDaemonFoldersSync(homes)
  removeScratch(scratch)
}

console.log(failures === 0 ? '\nALL HOLD' : `\n${failures} FAILED`)
process.exit(failures === 0 ? 0 : 1)
