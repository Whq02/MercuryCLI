const fs = require('node:fs')
const path = require('node:path')
const { fileURLToPath } = require('node:url')
const { syncBuiltinESMExports } = require('node:module')
if (fs.existsSync(path.join(__dirname, 'proofGuard.cjs'))) require('./proofGuard.cjs')

const RUN_ROOT_PREFIX = 'mercury-proof-run.'
const SINGLE_RUN_OWNER = 'MERCURY_SUITE_OF_ONE'
const PROCESS_LEDGER = 'process-ledger'
const SIGNAL_EXITS = [['SIGTERM', 143], ['SIGINT', 130], ['SIGHUP', 129]]
const folders = new Set()
const kept = new Set()
let installed = false
let ownRoot = ''
let madeRoot = false
let stopped = false
function keepAsked() {
  if (process.argv.some(word => word === '--keep' || word.startsWith('--keep-') || word.startsWith('--keep='))) return true
  return Object.entries(process.env).some(([name, value]) => /(?:^|_)KEEP(?:_FIXTURE|_SCRATCH)?$/.test(name) && value !== undefined && value !== '' && value !== '0' && value !== 'false')
}
function registerProofScratch(folder) {
  folders.add(folder)
  return folder
}
function keepProofScratch(folder) {
  kept.add(String(folder))
  for (const candidate of folders) {
    if (Buffer.from(candidate).equals(Buffer.from(folder))) folders.delete(candidate)
  }
}
function runRootBase(inherited, ownHome) {
  if (process.platform === 'win32') return ''
  const home = ownHome ? 'mercury-proof-home-XXXXXX' : 'config-home'
  let bound = NaN
  try {
    bound = Number(/^suite_socket_bound=(\d+)$/m.exec(fs.readFileSync(path.join(__dirname, 'suite-env.sh'), 'utf8'))?.[1])
  } catch {}
  if (!Number.isInteger(bound)) return ''
  for (const candidate of [inherited, '/tmp']) {
    try {
      const canon = fs.realpathSync(candidate)
      if (Buffer.byteLength(`${canon}/${RUN_ROOT_PREFIX}XXXXXX/${home}/daemon/control.sock`) <= bound) return canon
    } catch {}
  }
  return ''
}
function sweepOwnRoot() {
  const held = [...kept].filter(folder => folder === ownRoot || folder.startsWith(ownRoot + path.sep))
  if (held.length === 0) return removeScratchFolder(ownRoot)
  for (const name of fs.readdirSync(ownRoot)) {
    const entry = path.join(ownRoot, name)
    if (!held.some(folder => folder === entry || folder.startsWith(entry + path.sep))) removeScratchFolder(entry)
  }
}
function holdsNothingToRead() {
  try {
    return fs.readdirSync(ownRoot).every(name => (name === PROCESS_LEDGER || name.startsWith('mercury-proof-home-')) && !kept.has(path.join(ownRoot, name)))
  } catch {
    return false
  }
}
function insideRunRoot(value, root) {
  const spellings = [root, `/private${root}`, root.startsWith('/private/') ? root.slice('/private'.length) : root]
  return spellings.some(spelling => value.startsWith(spelling + path.sep))
}
function scratchPrefix(prefix) {
  const root = process.env.MERCURY_SUITE_TMPDIR
  if (!root) return prefix
  try {
    const value = prefix instanceof URL ? fileURLToPath(prefix) : String(prefix)
    if (insideRunRoot(value, root)) return prefix
    if (/^\/(?:private\/)?tmp\/mw\//.test(value)) {
      const base = Buffer.from(root + path.sep)
      return Buffer.isBuffer(prefix)
        ? Buffer.concat([base, prefix.subarray(prefix.lastIndexOf(47) + 1)])
        : root + path.sep + value.slice(value.lastIndexOf('/') + 1)
    }
  } catch {
    return prefix
  }
  return prefix
}
let nativeProcessStart
function windowsStartedAt(pid) {
  if (!nativeProcessStart) {
    const platform = `win32-${process.arch}`
    const file = path.resolve(__dirname, '..', '..', 'vendor', 'native', platform, `mercury_native.${platform}.node`)
    const pack = { exports: {} }
    process.dlopen(pack, path.toNamespacedPath(file))
    nativeProcessStart = pack.exports.tty.processStart
  }
  const { gone, start, reason } = nativeProcessStart(pid, false)
  if (reason !== undefined) throw new Error(reason)
  if (gone === true && start === undefined) return '?'
  if (gone !== false || typeof start !== 'string' || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{7}Z$/.test(start) || !Number.isFinite(Date.parse(start))) throw new Error('no valid creation time returned')
  return `${start.slice(0, -2)}0Z`
}
function unreadableStart(pid, detail) {
  const program = process.platform === 'win32' ? 'tty.processStart' : 'ps'
  process.stderr.write(`proof scratch: could not verify the start of pid ${pid} with ${program} (${detail}); not signalling by pid\n`)
}
function processStartedAt(pid, daemon = false) {
  if (process.platform === 'win32') {
    try {
      return windowsStartedAt(pid)
    } catch (error) {
      if (daemon) unreadableStart(pid, error.message)
      return '?'
    }
  }
  const { execFileSync } = require('node:child_process')
  const options = { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 4000, windowsHide: true }
  for (const ps of ['ps', '/bin/ps', '/usr/bin/ps']) {
    try {
      const started = execFileSync(ps, ['-o', 'lstart=', '-p', String(pid)], { ...options, env: { ...process.env, LC_ALL: 'C' } }).trim()
      if (started) return started
    } catch {}
  }
  if (daemon && pidAlive(pid)) unreadableStart(pid, 'no start time returned')
  return '?'
}
function processFolder() {
  try {
    return process.cwd() || '?'
  } catch {
    return '?'
  }
}
function processRun() {
  const ledger = process.env.MERCURY_PROCESS_LEDGER_DIR
  const runner = process.env.MERCURY_SUITE_RUNNER_PID
  if (ledger && runner) return { ledger, runner }
  const root = ownRoot || process.env.MERCURY_TMPDIR
  const single = process.env[SINGLE_RUN_OWNER]
  if (!single || !/^\d+$/.test(single) || !root || !path.basename(root).startsWith(RUN_ROOT_PREFIX)) return null
  return { ledger: path.join(root, PROCESS_LEDGER), runner: single }
}
function canonical(folder) {
  try { return fs.realpathSync(folder) } catch { return path.resolve(folder) }
}
function daemonFolder(env) {
  if (env.MERCURY_DAEMON_DIR?.trim()) return canonical(env.MERCURY_DAEMON_DIR)
  return env.MERCURY_CONFIG_DIR ? path.join(canonical(env.MERCURY_CONFIG_DIR), 'daemon') : null
}
function launchRole() {
  if (process.argv[2] === 'daemon' && process.argv[3] === 'run') return 'daemon'
  if (process.argv[2] === 'runner' && process.env.MERCURY_CONCOURSE_WORKER === '1') return 'runner'
  return null
}
function writeLedgerEntry(ledger, runner, role) {
  try {
    const dir = role && daemonFolder(process.env)
    const command = dir ? JSON.stringify({ role, dir }) : process.execPath
    const row = [process.pid, runner, processStartedAt(process.pid, Boolean(dir)), processFolder(), command]
    fs.mkdirSync(ledger, { recursive: true })
    fs.writeFileSync(path.join(ledger, `${process.pid}.entry`), row.join('\t') + '\n')
  } catch {}
}
function carryScratch(env) {
  const option = `--require=${JSON.stringify(__filename.replaceAll('\\', '/'))}`
  if (!(env.NODE_OPTIONS || '').includes(option)) env.NODE_OPTIONS = env.NODE_OPTIONS ? `${env.NODE_OPTIONS} ${option}` : option
}
function installProofScratch(options = {}) {
  if (installed) return
  installed = true
  const runRoot = process.env.MERCURY_SUITE_TMPDIR
  const ledger = process.env.MERCURY_PROCESS_LEDGER_DIR
  if (ledger) writeLedgerEntry(ledger, process.env.MERCURY_SUITE_RUNNER_PID || process.ppid, launchRole())
  const sync = fs.mkdtempSync
  const callback = fs.mkdtemp
  const promise = fs.promises.mkdtemp
  const inherited = require('node:os').tmpdir()
  const inRunRoot = path.basename(inherited).startsWith(RUN_ROOT_PREFIX)
  const adopted = !runRoot && inRunRoot && process.env[SINGLE_RUN_OWNER] === String(process.pid)
  const guest = !adopted && (Boolean(runRoot) || inRunRoot)
  const outside = adopted ? path.dirname(inherited) : inherited
  if (adopted) {
    ownRoot = inherited
  } else if (!guest) {
    const base = runRootBase(inherited, options.ownHome === true)
    if (base) {
      try {
        ownRoot = sync(path.join(base, RUN_ROOT_PREFIX))
        madeRoot = true
        process.env.TMPDIR = ownRoot
        process.env.MERCURY_TMPDIR = ownRoot
      } catch {
        ownRoot = ''
      }
    } else if (process.platform === 'win32' && !process.env.MERCURY_TMPDIR) {
      try {
        ownRoot = sync(path.join(inherited, RUN_ROOT_PREFIX))
        madeRoot = true
        process.env.MERCURY_TMPDIR = ownRoot
        process.env.TEMP = ownRoot
        process.env.TMP = ownRoot
      } catch {
        ownRoot = ''
      }
    }
  }
  if (madeRoot) carryScratch(process.env)
  fs.mkdtempSync = function(prefix, options) {
    return registerProofScratch(sync.call(this, scratchPrefix(prefix), options))
  }
  fs.mkdtemp = function(prefix, options, done) {
    if (typeof options !== 'function' && typeof done !== 'function') return callback.apply(this, arguments)
    if (typeof options === 'function') { done = options; options = undefined }
    return callback.call(this, scratchPrefix(prefix), options, (error, folder) => {
      if (!error) registerProofScratch(folder)
      done(error, folder)
    })
  }
  fs.promises.mkdtemp = async function(prefix, options) {
    return registerProofScratch(await promise.call(this, scratchPrefix(prefix), options))
  }
  syncBuiltinESMExports()
  if (!process.env.MERCURY_SUITE_BROWSER_CLEANER) {
    try {
      require('./proofBrowser.cjs').installProofBrowser(profile => {
        const root = process.env.MERCURY_SUITE_TMPDIR || ownRoot
        return folders.has(profile) || Boolean(root && path.resolve(profile).startsWith(path.resolve(root) + path.sep))
      })
    } catch {}
  }
  if (ownRoot) {
    for (const [signal, code] of SIGNAL_EXITS) {
      process.on(signal, () => {
        if (process.listenerCount(signal) !== 1) return
        stopped = true
        process.exit(code)
      })
    }
  }
  process.on('exit', code => {
    if (guest) return
    if (ownRoot) for (const name of ['TMPDIR', 'TEMP', 'TMP']) if (process.env[name] === ownRoot) process.env[name] = outside
    if ((code !== 0 && !stopped) || keepAsked()) {
      if (ownRoot && !kept.has(ownRoot) && holdsNothingToRead()) {
        try { reapDaemonFoldersSync([ownRoot]) } catch {}
        try { removeScratchFolder(ownRoot) } catch {}
      }
      return
    }
    try { reapDaemonFoldersSync([...folders, ...(ownRoot ? [ownRoot] : [])]) } catch {}
    for (const folder of [...folders].reverse()) {
      try { removeScratchFolder(folder) } catch (error) {
        process.stderr.write(`proof scratch cleanup failed: ${folder}: ${error.message}\n`)
        process.exitCode = process.exitCode || 1
      }
    }
    if (!ownRoot) return
    try { sweepOwnRoot() } catch (error) {
      process.stderr.write(`proof scratch left behind: ${ownRoot}: ${error.message}\n`)
    }
  })
}
const SKIP_SCAN_DIRS = new Set(['node_modules', '.git', 'vendor'])
function sleepSync(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms)
}
function pidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 1) return false
  try {
    process.kill(pid, 0)
  } catch {
    return false
  }
  if (process.platform === 'win32') return true
  const { execFileSync } = require('node:child_process')
  for (const ps of ['ps', '/bin/ps', '/usr/bin/ps']) {
    try {
      const state = execFileSync(ps, ['-o', 'state=', '-p', String(pid)], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 2000, windowsHide: true }).trim()
      if (state) return !state.startsWith('Z')
    } catch {}
  }
  return true
}
const launched = new Map()
function scratchDaemonEnv(source) {
  const env = { ...source }
  const run = processRun()
  if (run) {
    env.MERCURY_PROCESS_LEDGER_DIR = run.ledger
    env.MERCURY_SUITE_RUNNER_PID = run.runner
    carryScratch(env)
  }
  return env
}
function spawnScratchDaemon(node, args, options) {
  const env = scratchDaemonEnv(options.env)
  const dir = daemonFolder(env)
  if (!dir) throw new Error('a scratch daemon needs its own config home')
  const child = require('node:child_process').spawn(node, args, { ...options, env })
  if (child.pid !== undefined) {
    launched.set(child, dir)
    const release = () => launched.delete(child)
    child.once('exit', release)
    child.once('close', release)
  }
  return child
}
function scratchRecord(dir, name) {
  try {
    const file = path.join(dir, name)
    if (!fs.lstatSync(file).isFile()) return null
    const value = JSON.parse(fs.readFileSync(file, 'utf8'))
    return value && typeof value === 'object' && !Array.isArray(value) ? value : null
  } catch {
    return null
  }
}
function withinRoots(dir, roots) {
  return roots.some(root => dir === root || dir.startsWith(root + path.sep))
}
function startedByRun(run, dir, role, pid, start) {
  if (!Number.isSafeInteger(pid) || pid <= 1) return false
  try {
    const file = path.join(run.ledger, `${pid}.entry`)
    if (!fs.lstatSync(file).isFile()) return false
    const [named, runner, started, , command] = fs.readFileSync(file, 'utf8').trimEnd().split('\t')
    if (named !== String(pid) || runner !== run.runner || command !== JSON.stringify({ role, dir })) return false
    if (!started || started === '?') unreadableStart(pid, 'the launch recorded no start time')
    else if (!start || start === '?') unreadableStart(pid, `the ${role} record has no start time`)
    else return started === start
    return false
  } catch { return false }
}
function daemonProcesses(dir, run, candidates) {
  const include = (role, pid, start) => {
    if (startedByRun(run, dir, role, pid, start)) candidates.set(pid, { pid, start, run, dir, role })
  }
  const daemon = scratchRecord(dir, 'daemon.json')
  if (daemon?.origin === 'transient') include('daemon', daemon.pid, daemon.startInstant || daemon.startToken)
  const records = scratchRecord(dir, 'concourse-workers.json')
  for (const row of Object.values(records?.workers ?? {})) {
    if (row && row.endedAt === undefined && row.runnerId && row.sessionId) include('runner', row.pid, row.procStart)
  }
}
function findDaemonFolders(start, maxDepth = 3) {
  const found = []
  const MARKERS = new Set(['daemon.json', 'concourse-workers.json'])
  const walk = (cur, depth) => {
    let entries
    try {
      entries = fs.readdirSync(cur, { withFileTypes: true })
    } catch {
      return
    }
    if (entries.some(e => e.isFile() && MARKERS.has(e.name))) found.push(cur)
    if (depth >= maxDepth) return
    for (const entry of entries) {
      if (!entry.isDirectory() || entry.isSymbolicLink() || SKIP_SCAN_DIRS.has(entry.name)) continue
      walk(path.join(cur, entry.name), depth + 1)
    }
  }
  walk(start, 0)
  return found
}
function signalOwned(entry, signal) {
  const { pid, child, run, dir, role, start } = entry
  if (!Number.isSafeInteger(pid) || pid <= 1 || pid === process.pid || pid === process.ppid || String(pid) === run?.runner) return false
  if (child) {
    if (!launched.has(child) || child.exitCode !== null || child.signalCode !== null) return false
    try { return child.kill(signal) } catch { return false }
  }
  if (!startedByRun(run, dir, role, pid, start) || processStartedAt(pid, true) !== start) return false
  try { return process.kill(pid, signal) } catch { return false }
}
function reapDaemonFoldersSync(targetFolders, graceMs = 1500) {
  const roots = [...new Set(targetFolders.filter(Boolean).map(folder => canonical(String(folder))))]
  const candidates = new Map()
  const run = processRun()
  if (run) {
    for (const root of roots) {
      for (const dir of findDaemonFolders(root)) daemonProcesses(dir, run, candidates)
    }
  }
  for (const [child, dir] of launched) {
    if (withinRoots(dir, roots)) candidates.set(child.pid, { pid: child.pid, child })
    else candidates.delete(child.pid)
  }
  const sent = [...candidates.values()].filter(entry => signalOwned(entry, 'SIGTERM'))
  const live = entry => pidAlive(entry.pid)
  const deadline = Date.now() + Math.max(0, graceMs)
  while (Date.now() < deadline && sent.some(live)) sleepSync(25)
  const remaining = sent.filter(live).filter(entry => signalOwned(entry, 'SIGKILL'))
  const killDeadline = Date.now() + 250
  while (Date.now() < killDeadline && remaining.some(live)) sleepSync(25)
}
const RETRY_CODES = new Set(['EBUSY', 'EPERM', 'ENOTEMPTY', 'EMFILE', 'ENFILE'])
function removeScratchFolder(folder, maxRetries = 10, retryDelayMs = 100) {
  let cwd = ''
  try { cwd = process.cwd() } catch {}
  const inside = cwd === '' ? '..' : path.relative(path.resolve(folder), cwd)
  if (inside === '' || (!inside.startsWith('..') && !path.isAbsolute(inside))) {
    try { process.chdir(require('node:os').tmpdir()) } catch {}
  }
  for (let attempt = 0; ; attempt++) {
    try {
      fs.rmSync(folder, { recursive: true, force: true })
      return
    } catch (error) {
      const code = error && error.code ? error.code : ''
      if (code === 'ENOENT' && !fs.existsSync(folder)) return
      if (attempt >= maxRetries || !RETRY_CODES.has(code)) throw error
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, retryDelayMs * (attempt + 1))
    }
  }
}
function singleRunRootMadeHere() {
  return madeRoot ? ownRoot : ''
}
module.exports = { installProofScratch, processStartedAt, registerProofScratch, keepProofScratch, removeScratchFolder, scratchDaemonEnv, spawnScratchDaemon, reapDaemonFoldersSync, singleRunRootMadeHere, SINGLE_RUN_OWNER }
if (process.env.MERCURY_SUITE_TMPDIR) {
  try {
    installProofScratch()
  } catch {}
} else {
  const role = launchRole()
  const run = role && processRun()
  if (run) writeLedgerEntry(run.ledger, run.runner, role)
}
