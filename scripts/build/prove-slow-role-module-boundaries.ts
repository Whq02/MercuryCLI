#!/usr/bin/env bun
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { BUNDLE_FILES } from './bundleEntries.ts'
import { startFixtureApi } from '../lib/fixtureApi.ts'
import { nodeBinPath } from '../lib/nodeBin.ts'
import { removeScratch } from '../lib/removeScratch.ts'
import {
  buildRoleTraceDist,
  findRoleBoundaryViolations,
  FORBIDDEN_SUBTREES,
  type RoleName,
} from '../lib/roleBoundaries.ts'

const ROOT = resolve(import.meta.dir, '..', '..')
const DIST = resolve(ROOT, process.env.MERCURY_BUILD_OUTDIR ?? 'dist')
const NODE = nodeBinPath()
const stripAnsi = (text: string): string => text.replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b\[[0-9;?]*[ -\/]*[@-~]/g, '')
const wait = (ms: number): Promise<void> => new Promise(resolveWait => setTimeout(resolveWait, ms))

let failures = 0
function check(label: string, cond: boolean, detail = ''): void {
  if (!cond) failures++
  console.log(`  [${cond ? 'PASS' : 'FAIL'}] ${label}${!cond && detail ? ` — ${detail}` : ''}`)
}

function makeRoleHome(root: string, name: string): string {
  const home = join(root, `h-${name}`)
  const proj = join(home, 'p')
  mkdirSync(proj, { recursive: true })
  writeFileSync(
    join(home, '.mercury.json'),
    JSON.stringify({
      theme: 'dark',
      hasCompletedOnboarding: true,
      numStartups: 10,
      projects: { [proj]: { hasTrustDialogAccepted: true, hasCompletedProjectOnboarding: true } },
      customApiKeyResponses: { approved: ['fixture-key-000'], rejected: [] },
      switchboardCapacity: { askedAt: 0, allowed: true, recommendedSeats: 5 },
    }),
  )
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
    ANTHROPIC_API_KEY: 'fixture-key-000',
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

async function runDaemonRole(bundle: string, home: string, extraEnv: Record<string, string>, triggerFile?: string): Promise<number> {
  let output = ''
  const child = Bun.spawn([NODE, bundle, 'daemon', 'run', join(home, 'p')], {
    cwd: join(home, 'p'),
    env: baseRoleEnv(home, extraEnv),
    stdout: 'pipe',
    stderr: 'pipe',
  })
  void drainText(child.stdout, chunk => { output += chunk })
  void drainText(child.stderr, chunk => { output += chunk })
  const start = performance.now()
  let ready = false
  while (performance.now() - start < 15_000) {
    if (output.includes('control socket up')) {
      ready = true
      break
    }
    await wait(25)
  }
  await wait(350)
  if (ready && triggerFile) {
    writeFileSync(triggerFile, '1')
    await wait(250)
  }
  try {
    child.kill('SIGTERM')
  } catch {
  }
  await Promise.race([child.exited, wait(1500)])
  try {
    child.kill('SIGKILL')
  } catch {
  }
  await Promise.race([child.exited, wait(1000)])
  if (!ready) throw new Error(`daemon did not open control socket within 15s: ${output.slice(0, 300)}`)
  return child.pid
}

async function runScreenMenuRole(bundle: string, home: string, extraEnv: Record<string, string>, triggerFile?: string): Promise<number> {
  let screen = ''
  const child = Bun.spawn([NODE, bundle], {
    cwd: join(home, 'p'),
    env: baseRoleEnv(home, extraEnv),
    terminal: {
      cols: 120,
      rows: 40,
      data(_t: unknown, bytes: Uint8Array) {
        screen += stripAnsi(Buffer.from(bytes).toString('utf8'))
      },
    },
  })
  const start = performance.now()
  let ready = false
  while (performance.now() - start < 20_000) {
    if (screen.includes('New Session')) {
      ready = true
      break
    }
    await wait(25)
  }
  await wait(450)
  if (ready && triggerFile) {
    writeFileSync(triggerFile, '1')
    await wait(250)
  }
  try {
    child.kill('SIGKILL')
  } catch {
  }
  await Promise.race([child.exited, wait(1500)])
  const lockPath = join(home, 'd', 'daemon.lock')
  if (existsSync(lockPath)) {
    try {
      const lock = JSON.parse(readFileSync(lockPath, 'utf8')) as { pid?: number }
      if (lock.pid) process.kill(lock.pid, 'SIGKILL')
    } catch {
    }
  }
  if (!ready) throw new Error('screen-menu did not paint New Session within 20s')
  return child.pid
}

async function runHeadlessRole(bundle: string, home: string, extraEnv: Record<string, string>): Promise<number> {
  const api = await startFixtureApi([{ kind: 'text', text: 'ROLE_BOUNDARY_OK' }])
  try {
    let stdout = ''
    let stderr = ''
    const child = Bun.spawn([NODE, bundle, 'run', 'say hi', '--model', 'claude-opus-5-5'], {
      cwd: join(home, 'p'),
      env: baseRoleEnv(home, { ANTHROPIC_BASE_URL: api.url, ...extraEnv }),
      stdout: 'pipe',
      stderr: 'pipe',
    })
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
    if (code !== 0 || !stdout.includes('ROLE_BOUNDARY_OK')) {
      throw new Error(`headless run failed rc=${code}: ${stderr.slice(0, 240)}`)
    }
    return child.pid
  } finally {
    await api.close()
  }
}

const scratch = mkdtempSync(join(tmpdir(), 'rb-'))
process.on('exit', () => removeScratch(scratch))

console.log('── role module boundaries (built dist + runtime initializer trace) ──')

const assetsDir = join(DIST, 'vendor', 'bundled-assets')
const weightAsset = existsSync(assetsDir) ? readdirSync(assetsDir).find(name => /^host-weights-[0-9a-f]{16}\.json\.zst$/.test(name)) : undefined
check('host weights manifest is vendored as a zstd bundled asset', weightAsset !== undefined, assetsDir)

const distMjs = readdirSync(DIST).filter(name => name.endsWith('.mjs'))
const vulcanChunk = distMjs.find(name => readFileSync(join(DIST, name), 'utf8').includes('MercuryVulcanAnalysis'))
const deepProbesChunk = distMjs.find(name => readFileSync(join(DIST, name), 'utf8').includes('probeChangeTransaction'))
const weightsInMjs = distMjs.filter(name => readFileSync(join(DIST, name), 'utf8').includes('Qwen3-235B-A22B-Instruct-2507-UD-Q4_K_XL'))
check('no dist/*.mjs carries the shipped host weights manifest', weightsInMjs.length === 0, weightsInMjs.join(', '))
check('vulcan addon files split into their own chunk', vulcanChunk !== undefined && vulcanChunk !== BUNDLE_FILES.cli, vulcanChunk ?? 'missing')
check('health deep probes split into their own chunk', deepProbesChunk !== undefined && deepProbesChunk !== BUNDLE_FILES.cli, deepProbesChunk ?? 'missing')

const chunkHook = join(scratch, 'chunk-hook.mjs')
writeFileSync(
  chunkHook,
  [
    "import { registerHooks } from 'node:module';",
    "import { appendFileSync } from 'node:fs';",
    "import { fileURLToPath } from 'node:url';",
    'registerHooks({',
    '  load(url, ctx, next) {',
    "    if (url.startsWith('file://') && url.endsWith('.mjs') && process.env.MERCURY_CHUNK_LOG) {",
    '      try { appendFileSync(process.env.MERCURY_CHUNK_LOG, fileURLToPath(url).split(/[\\\\/]/).pop() + "\\n"); } catch {}',
    '    }',
    '    return next(url, ctx);',
    '  },',
    '});',
  ].join('\n'),
)

const prodBundle = join(DIST, BUNDLE_FILES.cli)
const roles: readonly RoleName[] = ['daemon', 'screen-menu', 'headless']
for (const role of roles) {
  const home = makeRoleHome(scratch, `p-${role}`)
  const chunkLog = join(scratch, `chunks-${role}.txt`)
  const extra = { NODE_OPTIONS: `--import=${chunkHook}`, MERCURY_CHUNK_LOG: chunkLog }
  if (role === 'daemon') await runDaemonRole(prodBundle, home, extra)
  else if (role === 'screen-menu') await runScreenMenuRole(prodBundle, home, extra)
  else await runHeadlessRole(prodBundle, home, extra)
  const loaded = new Set(existsSync(chunkLog) ? readFileSync(chunkLog, 'utf8').trim().split('\n').filter(Boolean) : [])
  check(`built dist (${role}) loads chunks (${loaded.size}) without vulcan addon chunk`, loaded.size > 0 && (!vulcanChunk || !loaded.has(vulcanChunk)), vulcanChunk ?? '')
  check(`built dist (${role}) does not load health deep-probes chunk`, !deepProbesChunk || !loaded.has(deepProbesChunk), deepProbesChunk ?? '')
}

const traceDist = join(scratch, 'trace-dist')
const { bundlePath: traceBundle } = await buildRoleTraceDist(ROOT, DIST, traceDist)

for (const role of roles) {
  const home = makeRoleHome(scratch, `t-${role}`)
  const traceOut = join(scratch, `trace-${role}.json`)
  const triggerFile = join(scratch, `trig-${role}`)
  const extra = { MERCURY_ROLE_TRACE_OUT: traceOut, MERCURY_ROLE_TRACE_TRIGGER: triggerFile }
  let pid: number
  if (role === 'daemon') pid = await runDaemonRole(traceBundle, home, extra, triggerFile)
  else if (role === 'screen-menu') pid = await runScreenMenuRole(traceBundle, home, extra, triggerFile)
  else pid = await runHeadlessRole(traceBundle, home, { MERCURY_ROLE_TRACE_OUT: traceOut })
  const traceFile = `${traceOut}.${pid}`
  const exists = existsSync(traceFile)
  check(`${role} runtime initializer trace recorded`, exists, traceFile)
  if (!exists) continue
  const data = JSON.parse(readFileSync(traceFile, 'utf8')) as { modules: string[] }
  const violations = findRoleBoundaryViolations(role, data.modules)
  check(
    `${role} evaluates zero forbidden modules (${data.modules.length} evaluated, ${FORBIDDEN_SUBTREES[role].length} forbidden subtrees)`,
    violations.length === 0,
    `evaluated forbidden module(s): ${violations.slice(0, 12).join(', ')}${violations.length > 12 ? ` (+${violations.length - 12} more)` : ''}`,
  )
}

if (failures > 0) {
  console.log(`❌ role module boundaries FAILED (${failures} check(s))`)
  process.exit(1)
}
console.log('✅ role module boundaries PASS')
process.exit(0)
