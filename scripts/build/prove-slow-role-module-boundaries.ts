#!/usr/bin/env bun
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, relative, resolve, sep } from 'node:path'
import { pathToFileURL } from 'node:url'
import { BUNDLE_FILES } from './bundleEntries.ts'
import { noteProofSkip } from '../lib/captureDriver.ts'
import { FIXTURE_API_KEY, seedFirstRun } from '../lib/firstRunSeed.ts'
import { startFixtureApi } from '../lib/fixtureApi.ts'
import { nodeBinPath } from '../lib/nodeBin.ts'
import { removeScratch } from '../lib/removeScratch.ts'

const ROOT = resolve(import.meta.dir, '..', '..')
const DIST = resolve(ROOT, process.env.MERCURY_BUILD_OUTDIR ?? 'dist')
const BUNDLE = join(DIST, BUNDLE_FILES.cli)
const NODE = nodeBinPath()
const stripAnsi = (text: string): string => text.replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b\[[0-9;?]*[ -\/]*[@-~]/g, '')
const wait = (ms: number): Promise<void> => new Promise(resolveWait => setTimeout(resolveWait, ms))

let failures = 0
function check(label: string, cond: boolean, detail = '', fix = ''): void {
  if (!cond) failures++
  console.log(`  [${cond ? 'PASS' : 'FAIL'}] ${label}${!cond && detail ? ` — ${detail}` : ''}${!cond && fix ? ` — ${fix}` : ''}`)
}

function makeRoleHome(root: string, name: string): string {
  const home = join(root, `h-${name}`)
  const proj = join(home, 'p')
  mkdirSync(proj, { recursive: true })
  seedFirstRun(home, [proj])
  return home
}

function baseRoleEnv(home: string, extra: Record<string, string> = {}): Record<string, string> {
  return {
    HOME: home,
    USERPROFILE: home,
    MERCURY_CONFIG_DIR: home,
    MERCURY_DAEMON_DIR: join(home, 'd'),
    NODE_COMPILE_CACHE: join(home, 'cc'),
    PATH: process.env.PATH ?? '',
    TERM: 'xterm-256color',
    COLORTERM: 'truecolor',
    LANG: 'C.UTF-8',
    MERCURY_SPLASH: 'off',
    MERCURY_LOCAL_PROBE_TARGETS: 'none',
    MERCURY_CREDENTIAL_STORE: 'file',
    MERCURY_BOOT_PREFLIGHT: '0',
    ANTHROPIC_API_KEY: FIXTURE_API_KEY,
    ANTHROPIC_BASE_URL: 'http://127.0.0.1:9',
    NO_PROXY: '127.0.0.1,localhost',
    TMPDIR: tmpdir(),
    ...extra,
  }
}

async function drainText(stream: ReadableStream<Uint8Array> | null, onText: (chunk: string) => void): Promise<void> {
  if (!stream) return
  const reader = stream.getReader()
  const dec = new TextDecoder()
  try {
    while (true) {
      const { value, done } = await reader.read()
      if (done) break
      onText(dec.decode(value, { stream: true }))
    }
  } catch {
  }
}

const scratch = mkdtempSync(join(tmpdir(), 'rb-'))
process.on('exit', () => removeScratch(scratch))

console.log('── role module boundaries (what a daemon, a runner and a window load from the built dist) ──')

const assetsDir = join(DIST, 'vendor', 'bundled-assets')
const assetNames = existsSync(assetsDir) ? readdirSync(assetsDir) : []
const weightAsset = assetNames.find(name => /^host-weights-[0-9a-f]{16}\.json\.zst$/.test(name))
const vulcanAsset = assetNames.find(name => /^vulcan-addon-[0-9a-f]{16}\.json\.zst$/.test(name))
check('host weights manifest is vendored as a zstd bundled asset', weightAsset !== undefined, assetsDir)
check('vulcan addon files are vendored as a zstd bundled asset', vulcanAsset !== undefined, assetsDir)

const distMjs = readdirSync(DIST).filter(name => name.endsWith('.mjs'))
const weightsInMjs = distMjs.filter(name => readFileSync(join(DIST, name), 'utf8').includes('Qwen3-235B-A22B-Instruct-2507-UD-Q4_K_XL'))
const vulcanInMjs = distMjs.filter(name => readFileSync(join(DIST, name), 'utf8').includes('MercuryVulcanAnalysis'))
check('no dist/*.mjs carries the shipped host weights manifest', weightsInMjs.length === 0, weightsInMjs.join(', '))
check('no dist/*.mjs carries the bundled vulcan addon files', vulcanInMjs.length === 0, vulcanInMjs.join(', '))

type Loads = Map<number, { verb: string; files: Set<string> }>

const loadLog = join(scratch, 'loads.tsv')
const loadHook = join(scratch, 'load-hook.mjs')
writeFileSync(
  loadHook,
  [
    "import { registerHooks } from 'node:module'",
    "import { appendFileSync } from 'node:fs'",
    "import { fileURLToPath } from 'node:url'",
    'registerHooks({',
    '  load(url, context, next) {',
    "    if (url.startsWith('file://') && url.endsWith('.mjs') && process.env.ROLE_PROOF_LOADS) {",
    "      try { appendFileSync(process.env.ROLE_PROOF_LOADS, `${process.pid}\\t${process.argv[2] ?? ''}\\t${fileURLToPath(url)}\\n`) } catch {}",
    '    }',
    '    return next(url, context)',
    '  },',
    '})',
  ].join('\n'),
)
const TRACED = { NODE_OPTIONS: `--import=${pathToFileURL(loadHook).href}`, ROLE_PROOF_LOADS: loadLog }

function loadsSoFar(): Loads {
  const loads: Loads = new Map()
  if (!existsSync(loadLog)) return loads
  for (const line of readFileSync(loadLog, 'utf8').split('\n')) {
    const [pid, verb, path] = line.split('\t')
    if (pid === undefined || verb === undefined || path === undefined) continue
    const file = relative(DIST, path).split(sep).join('/')
    if (file.startsWith('..') || file.includes('/')) continue
    const row = loads.get(Number(pid)) ?? { verb, files: new Set<string>() }
    row.files.add(file)
    loads.set(Number(pid), row)
  }
  return loads
}

async function until(cond: () => boolean, ms: number): Promise<boolean> {
  const start = performance.now()
  while (performance.now() - start < ms) {
    if (cond()) return true
    await wait(25)
  }
  return cond()
}

async function endDaemonOf(home: string): Promise<void> {
  const stop = Bun.spawn([NODE, BUNDLE, 'daemon', 'stop'], { cwd: join(home, 'p'), env: baseRoleEnv(home), stdout: 'ignore', stderr: 'ignore' })
  await Promise.race([stop.exited, wait(15_000)])
  const lockPath = join(home, 'd', 'daemon.lock')
  if (!existsSync(lockPath)) return
  try {
    const lock = JSON.parse(readFileSync(lockPath, 'utf8')) as { pid?: number }
    if (lock.pid) process.kill(lock.pid, 'SIGKILL')
  } catch {
  }
}

async function startDaemon(home: string): Promise<number> {
  let output = ''
  const child = Bun.spawn([NODE, BUNDLE, 'daemon', 'run', join(home, 'p')], { cwd: join(home, 'p'), env: baseRoleEnv(home, TRACED), stdout: 'pipe', stderr: 'pipe' })
  void drainText(child.stdout, chunk => { output += chunk })
  void drainText(child.stderr, chunk => { output += chunk })
  const ready = await until(() => output.includes('control socket up'), 15_000)
  await wait(2_000)
  try {
    child.kill('SIGTERM')
  } catch {
  }
  await Promise.race([child.exited, wait(5_000)])
  try {
    child.kill('SIGKILL')
  } catch {
  }
  if (!ready) throw new Error(`daemon did not open control socket within 15s: ${output.slice(0, 300)}`)
  return child.pid
}

async function startRunner(home: string): Promise<number> {
  const api = await startFixtureApi([{ kind: 'text', text: 'ROLE_BOUNDARY_OK' }])
  try {
    let stdout = ''
    let stderr = ''
    const child = Bun.spawn([NODE, BUNDLE, 'run', 'say hi', '--model', 'claude-opus-5-5'], { cwd: join(home, 'p'), env: baseRoleEnv(home, { ANTHROPIC_BASE_URL: api.url, ...TRACED }), stdout: 'pipe', stderr: 'pipe' })
    const outDone = drainText(child.stdout, chunk => { stdout += chunk })
    const errDone = drainText(child.stderr, chunk => { stderr += chunk })
    const code = await Promise.race([
      child.exited,
      wait(25_000).then(() => {
        try { child.kill('SIGKILL') } catch {}
        return -1
      }),
    ])
    await Promise.all([outDone, errDone])
    if (code !== 0 || !stdout.includes('ROLE_BOUNDARY_OK')) throw new Error(`mercury run failed rc=${code}: ${stderr.slice(0, 240)}`)
    return child.pid
  } finally {
    await api.close()
  }
}

async function startWindow(home: string): Promise<number> {
  let screen = ''
  const child = Bun.spawn([NODE, BUNDLE], {
    cwd: join(home, 'p'),
    env: baseRoleEnv(home, TRACED),
    terminal: {
      cols: 120,
      rows: 40,
      data(_t: unknown, bytes: Uint8Array) {
        screen += stripAnsi(Buffer.from(bytes).toString('utf8'))
      },
    },
  })
  const ready = await until(() => screen.includes('New Session'), 20_000)
  if (ready) {
    await until(() => [...loadsSoFar().values()].some(row => row.verb === 'runner'), 30_000)
    await wait(2_000)
  }
  try {
    child.kill('SIGKILL')
  } catch {
  }
  await Promise.race([child.exited, wait(1500)])
  await endDaemonOf(home)
  if (!ready) throw new Error('the window did not paint New Session within 20s')
  return child.pid
}

type ChunkRow = { file: string; atStartOf?: string[]; inFileOf?: string[]; holdsReact?: boolean }
const chunkRows = (JSON.parse(readFileSync(join(DIST, 'manifest.json'), 'utf8')) as { chunks?: ChunkRow[] }).chunks ?? []
const cliFiles = new Set([BUNDLE_FILES.cli, ...chunkRows.map(row => row.file)])
const roles = [...new Set(chunkRows.flatMap(row => row.inFileOf ?? []))].sort()
const atStartOf = (role: string): Set<string> => new Set([BUNDLE_FILES.cli, ...chunkRows.filter(row => row.atStartOf?.includes(role)).map(row => row.file)])
const inFileOf = (role: string): Set<string> => new Set([BUNDLE_FILES.cli, ...chunkRows.filter(row => row.inFileOf?.includes(role)).map(row => row.file)])
const holdsReact = new Set(chunkRows.filter(row => row.holdsReact === true).map(row => row.file))
const notStartedHere = process.platform === 'win32' ? ['window'] : []
const starters: Record<string, (home: string) => Promise<number>> =
  process.platform === 'win32'
    ? (noteProofSkip('prove-slow-role-module-boundaries', 'Bun.spawn terminal PTY is POSIX-only; the daemon and the runner are started on win32'), { daemon: startDaemon, runner: startRunner })
    : { daemon: startDaemon, runner: startRunner, window: startWindow }
const verbRole: Record<string, string> = { daemon: 'daemon', runner: 'runner' }

check(
  `dist/manifest.json lists each role's files, at its start by import statements and with the side modules it holds (${roles.map(role => `${role} ${atStartOf(role).size} and ${inFileOf(role).size}`).join(', ')}), and the ${holdsReact.size} file(s) that hold React`,
  roles.length > 0 && holdsReact.size > 0 && roles.every(role => starters[role] !== undefined || notStartedHere.includes(role)),
  `roles in the manifest: ${roles.join(', ') || 'none'}; this proof starts ${Object.keys(starters).join(', ')}`,
  'build.ts writes atStartOf, inFileOf and holdsReact on each chunk row from ROLE_FILES (scripts/build/bundleEntries.ts); rebuild with bun run build.ts, and give a new role its start in this proof',
)

function judge(who: string, role: string, loaded: ReadonlySet<string>): void {
  const files = [...loaded].filter(file => cliFiles.has(file))
  const held = inFileOf(role)
  const beyond = files.filter(file => !held.has(file)).sort()
  const from = (file: string): string => files.filter(other => readFileSync(join(DIST, other), 'utf8').includes(`"./${file}"`)).join(' and ') || 'no loaded file'
  check(
    `${who} loads ${files.length} of the CLI's files, ${files.filter(file => !atStartOf(role).has(file)).length} of them past the ${atStartOf(role).size} its entry loads by import statements, and none outside the ${held.size} of a ${role}'s file`,
    files.length > 0 && beyond.length === 0,
    beyond.slice(0, 6).map(file => `${file} (named in ${from(file)})`).join('; ') + (beyond.length > 6 ? ` (+${beyond.length - 6} more)` : ''),
    `an import() it ran has its target outside the ${role}'s file, so it loaded a side module of another role with everything that side reaches; make the import a statement, or settle whose file the target is in with ROLE_FILES in scripts/build/bundleEntries.ts`,
  )
  if (holdsReact.size > 0 && [...held].some(file => holdsReact.has(file))) return
  const drawn = files.filter(file => holdsReact.has(file)).sort()
  check(`no file ${who} loads holds React`, drawn.length === 0, drawn.join(', '), `only a role whose file holds React draws; scripts/build/roleFiles.ts keeps a target that reaches React out of a ${role}'s file`)
}

for (const role of roles) {
  const start = starters[role]
  if (start === undefined) continue
  const home = makeRoleHome(scratch, role)
  const seenBefore = new Set(loadsSoFar().keys())
  const pid = await start(home)
  const loads = loadsSoFar()
  judge(`a ${role} started from dist`, role, loads.get(pid)?.files ?? new Set())
  const others = [...loads].filter(([other, row]) => other !== pid && !seenBefore.has(other) && verbRole[row.verb] !== undefined)
  for (const [, row] of others) judge(`the ${verbRole[row.verb]} that ${role} brought up`, verbRole[row.verb]!, row.files)
  if (role === 'window') check('the window brought up its daemon and a runner', ['daemon', 'runner'].every(verb => others.some(([, row]) => row.verb === verb)), `brought up: ${others.map(([, row]) => row.verb).join(', ') || 'nothing'}`)
}

if (failures > 0) {
  console.log(`❌ role module boundaries FAILED (${failures} check(s))`)
  process.exit(1)
}
console.log('✅ role module boundaries PASS')
process.exit(0)
