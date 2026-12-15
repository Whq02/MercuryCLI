#!/usr/bin/env bun
import { childEnded } from '../lib/processGroup.ts'
import { spawn, spawnSync } from 'node:child_process'
import { copyFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { startFixtureApi, type ScriptedTurn } from '../lib/fixtureApi.ts'
import { seedFirstRun } from '../lib/firstRunSeed.ts'
import { hostLauncher } from '../lib/hostLauncher.ts'
import { noteProofSkip, skipProof } from '../lib/captureDriver.ts'
import { removeScratch } from '../lib/removeScratch.ts'

const at = process.argv.indexOf('--dist')
const distArg = resolve(at < 0 ? join(import.meta.dir, '../../dist') : process.argv[at + 1]!)
if (!existsSync(distArg)) { console.error(`FAIL run bundle exists: ${distArg}`); process.exit(1) }
const dist = distArg.endsWith('/mercury.mjs') ? resolve(distArg, '..') : distArg

let failures = 0
const check = (label: string, ok: boolean, detail = ''): void => { console.log(`${ok ? 'PASS' : 'FAIL'} ${label}${ok ? '' : `: ${detail}`}`); if (!ok) failures++ }


type Leg = 'TERM' | 'KILL'
const legOf = process.argv.find(a => a === '--leg=TERM' || a === '--leg=KILL') as `--leg=${Leg}` | undefined
const legs: Leg[] = legOf === undefined ? ['TERM', 'KILL'] : [legOf.slice('--leg='.length) as Leg]
if (process.platform === 'win32') await killOnWindows()
const launcher = hostLauncher()
if (launcher.state !== 'built') skipProof('launcher-signal', `${legs.join(' and ')}: ${launcher.skip}`)

const work = realpathSync(mkdtempSync(join(tmpdir(), 'launcher-signal-')))
const install = join(work, 'install')
mkdirSync(install, { recursive: true })
cpSync(dist, install, { recursive: true })
rmSync(join(install, 'mercury'), { force: true })
rmSync(join(install, 'mercury.cmd'), { force: true })
rmSync(join(install, 'mercury.ps1'), { force: true })
copyFileSync(launcher.path, join(install, 'mercury'))
const nodeBin = process.execPath

try {
  for (const leg of legs) {
    const home = realpathSync(mkdtempSync(join(tmpdir(), `launcher-${leg.toLowerCase()}-`)))
    seedFirstRun(home, [home])
    const api = await startFixtureApi([{ kind: 'hang', deltas: ['The turn is open.'] }])
    const cwd = join(home, 'project')
    mkdirSync(cwd)
    const child = spawn(join(install, 'mercury'), ['run', '--format', 'rows', 'reply with PONG'], {
      cwd,
      env: {
        HOME: home,
        PATH: process.env.PATH,
        TMPDIR: tmpdir(),
        MERCURY_CONFIG_DIR: home,
        MERCURY_HOME: home,
        MERCURY_CREDENTIAL_STORE: 'file',
        MERCURY_LOCAL_PROBE_TARGETS: 'none',
        MERCURY_DAEMON_DIR: join(home, 'daemon'),
        MERCURY_NO_BANNER: '1',
        ANTHROPIC_API_KEY: 'fixture-key',
        ANTHROPIC_BASE_URL: api.url,
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    let out = ''
    child.stdout.on('data', d => { out += String(d) })
    child.stderr.on('data', d => { out += String(d) })
    const startFailure = await Promise.race([api.messageRequestStarted(1).then(() => null), new Promise<Error>(resolve => child.once('error', resolve))])
    if (startFailure !== null) {
      check(`${leg}: the launcher starts`, false, `${startFailure.message}; node scripts/release/windowsLauncher.mjs must build a launcher this host can start`)
      await api.close()
      rmSync(home, { recursive: true, force: true })
      continue
    }
    const launcherPid = child.pid!
    const started = Date.now()
    const exited = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>(resolve =>
      child.on('exit', (code, signal) => resolve({ code, signal })))
    const descendantsOf = (rootPid: number): number[] => {
      const snapshot = spawnSync('ps', ['-axo', 'pid=,ppid='], { encoding: 'utf8' }).stdout
        .split('\n').map(l => l.trim()).filter(Boolean).map(l => l.split(/\s+/))
        .map(parts => ({ pid: Number(parts[0]), ppid: Number(parts[1]) }))
      const childrenOf = new Map<number, number[]>()
      for (const row of snapshot) {
        if (!Number.isFinite(row.pid) || !Number.isFinite(row.ppid)) continue
        const list = childrenOf.get(row.ppid) ?? []
        list.push(row.pid)
        childrenOf.set(row.ppid, list)
      }
      const found: number[] = []
      let frontier = [rootPid]
      for (let depth = 0; depth < 5 && frontier.length > 0; depth++) {
        const next: number[] = []
        for (const pid of frontier) for (const kid of childrenOf.get(pid) ?? []) {
          if (kid === process.pid || found.includes(kid)) continue
          found.push(kid)
          next.push(kid)
        }
        frontier = next
      }
      return found
    }
    const runPids = descendantsOf(launcherPid)
    process.kill(launcherPid, leg === 'TERM' ? 'SIGTERM' : 'SIGKILL')
    const wall = new Promise<'timeout'>(r => setTimeout(() => r('timeout'), 60_000).unref?.())
    const outcome = await Promise.race([exited.then(r => ({ ...r, kind: 'exit' as const })), wall.then(w => ({ kind: w, code: null, signal: null }))])
    const elapsed = Date.now() - started
    await new Promise(r => setTimeout(r, 1500))
    const aliveAfter = (() => {
      const snapshot = spawnSync('ps', ['-axo', 'pid='], { encoding: 'utf8' }).stdout
        .split('\n').map(l => l.trim()).filter(Boolean).map(l => Number(l))
      return runPids.filter(pid => snapshot.includes(pid))
    })()
    const rows = out.trim().split('\n').filter(Boolean).map(l => { try { return JSON.parse(l) } catch { return null } }).filter(r => r !== null) as Array<Record<string, unknown>>
    const outcomeRows = rows.filter(r => r.type === 'outcome')
    const lastOutcome = outcomeRows.at(-1)
    if (leg === 'TERM') {
      check('TERM: the launcher run exits 143 (the runtime ended the run, wrote its row, exited with the signal code)', outcome.kind === 'exit' && outcome.code === 143, `${JSON.stringify(outcome)}; the TERM handler in src/daemon/runner/boot/ownSignals.ts must settle the run with 143, and boot in native/windows-launcher/src/unix.rs must exec the runtime so the signal reaches it`)
      check('TERM: the exit is prompt (the turn is ended, not waited out)', outcome.kind === 'exit' && elapsed < 30_000, `${elapsed}ms; the SIGTERM handler in src/daemon/runner/boot/ownSignals.ts must abort the open turn instead of waiting for it`)
      check('TERM: the final row says the run was interrupted, not completed', typeof lastOutcome?.status === 'string' && lastOutcome.status === 'interrupted', `${JSON.stringify(lastOutcome)}; the SIGTERM handler in src/daemon/runner/boot/ownSignals.ts must write an interrupted outcome row before exit`)
      check(`TERM: no orphaned run survives the signal (${runPids.length} pid(s) at signal time)`, aliveAfter.length === 0, `still alive: ${aliveAfter.join(' ')}; boot in native/windows-launcher/src/unix.rs must exec the runtime (not run it as a child) so a signal to the launcher pid reaches the run`)
    } else {
      check('KILL: the launcher run dies (no exit code, killed)', outcome.kind === 'exit' && outcome.signal === 'SIGKILL', `${JSON.stringify(outcome)}; boot in native/windows-launcher/src/unix.rs must exec the runtime so the launcher pid is the runtime pid`)
      check(`KILL: no orphaned run finishes the work behind the caller (${runPids.length} pid(s) at signal time)`, aliveAfter.length === 0, `still alive: ${aliveAfter.join(' ')}; boot in native/windows-launcher/src/unix.rs must exec the runtime (not run it as a child) so a signal to the launcher pid reaches the run`)
    }
    if (!childEnded(child)) child.kill('SIGKILL')
    for (const pid of runPids) { try { process.kill(pid, 'SIGKILL') } catch { } }
    await api.close()
    rmSync(home, { recursive: true, force: true })
  }
} finally {
  spawnSync('pkill', ['-9', '-f', work])
  rmSync(work, { recursive: true, force: true })
}
process.exit(failures === 0 ? 0 : 1)

async function killOnWindows(): Promise<never> {
  if (legs.includes('TERM')) noteProofSkip('launcher-signal', 'TERM: the signal under proof is a POSIX signal, sent to a launcher that has become the run. On Windows the launchers wait on the run instead, and what a person can send there is driven through them: Ctrl+C on a start card by §8 of scripts/ui/prove-slow-start-cards-exit-chord-drive.ts, Ctrl+Break and the window’s close by B3 and B4 of scripts/engine-connector/prove-slow-ctrl-break-cuts-turn-drive.ts')
  if (!legs.includes('KILL')) process.exit(0)
  const launcher = hostLauncher()
  if (launcher.state !== 'built') skipProof('launcher-signal', `KILL: ${launcher.skip}`)
  const { stageInstall } = await import('../lib/stagedInstall.ts')
  const { shellTreeChain, shellTreeWords, windowsProcessesNaming, windowsProcessesNamingUntil } = await import('../lib/toolShellTree.ts')
  const { environmentOf, jobHandlesOf } = await import('../lib/windowsJobs.ts')
  const { cmdLauncher, parseEnginesNode, ps1Launcher } = (await import('../release/launcherTemplates.mjs')) as { cmdLauncher: (policy: unknown) => string; parseEnginesNode: (range: string | undefined) => unknown; ps1Launcher: (policy: unknown) => string }
  const { engines } = JSON.parse(readFileSync(join(import.meta.dir, '..', '..', 'package.json'), 'utf8')) as { engines?: { node?: string } }
  const ends = 'preflight in src/boot/entrypoints/preflight.ts must end the run with each process MERCURY_WAITED_BY names (endWithWaiters in src/platform/processes/holdSessionJob.ts, job_end_with in native/crates/napi/src/job.rs), and each launcher must add itself there (name_the_waiter in native/windows-launcher/src/windows.rs; in scripts/release/launcherTemplates.mjs a version’s mercury.cmd adds its cmd.exe as parent and its mercury.ps1 the PowerShell it runs in)'
  const unhanded = 'preflight in src/boot/entrypoints/preflight.ts must delete MERCURY_WAITED_BY from the environment before the run starts anything'
  const givesBack = 'endWithWaiters in src/platform/processes/holdSessionJob.ts must give each job back at the run’s own end (jobGiveBack, give_back in native/crates/napi/src/job.rs): the kill-on-close mark taken off, the waiter’s copy closed, then its own'
  const handed = (read: { variables: string[] } | { unread: string }): string | null => ('unread' in read ? read.unread : (read.variables.find(variable => variable.toUpperCase().startsWith('MERCURY_WAITED_BY=')) ?? null))
  const work = realpathSync(mkdtempSync(join(tmpdir(), 'launcher-signal-')))
  const stage = (name: string) => {
    const staged = stageInstall('release', join(work, name), dist)
    seedFirstRun(staged.home, [staged.home, join(staged.home, 'project')])
    mkdirSync(join(staged.home, 'project'), { recursive: true })
    return { ...staged, version: dirname(staged.bundle) }
  }
  const envOf = (staged: { home: string; env: NodeJS.ProcessEnv }, api: string): NodeJS.ProcessEnv => {
    const env: NodeJS.ProcessEnv = { ...process.env }
    for (const key of Object.keys(env)) if (/^MERCURY(?:_|$)|_API_KEY$|TOKEN|^ANTHROPIC_|^CI$|^NODE_OPTIONS$/.test(key)) delete env[key]
    return {
      ...env,
      USERPROFILE: staged.env.USERPROFILE,
      LOCALAPPDATA: staged.env.LOCALAPPDATA,
      MERCURY_CONFIG_DIR: staged.home,
      MERCURY_CREDENTIAL_STORE: 'file',
      MERCURY_LOCAL_PROBE_TARGETS: 'none',
      MERCURY_DAEMON_DIR: join(staged.home, 'daemon'),
      MERCURY_UPDATE_API_BASE_URL: 'http://127.0.0.1:9',
      MERCURY_NO_BANNER: '1',
      ANTHROPIC_API_KEY: 'fixture-key',
      ANTHROPIC_BASE_URL: api,
    }
  }
  const killRoad = async (road: string, staged: ReturnType<typeof stage>, command: string, turns: ScriptedTurn[], before: string[] = []): Promise<{ out: string; sent: string }> => {
    const api = await startFixtureApi(turns)
    const child = spawn(command, [...before, 'run', 'PING', '--sovereign', '--format', 'rows'], { cwd: join(staged.home, 'project'), env: envOf(staged, api.url), stdio: ['ignore', 'pipe', 'pipe'] })
    let out = ''
    child.stdout.on('data', d => { out += String(d) })
    child.stderr.on('data', d => { out += String(d) })
    const exited = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>(settle => child.on('exit', (code, signal) => settle({ code, signal })))
    try {
      const reached = await Promise.race([api.messageRequestStarted(turns.length).then(() => true), exited.then(() => false), Bun.sleep(90_000).then(() => false)])
      if (!reached) {
        check(`KILL (${road}): the run reaches the stand-in model`, false, out.trim().slice(-600))
        return { out, sent: '' }
      }
      const standing = windowsProcessesNaming(staged.userHome)
      child.kill('SIGKILL')
      const ended = await Promise.race([exited, Bun.sleep(10_000).then(() => null)])
      const left = await windowsProcessesNamingUntil(staged.userHome, rows => rows.length === 0, 5_000)
      check(`KILL (${road}): the command the caller started is ended by force`, ended !== null, 'it did not end within 10 s of TerminateProcess')
      check(`KILL (${road}): the run ends with it, and nothing the command started is left (${standing.length} standing at the end: ${shellTreeWords(standing)})`, left.length === 0, `still standing 5 s later: ${shellTreeWords(left)} — ${ends}`)
      for (const row of left) try { process.kill(row.pid, 'SIGKILL') } catch { }
      return { out, sent: api.messageRequests().map(request => request.raw).join('\n') }
    } finally {
      if (!childEnded(child)) child.kill('SIGKILL')
      await api.close()
    }
  }
  const shellRoad = async (road: string, staged: ReturnType<typeof stage>, shell: string, args: string[], line: (i: number) => string): Promise<void> => {
    const commands = 50
    const child = spawn(shell, args, { cwd: join(staged.home, 'project'), env: envOf(staged, 'http://127.0.0.1:9'), windowsHide: true })
    let out = ''
    child.stdout.on('data', d => { out += String(d) })
    child.stderr.on('data', d => { out += String(d) })
    const jobs = (): number | string => {
      const read = jobHandlesOf(child.pid!)
      return 'unread' in read ? read.unread : read.jobs
    }
    const finished = async (i: number): Promise<'done' | 'failed' | 'silent'> => {
      for (const deadline = Date.now() + 60_000; Date.now() < deadline; await Bun.sleep(20)) {
        if (out.includes(`###DONE ${i}.`)) return 'done'
        if (out.includes(`###FAILED ${i}.`)) return 'failed'
      }
      return 'silent'
    }
    try {
      const before = jobs()
      let ended: 'done' | 'failed' | 'silent' = 'done'
      let ran = 0
      for (let i = 1; i <= commands && ended === 'done'; i++) {
        child.stdin.write(`${line(i)}\r\n`)
        ended = await finished(i)
        ran = i
      }
      const after = jobs()
      const stopped = ended === 'failed' ? `command ${ran} of ${commands} did not succeed: ${out.trim().slice(-300)}` : `a command did not finish within 60 s: ${out.trim().slice(-300)}`
      check(`a command that ends by itself leaves no job in the shell that started it (${road}, ${commands} times daemon status, each succeeding): ${before} before, ${after} after`, ended === 'done' && typeof before === 'number' && after === before, ended === 'done' ? `${after} jobs in the shell after, ${before} before — ${givesBack}` : stopped)
    } finally {
      child.stdin.end('exit\r\n')
      for (const deadline = Date.now() + 10_000; !childEnded(child) && Date.now() < deadline; await Bun.sleep(100)) { }
      if (!childEnded(child)) child.kill()
    }
  }
  const windowRoad = async (): Promise<void> => {
    const road = 'a window whose cmd.exe started the stable mercury.exe'
    const { captureEngineEntry, resolveCaptureDriver } = await import('../lib/captureDriver.ts')
    const driver = resolveCaptureDriver()
    if (driver.kind !== 'windows-conpty') {
      noteProofSkip('launcher-signal', `KILL (${road}) and the daemon’s environment: ${driver.kind === 'unavailable' ? `${driver.reason} (${driver.remedy})` : `the host gave the ${driver.kind} capture driver`}`)
      return
    }
    const { personEnv } = await import('../lib/windowDrive.ts')
    const staged = stage('window')
    const daemonDir = join(staged.home, 'daemon')
    const grid = join(staged.home, 'grid.json')
    const config = join(staged.home, 'capture.json')
    writeFileSync(config, JSON.stringify({ argv: [process.env.ComSpec ?? 'C:\\Windows\\System32\\cmd.exe', '/d', '/k', staged.command], cwd: join(staged.home, 'project'), cols: 120, rows: 40, total: 450, sends: [], out: grid }))
    const api = await startFixtureApi([])
    const engine = spawn(driver.python, [captureEngineEntry(driver, join(import.meta.dir, '..', '..')), config], { cwd: join(staged.home, 'project'), env: personEnv(staged.home, { USERPROFILE: staged.env.USERPROFILE!, LOCALAPPDATA: staged.env.LOCALAPPDATA!, MERCURY_UPDATE_API_BASE_URL: 'http://127.0.0.1:9', ANTHROPIC_BASE_URL: api.url }), stdio: 'ignore', windowsHide: true })
    const captured = new Promise<void>(settle => engine.on('close', () => settle()))
    const alive = (pid: number): boolean => { try { return process.kill(pid, 0) } catch { return false } }
    const until = async (settled: () => boolean, ms: number): Promise<boolean> => {
      for (const deadline = Date.now() + ms; !settled(); await Bun.sleep(100)) if (Date.now() >= deadline) return false
      return true
    }
    const screen = async (): Promise<string> => {
      engine.kill()
      await captured
      const rows = existsSync(grid) ? ((JSON.parse(readFileSync(grid, 'utf8')) as { grid?: Array<Array<{ c?: string }>> }).grid ?? []) : []
      return rows.map(row => row.map(cell => cell.c ?? ' ').join('')).join(' ').replace(/\s+/g, ' ').trim().slice(-500)
    }
    try {
      let record: { pid?: number; ownerPid?: number | null } = {}
      await until(() => {
        try { record = JSON.parse(readFileSync(join(daemonDir, 'daemon.json'), 'utf8')) as typeof record } catch { }
        return Number.isInteger(record.pid) && Number.isInteger(record.ownerPid)
      }, 60_000)
      const chain = shellTreeChain(windowsProcessesNaming(staged.userHome), ['mercury.exe', 'mercury.exe', 'node.exe'])
      if (!Number.isInteger(record.pid) || chain.length === 0 || chain[2]!.pid !== record.ownerPid) {
        check(`KILL (${road}): the window starts its daemon`, false, `daemon record ${JSON.stringify(record)}, launcher chain ${shellTreeWords(chain)}; the screen: ${await screen()}`)
        return
      }
      const daemon = record.pid!
      const window = chain[2]!.pid
      const read = environmentOf(daemon)
      check('the daemon a window started is not handed MERCURY_WAITED_BY', handed(read) === null, `${handed(read)} — ${unhanded}`)
      process.kill(chain[0]!.pid, 'SIGKILL')
      const windowEnded = await until(() => !alive(window), 10_000)
      check(`KILL (${road}): the window ends with it`, windowEnded, `the window (node ${window}) still stands 10 s after its stable command (${chain[0]!.pid}) was ended by force — ${ends}`)
      const log = (): string => { try { return readFileSync(join(daemonDir, 'daemon.log'), 'utf8') } catch { return '' } }
      const outlived = windowEnded && (await until(() => log().includes(`(pid ${window}) is gone`), 20_000))
      check('the daemon is not ended with the window: it outlives it and says so in its own log', outlived, windowEnded ? `no line in ${join(daemonDir, 'daemon.log')} names the window’s end; the daemon ${alive(daemon) ? 'stands' : 'is gone'} — the daemon must be born outside every job that ends a run with its launcher (silent breakaway in job_end_with, native/crates/napi/src/job.rs)` : 'the window did not end, so this cannot be read')
    } finally {
      if (!childEnded(engine)) engine.kill()
      await captured
      await api.close()
    }
  }
  try {
    const open: ScriptedTurn[] = [{ kind: 'hang', deltas: ['The turn is open.'] }]
    const version = stage('version')
    await killRoad('the version’s mercury.exe', version, join(version.version, 'mercury.exe'), open)

    const stable = stage('stable')
    const { out, sent } = await killRoad('the stable mercury.exe over the version’s mercury.exe', stable, stable.command, [
      { kind: 'tool_use', id: 'waited-by', name: 'Bash', input: { command: 'echo "WAITED_BY=[${MERCURY_WAITED_BY-absent}]"', description: 'read one variable' } },
      ...open,
    ])
    const said = [...sent.matchAll(/WAITED_BY=\[([^\]]*)\]/g)].map(match => match[1]!).filter(value => !value.includes('${'))
    check('a tool shell of the run is not handed MERCURY_WAITED_BY', said.length > 0 && said.every(value => value === 'absent'), said.length > 0 ? `the shell said WAITED_BY=[${said.join('], [')}] — ${unhanded}` : `no tool result came back to the stand-in model: ${out.trim().slice(-400)}`)

    const script = stage('script')
    rmSync(join(script.version, 'mercury.exe'))
    writeFileSync(join(script.version, 'mercury.cmd'), cmdLauncher(parseEnginesNode(engines?.node)))
    await killRoad('the stable mercury.exe over a version with no launcher, through its mercury.cmd', script, script.command, open)

    const cmd = stage('cmd')
    writeFileSync(join(cmd.version, 'mercury.cmd'), cmdLauncher(parseEnginesNode(engines?.node)))
    await killRoad('a version’s mercury.cmd over its mercury.exe, in the cmd.exe that runs it', cmd, process.env.ComSpec ?? 'C:\\Windows\\System32\\cmd.exe', open, ['/d', '/c', join(cmd.version, 'mercury.cmd')])

    const powershell = stage('powershell')
    writeFileSync(join(powershell.version, 'mercury-launch.ps1'), ps1Launcher(parseEnginesNode(engines?.node)))
    await killRoad('a version’s mercury-launch.ps1, in the PowerShell that runs it', powershell, join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'), open, ['-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', join(powershell.version, 'mercury-launch.ps1')])

    const shells = stage('shells')
    writeFileSync(join(shells.version, 'mercury-launch.ps1'), ps1Launcher(parseEnginesNode(engines?.node)))
    writeFileSync(join(shells.version, 'mercury.cmd'), cmdLauncher(parseEnginesNode(engines?.node)))
    await shellRoad('a version’s mercury-launch.ps1, in one PowerShell', shells, join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'), ['-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', '-'], i => `& '${join(shells.version, 'mercury-launch.ps1')}' daemon status *> $null; if ($LASTEXITCODE -eq 0) { Write-Output "###DONE ${i}." } else { Write-Output "###FAILED ${i}. exit $LASTEXITCODE" }`)
    await shellRoad('a version’s mercury.cmd, in one cmd.exe', shells, process.env.ComSpec ?? 'C:\\Windows\\System32\\cmd.exe', ['/d', '/q'], i => `call "${join(shells.version, 'mercury.cmd')}" daemon status >nul 2>&1 && echo ###DONE ${i}. || echo ###FAILED ${i}.`)

    await windowRoad()
  } finally {
    for (const row of windowsProcessesNaming(work)) try { process.kill(row.pid, 'SIGKILL') } catch { }
    removeScratch(work)
  }
  process.exit(failures === 0 ? 0 : 1)
}
