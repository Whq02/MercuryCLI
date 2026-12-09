#!/usr/bin/env bun
import { spawn } from 'node:child_process'
import { createHash, randomBytes } from 'node:crypto'
import { createServer } from 'node:http'
import { createServer as createNetServer } from 'node:net'
import { mkdirSync, mkdtempSync, openSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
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

  console.log('\n── §5 older daemon reply shape (9a1b180c3e / 1.1.5: no processPresence, no unprobed) ──')
  const oldDaemonDir = join(scratch, 'old-daemon')
  mkdirSync(oldDaemonDir, { recursive: true })
  const oldKey = randomBytes(16).toString('hex')
  writeFileSync(join(oldDaemonDir, 'control.key'), oldKey)
  const oldSockHash = createHash('sha1').update(oldDaemonDir).digest('hex').slice(0, 12)
  const oldSockPath = process.platform === 'win32'
    ? `\\\\.\\pipe\\hermes-daemon-${oldSockHash}`
    : join(tmpdir(), `hr-old-${oldSockHash}.sock`)
  const oldStartedAt = Date.now() - 29_000_000
  writeFileSync(
    join(oldDaemonDir, 'daemon.json'),
    JSON.stringify({
      pid: process.pid,
      version: '1.1.5',
      proto: 20,
      startedAt: oldStartedAt,
      controlSock: oldSockPath,
    }),
  )
  const UNCREDENTIALED_FAMILIES = [
    'zai', 'openrouter', 'gemini', 'moonshot', 'deepseek', 'xai', 'meta',
    'openai-compat', 'huggingface', 'mistral', 'nous', 'zen', 'minimax',
    'together', 'cohere', 'groq', 'melious', 'orcarouter', 'cerebras',
    'fireworks', 'qwen', 'devin', 'bedrock',
  ]
  type OldFamily = {
    family: string
    credentialed: boolean
    label?: string
    usable: boolean
    row?: string
    why: string
    unfetched?: boolean
    signedInAt?: number | null
  }
  const makeOldView = (localEntry: OldFamily, storeName = 'plaintext', homeDir = home) => ({
    home: homeDir,
    store: storeName,
    defaultFamily: 'anthropic',
    readAt: Date.now(),
    refreshed: true,
    families: [
      { family: 'anthropic', credentialed: true, label: 'Anthropic API key', usable: true, row: 'Opus 5.5', why: 'the newest row this sign-in can use', signedInAt: null },
      { family: 'openai', credentialed: true, label: 'OpenAI API key', usable: false, unfetched: true, why: 'GPT-6.2 Sol: live catalogue not fetched yet — retry shortly', signedInAt: null },
      localEntry,
      ...UNCREDENTIALED_FAMILIES.map(family => ({ family, credentialed: false, usable: false, why: 'no credential' })),
    ],
  })
  let activeOldView = makeOldView({
    family: 'local',
    credentialed: true,
    label: 'Ollama 0.34.4 (0) · no model pulled yet — /localsetup pulls one',
    usable: false,
    unfetched: true,
    why: 'no selectable row in the catalogue yet',
    signedInAt: null,
  })
  const oldServer = createNetServer(socket => {
    let buf = ''
    socket.on('data', chunk => {
      buf += chunk.toString('utf8')
      let nl = buf.indexOf('\n')
      while (nl >= 0) {
        const line = buf.slice(0, nl).trim()
        buf = buf.slice(nl + 1)
        nl = buf.indexOf('\n')
        if (!line) continue
        let req: { op?: string } = {}
        try { req = JSON.parse(line) as { op?: string } } catch {}
        if (req.op === 'ping') {
          socket.write(JSON.stringify({ ok: true, op: 'ping' }) + '\n')
        } else if (req.op === 'hello') {
          socket.write(JSON.stringify({
            ok: true,
            op: 'hello',
            proto: 20,
            minProto: 7,
            ready: true,
            version: '1.1.5',
            buildTree: '4ae1f28832eb',
            pid: process.pid,
            startedAt: oldStartedAt,
            ownerPid: null,
            foreground: false,
            live: 0,
            liveSessions: 0,
            warm: 0,
            restartArmed: false,
          }) + '\n')
        } else if (req.op === 'signIns') {
          socket.write(JSON.stringify({ ok: true, op: 'signIns', view: activeOldView }) + '\n')
        } else {
          socket.write(JSON.stringify({ ok: false, code: 'EUNSUPPORTED', error: 'unsupported' }) + '\n')
        }
      }
    })
  })
  await new Promise<void>(resolve => oldServer.listen(oldSockPath, resolve))
  try {
    const oldUnfetchedLocal = await runHealth({ MERCURY_DAEMON_DIR: oldDaemonDir, MERCURY_LOCAL_PROBE_TARGETS: 'none' })
    const oldUnfetchedRow = oldUnfetchedLocal.cert ? findCheck(oldUnfetchedLocal.cert, 'daemon-sign-ins') : undefined
    check(
      'older daemon reply (seen local engine, no processPresence/unprobed) reads ok against cold client without throwing',
      oldUnfetchedLocal.cert !== null && oldUnfetchedRow?.status === 'ok' && oldUnfetchedLocal.cert.verdict !== 'fault',
      `verdict=${oldUnfetchedLocal.cert?.verdict} status=${oldUnfetchedRow?.status} evidence=${oldUnfetchedRow?.evidence}`,
    )

    activeOldView = makeOldView({
      family: 'local',
      credentialed: true,
      label: 'Ollama 0.34.4 (1)',
      usable: true,
      row: 'qwen3.5:9b',
      why: 'the first row this sign-in can use',
      signedInAt: null,
    })
    const oldUsableLocal = await runHealth({ MERCURY_DAEMON_DIR: oldDaemonDir, MERCURY_LOCAL_PROBE_TARGETS: 'none' })
    const oldUsableRow = oldUsableLocal.cert ? findCheck(oldUsableLocal.cert, 'daemon-sign-ins') : undefined
    check(
      'older daemon reply with usable local model still reads ok against cold client',
      oldUsableLocal.cert !== null && oldUsableRow?.status === 'ok' && oldUsableLocal.cert.verdict !== 'fault',
      `verdict=${oldUsableLocal.cert?.verdict} status=${oldUsableRow?.status} evidence=${oldUsableRow?.evidence}`,
    )

    const oldExtraFamily = await runHealth({
      MERCURY_DAEMON_DIR: oldDaemonDir,
      MERCURY_LOCAL_PROBE_TARGETS: 'none',
      DEEPSEEK_API_KEY: 'fixture-only-in-client',
    })
    const oldExtraRow = oldExtraFamily.cert ? findCheck(oldExtraFamily.cert, 'daemon-sign-ins') : undefined
    check(
      'older daemon reply still fails daemon-sign-ins when another family is keyed only in the client',
      oldExtraRow?.status === 'fail' && Boolean(oldExtraRow.evidence.includes('deepseek')),
      `status=${oldExtraRow?.status} evidence=${oldExtraRow?.evidence}`,
    )

    const oldDifferentHome = await runHealth({
      MERCURY_DAEMON_DIR: oldDaemonDir,
      MERCURY_CONFIG_DIR: otherHome,
      MERCURY_LOCAL_PROBE_TARGETS: 'none',
    })
    const oldHomeRow = oldDifferentHome.cert ? findCheck(oldDifferentHome.cert, 'daemon-sign-ins') : undefined
    check(
      'older daemon reply still fails daemon-sign-ins when client and daemon read different homes',
      oldHomeRow?.status === 'fail' && Boolean(oldHomeRow.evidence.includes('different home or store')),
      `status=${oldHomeRow?.status} evidence=${oldHomeRow?.evidence}`,
    )

    activeOldView = makeOldView(
      { family: 'local', credentialed: false, usable: false, why: 'no credential' },
      'keychain-with-plaintext-fallback',
    )
    const oldDifferentStore = await runHealth({ MERCURY_DAEMON_DIR: oldDaemonDir, MERCURY_LOCAL_PROBE_TARGETS: 'none' })
    const oldStoreRow = oldDifferentStore.cert ? findCheck(oldDifferentStore.cert, 'daemon-sign-ins') : undefined
    check(
      'older daemon reply still fails daemon-sign-ins when client and daemon read different stores',
      oldStoreRow?.status === 'fail' && Boolean(oldStoreRow.evidence.includes('different home or store')),
      `status=${oldStoreRow?.status} evidence=${oldStoreRow?.evidence}`,
    )
  } finally {
    await new Promise<void>(resolve => oldServer.close(() => resolve()))
    if (process.platform !== 'win32') {
      try { unlinkSync(oldSockPath) } catch {}
    }
  }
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
