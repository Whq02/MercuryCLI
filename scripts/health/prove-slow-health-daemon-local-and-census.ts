#!/usr/bin/env bun
import { spawn } from 'node:child_process'
import { createServer } from 'node:http'
import { mkdirSync, mkdtempSync, openSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { builtDist } from '../lib/builtProduct.ts'
import { nodeBinPath } from '../lib/nodeBin.ts'
import { removeScratch } from '../lib/removeScratch.ts'

const DIST = builtDist()
const NODE = nodeBinPath()

let failures = 0
function check(label: string, cond: boolean, detail = ''): void {
  if (!cond) failures++
  console.log(`  [${cond ? 'PASS' : 'FAIL'}] ${label}${!cond && detail ? ` — ${detail}` : ''}`)
}

interface HealthCheck {
  id: string
  status: string
  evidence: string
  detail?: string
}

interface HealthCert {
  verdict: string
  sections: Array<{ id: string; checks: HealthCheck[] }>
}

const findCheck = (cert: HealthCert, id: string): HealthCheck | undefined =>
  cert.sections.flatMap(s => s.checks).find(c => c.id === id)

const scratch = mkdtempSync(join(tmpdir(), 'health-daemon-local-'))
const home = join(scratch, 'home')
const otherHome = join(scratch, 'other-home')
const work = join(scratch, 'work')
mkdirSync(home, { recursive: true })
mkdirSync(otherHome, { recursive: true })
mkdirSync(work, { recursive: true })
for (const dir of [home, otherHome]) {
  writeFileSync(join(dir, '.mercury.json'), JSON.stringify({ theme: 'dark', hasCompletedOnboarding: true, numStartups: 1 }))
}

const ollama = createServer((req, res) => {
  res.setHeader('content-type', 'application/json')
  if (req.url === '/api/tags') {
    res.end(JSON.stringify({ models: [] }))
    return
  }
  if (req.url === '/api/version') {
    res.end(JSON.stringify({ version: '0.34.4' }))
    return
  }
  if (req.url === '/api/ps') {
    res.end(JSON.stringify({ models: [] }))
    return
  }
  res.statusCode = 404
  res.end('{}')
})

await new Promise<void>(resolve => ollama.listen(0, '127.0.0.1', resolve))
const port = (ollama.address() as { port: number }).port

const baseEnv: NodeJS.ProcessEnv = {
  PATH: process.env.PATH,
  HOME: home,
  TMPDIR: tmpdir(),
  MERCURY_CONFIG_DIR: home,
  MERCURY_CREDENTIAL_STORE: 'file',
  MERCURY_LOCAL_PROBE_TARGETS: `ollama=http://127.0.0.1:${port}`,
  ANTHROPIC_API_KEY: 'proof-anthropic-key',
  OPENAI_API_KEY: 'proof-openai-key',
  ANTHROPIC_BASE_URL: 'http://127.0.0.1:1',
  MERCURY_DAEMON_PERSIST: '1',
  MERCURY_DAEMON_NO_SELF_WARM: '1',
  MERCURY_EVOLUTION_LEDGER: '0',
}

function runAsync(args: string[], extra: Record<string, string | undefined> = {}): Promise<{ rc: number | null; stdout: string; stderr: string }> {
  const env: NodeJS.ProcessEnv = { ...baseEnv }
  for (const [k, v] of Object.entries(extra)) {
    if (v === undefined) delete env[k]
    else env[k] = v
  }
  return new Promise(resolve => {
    const child = spawn(NODE, [DIST, ...args], {
      cwd: work,
      env,
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    let stdout = ''
    let stderr = ''
    child.stdout.on('data', d => { stdout += d.toString() })
    child.stderr.on('data', d => { stderr += d.toString() })
    child.on('exit', code => resolve({ rc: code, stdout, stderr }))
  })
}

async function runHealth(extra: Record<string, string | undefined> = {}): Promise<{ rc: number | null; cert: HealthCert | null; stderr: string }> {
  const r = await runAsync(['health', '--json'], extra)
  let cert: HealthCert | null = null
  try {
    cert = JSON.parse(r.stdout) as HealthCert
  } catch {}
  return { rc: r.rc, cert, stderr: r.stderr }
}

const sleep = (ms: number): Promise<void> => new Promise(r => setTimeout(r, ms))
const logPath = join(scratch, 'daemon.log')
const logFd = openSync(logPath, 'a')
const daemon = spawn(NODE, [DIST, 'daemon', 'run', work], { env: baseEnv, stdio: ['ignore', logFd, logFd] })

try {
  let socketUp = false
  for (let i = 0; i < 200; i++) {
    if (readFileSync(logPath, 'utf8').includes('control socket up')) {
      socketUp = true
      break
    }
    await sleep(100)
  }
  check('scratch daemon control socket came up', socketUp, readFileSync(logPath, 'utf8').slice(-400))

  const warm = await runHealth()
  check('warming health --json parsed', warm.cert !== null, `rc=${warm.rc} ${warm.stderr.slice(-200)}`)
  await sleep(400)

  console.log('\n── §1 warm daemon with discovered local server vs fresh client ──')
  const fresh = await runHealth()
  const signIns = fresh.cert ? findCheck(fresh.cert, 'daemon-sign-ins') : undefined
  check('fresh health --json parsed', fresh.cert !== null, `rc=${fresh.rc} ${fresh.stderr.slice(-200)}`)
  check(
    'daemon-sign-ins reads ok when warm daemon knows a live local server and client is cold',
    signIns?.status === 'ok',
    `status=${signIns?.status} evidence=${signIns?.evidence}`,
  )
  check(
    'overall health verdict is not fault with a live local server',
    fresh.cert?.verdict !== 'fault',
    `verdict=${fresh.cert?.verdict} signIns=${signIns?.status}`,
  )

  console.log('\n── §2 capability-census under session env (MERCURY_CONCOURSE_WORKER=1) ──')
  const workerRun = await runHealth({ MERCURY_CONCOURSE_WORKER: '1' })
  const census = workerRun.cert ? findCheck(workerRun.cert, 'capability-census') : undefined
  check('worker health --json parsed', workerRun.cert !== null, `rc=${workerRun.rc}`)
  check(
    'capability-census reads ok (not warn) when MERCURY_CONCOURSE_WORKER=1 turns Crewmate off',
    census?.status === 'ok',
    `status=${census?.status} evidence=${census?.evidence}`,
  )
  check(
    'capability-census evidence has no NO REASON DECLARED',
    census !== undefined && !census.evidence.includes('NO REASON DECLARED'),
    `evidence=${census?.evidence}`,
  )
  const crewmateLine = census?.detail?.split('\n').find(l => l.includes('Crewmate (off right now)'))
  check(
    'capability-census detail names Crewmate (off right now) with its true launch-authority condition',
    crewmateLine !== undefined && !crewmateLine.includes('no reason declared') && /crewmates|MERCURY_CONCOURSE_WORKER/i.test(crewmateLine),
    `line=${crewmateLine}`,
  )

  console.log('\n── §3 real mismatches still fail daemon-sign-ins ──')
  const extraFamily = await runHealth({ DEEPSEEK_API_KEY: 'fixture-only-in-client' })
  const extraFamilyRow = extraFamily.cert ? findCheck(extraFamily.cert, 'daemon-sign-ins') : undefined
  check(
    'daemon-sign-ins fails when another family is signed in only in the client',
    extraFamilyRow?.status === 'fail' && Boolean(extraFamilyRow.evidence.includes('deepseek')),
    `status=${extraFamilyRow?.status} evidence=${extraFamilyRow?.evidence}`,
  )

  const localKeyMismatch = await runHealth({ MERCURY_LOCAL_API_KEY: 'fixture-local-key-only-in-client' })
  const localKeyRow = localKeyMismatch.cert ? findCheck(localKeyMismatch.cert, 'daemon-sign-ins') : undefined
  check(
    'daemon-sign-ins fails when MERCURY_LOCAL_API_KEY is present on only one side',
    localKeyRow?.status === 'fail' && Boolean(localKeyRow.evidence.includes('local')) && Boolean(localKeyRow.evidence.includes('API key')),
    `status=${localKeyRow?.status} evidence=${localKeyRow?.evidence}`,
  )

  const otherEstate = await runHealth({
    MERCURY_CONFIG_DIR: otherHome,
    MERCURY_DAEMON_DIR: join(home, 'daemon'),
  })
  const otherEstateRow = otherEstate.cert ? findCheck(otherEstate.cert, 'daemon-sign-ins') : undefined
  check(
    'daemon-sign-ins fails when client and daemon read different homes',
    otherEstateRow?.status === 'fail' && Boolean(otherEstateRow.evidence.includes('different home or store')),
    `status=${otherEstateRow?.status} evidence=${otherEstateRow?.evidence}`,
  )

  console.log('\n── §4 local server stops while daemon still caches it ──')
  await new Promise<void>(resolve => ollama.close(() => resolve()))
  const afterStop = await runHealth()
  const afterStopRow = afterStop.cert ? findCheck(afterStop.cert, 'daemon-sign-ins') : undefined
  check(
    'daemon-sign-ins still reads ok after the local server stops while daemon keeps its old probe',
    afterStopRow?.status === 'ok',
    `status=${afterStopRow?.status} evidence=${afterStopRow?.evidence}`,
  )
} finally {
  await runAsync(['daemon', 'stop'])
  try { daemon.kill('SIGKILL') } catch {}
  try { ollama.close() } catch {}
  removeScratch(scratch)
}

if (failures > 0) {
  console.log(`\n❌ ${failures} CHECK(S) FAILED`)
  process.exit(1)
}
console.log('\n✅ daemon-sign-ins with local server and capability-census under worker env pass')
