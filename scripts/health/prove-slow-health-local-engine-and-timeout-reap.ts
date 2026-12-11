#!/usr/bin/env bun
import { spawn } from 'node:child_process'
import { createServer } from 'node:http'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { delimiter, dirname, join, resolve } from 'node:path'
import { builtDist } from '../lib/builtProduct.ts'
import { nodeBinPath } from '../lib/nodeBin.ts'
import { removeScratch } from '../lib/removeScratch.ts'

const DIST = builtDist()
const NODE = nodeBinPath()
const NO_HOST_TOOLS = [dirname(NODE), ...(process.platform === 'win32' ? [process.env.PATH ?? ''] : ['/usr/bin', '/bin'])].join(delimiter)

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

function projectSlug(cwd: string): string {
  return resolve(cwd).replace(/[^a-zA-Z0-9]/g, '-').slice(-80)
}

function pidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM'
  }
}

function runHealth(
  work: string,
  env: NodeJS.ProcessEnv,
): Promise<{ rc: number | null; cert: HealthCert | null; stderr: string; elapsedMs: number }> {
  const t0 = Date.now()
  return new Promise(resolveDone => {
    const child = spawn(NODE, [DIST, 'health', '--json'], {
      cwd: work,
      env,
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    let stdout = ''
    let stderr = ''
    child.stdout.on('data', d => { stdout += d.toString() })
    child.stderr.on('data', d => { stderr += d.toString() })
    child.on('exit', code => {
      let cert: HealthCert | null = null
      try { cert = JSON.parse(stdout) as HealthCert } catch {}
      resolveDone({ rc: code, cert, stderr, elapsedMs: Date.now() - t0 })
    })
  })
}

const scratch = mkdtempSync(join(tmpdir(), 'health-engine-reap-'))
const leakedPids: number[] = []

try {
  const work = join(scratch, 'work')
  const binDir = join(scratch, 'bin')
  mkdirSync(work, { recursive: true })
  mkdirSync(binDir, { recursive: true })

  console.log('── §1 serving engine: local-engine reads /health and never spawns llama-server ──')
  {
    const home = join(scratch, 'home-serving')
    mkdirSync(join(home, 'local-engine'), { recursive: true })
    mkdirSync(join(home, 'services', projectSlug(work)), { recursive: true })
    writeFileSync(join(home, '.mercury.json'), JSON.stringify({ theme: 'dark', hasCompletedOnboarding: true, numStartups: 1 }))

    let healthHits = 0
    const engineServer = createServer((req, res) => {
      if (req.url === '/health' || req.url === '/') {
        healthHits++
        res.setHeader('content-type', 'application/json')
        res.end(JSON.stringify({
          status: 'ok',
          model: 'Qwen3.5-4B',
          memory: { active: 2_500_000_000 },
          version: '1.0.0',
          backend: 'metal',
          device: 'Apple M1 Stand-In',
          served_by: 'mercury-llamacpp',
          pid: process.pid,
          engine: { name: 'llama.cpp', words: 'llama.cpp b13082', build: '13082' },
        }))
        return
      }
      res.statusCode = 404
      res.end('{}')
    })
    await new Promise<void>(resolveListen => engineServer.listen(0, '127.0.0.1', resolveListen))
    const port = (engineServer.address() as { port: number }).port

    writeFileSync(
      join(home, 'local-engine', 'served.json'),
      JSON.stringify({
        repo: 'unsloth/Qwen3.5-4B-GGUF',
        name: 'Qwen3.5-4B',
        port,
        window: 32768,
        backend: 'metal',
        project: work,
        pid: process.pid,
      }),
    )
    writeFileSync(
      join(home, 'services', projectSlug(work), 'mercury-engine.json'),
      JSON.stringify({
        schema: 1,
        spec: { name: 'mercury-engine', command: 'stand-in', cwd: work },
        state: 'ready',
        pid: process.pid,
        startToken: null,
        updatedAt: Date.now(),
      }),
    )

    const trapMarker = join(scratch, 'llama-trap-ran.txt')
    const trapPidFile = join(scratch, 'llama-trap.pid')
    if (process.platform !== 'win32') {
      const shim = join(binDir, 'llama-server')
      writeFileSync(
        shim,
        `#!/bin/sh\necho "$$" >> "${trapPidFile}"\necho "CALLED $*" >> "${trapMarker}"\nexec sleep 60\n`,
      )
      chmodSync(shim, 0o755)
    }

    try {
      const r = await runHealth(work, {
        PATH: `${binDir}${delimiter}${NO_HOST_TOOLS}`,
        HOME: home,
        TMPDIR: tmpdir(),
        MERCURY_CONFIG_DIR: home,
        MERCURY_DAEMON_DIR: join(home, 'daemon'),
        MERCURY_LOCAL_PROBE_TARGETS: 'none',
        MERCURY_CREDENTIAL_STORE: 'file',
        ANTHROPIC_API_KEY: 'fixture-anthropic-key',
      })
      if (existsSync(trapPidFile)) {
        for (const line of readFileSync(trapPidFile, 'utf8').trim().split('\n')) {
          const p = Number(line.trim())
          if (Number.isInteger(p) && p > 0) leakedPids.push(p)
        }
      }
      const row = r.cert ? findCheck(r.cert, 'local-engine') : undefined
      check('health --json parsed with a serving engine', r.cert !== null, `rc=${r.rc} ${r.stderr.slice(-200)}`)
      check(
        'local-engine reads ok from the running engine /health (device + backend + version)',
        row?.status === 'ok' &&
          Boolean(row.evidence.includes('Qwen3.5-4B')) &&
          Boolean(row.evidence.includes('Metal')) &&
          Boolean(row.evidence.includes('Apple M1 Stand-In')) &&
          Boolean(row.evidence.includes('llama.cpp b13082')),
        JSON.stringify(row),
      )
      check('serving engine /health was queried', healthHits >= 1, `healthHits=${healthHits}`)
      if (process.platform !== 'win32') {
        check('no second llama-server process was spawned while an engine is serving', !existsSync(trapMarker), existsSync(trapMarker) ? readFileSync(trapMarker, 'utf8') : '')
      }
    } finally {
      await new Promise<void>(resolveClose => engineServer.close(() => resolveClose()))
    }
  }

  if (process.platform !== 'win32') {
    const hung = async (name: string, shimLines: string[]): Promise<{ row: HealthCheck | undefined; cert: HealthCert | null; shim: string; spawned: number; rc: number | null; stderr: string }> => {
      const home = join(scratch, `home-${name}`)
      const hangBin = join(scratch, `${name}-bin`)
      mkdirSync(home, { recursive: true })
      mkdirSync(hangBin, { recursive: true })
      writeFileSync(join(home, '.mercury.json'), JSON.stringify({ theme: 'dark', hasCompletedOnboarding: true, numStartups: 1 }))
      const hangPidFile = join(scratch, `${name}-llama.pid`)
      const shim = join(hangBin, 'llama-server')
      writeFileSync(shim, ['#!/bin/sh', ...shimLines, 'trap "" TERM', `echo "$$" > "${hangPidFile}"`, 'exec sleep 120'].join('\n') + '\n')
      chmodSync(shim, 0o755)
      const r = await runHealth(work, {
        PATH: `${hangBin}${delimiter}${NO_HOST_TOOLS}`,
        HOME: home,
        TMPDIR: tmpdir(),
        MERCURY_CONFIG_DIR: home,
        MERCURY_DAEMON_DIR: join(home, 'daemon'),
        MERCURY_LOCAL_PROBE_TARGETS: 'none',
        MERCURY_CREDENTIAL_STORE: 'file',
        ANTHROPIC_API_KEY: 'fixture-anthropic-key',
      })
      const spawned = existsSync(hangPidFile) ? Number(readFileSync(hangPidFile, 'utf8').trim()) : NaN
      if (Number.isInteger(spawned) && spawned > 0) leakedPids.push(spawned)
      return { row: r.cert ? findCheck(r.cert, 'local-engine') : undefined, cert: r.cert, shim, spawned, rc: r.rc, stderr: r.stderr }
    }
    const gone = async (pid: number): Promise<boolean> => {
      const deadline = Date.now() + 5_000
      while (pidAlive(pid) && Date.now() < deadline) await new Promise(resolveWait => setTimeout(resolveWait, 25))
      return !pidAlive(pid)
    }

    console.log('\n── §2 a llama-server that never answers --list-devices: the row says what it waited on, and the child is ended ──')
    const devices = await hung('hang', ['if [ "$1" = "--version" ]; then', '  echo "version: 13082 (deadbeef)"', '  exit 0', 'fi'])
    check('health --json returned cleanly', devices.cert !== null, `rc=${devices.rc} ${devices.stderr.slice(-200)}`)
    check(
      'the local-engine row is info and names the program and the question it had no answer to',
      devices.row?.status === 'info' && devices.row.evidence.includes('no answer from') && devices.row.evidence.includes(`${devices.shim} --list-devices`),
      JSON.stringify(devices.row),
    )
    check('the hanging llama-server --list-devices shim was started', Number.isInteger(devices.spawned) && devices.spawned > 0, `pid=${devices.spawned}`)
    check('no hanging child remains alive after mercury health --json exits', Number.isInteger(devices.spawned) && (await gone(devices.spawned)), `pid ${devices.spawned} still alive`)

    console.log('\n── §3 a llama-server on PATH that never answers --version does not make a healthy machine read caution ──')
    const version = await hung('slow', [])
    check('health --json returned cleanly', version.cert !== null, `rc=${version.rc} ${version.stderr.slice(-200)}`)
    check(
      'the local-engine row is info and names the program and --version',
      version.row?.status === 'info' && version.row.evidence.includes('no answer from') && version.row.evidence.includes(`${version.shim} --version`),
      JSON.stringify(version.row),
    )
    check(
      'the verdict is certified',
      version.cert?.verdict === 'certified',
      `verdict=${version.cert?.verdict} rows not ok: ${JSON.stringify(version.cert?.sections.flatMap(s => s.checks).filter(c => c.status !== 'ok' && c.status !== 'info').map(c => `${c.id}:${c.status}`))}`,
    )
    check('the llama-server that was asked is ended when mercury health --json exits', Number.isInteger(version.spawned) && (await gone(version.spawned)), `pid ${version.spawned} still alive`)
  }
} finally {
  for (const pid of leakedPids) {
    try { process.kill(pid, 'SIGKILL') } catch {}
  }
  removeScratch(scratch)
}

if (failures > 0) {
  console.log(`\n❌ ${failures} CHECK(S) FAILED`)
  process.exit(1)
}
console.log('\n✅ local-engine /health reuse and timed-out health child reaping pass')
