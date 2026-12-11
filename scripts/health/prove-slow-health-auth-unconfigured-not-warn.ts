#!/usr/bin/env bun
import { spawn } from 'node:child_process'
import { createServer } from 'node:http'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { delimiter, dirname, join, resolve } from 'node:path'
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
  fix?: string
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

function runHealth(
  work: string,
  home: string,
  extra: Record<string, string> = {},
): Promise<{ rc: number | null; cert: HealthCert | null; stderr: string }> {
  return new Promise(resolveDone => {
    const child = spawn(NODE, [DIST, 'health', '--json'], {
      cwd: work,
      env: {
        PATH: [dirname(NODE), ...(process.platform === 'win32' ? [process.env.PATH ?? ''] : ['/usr/bin', '/bin'])].join(delimiter),
        HOME: home,
        TMPDIR: tmpdir(),
        MERCURY_CONFIG_DIR: home,
        MERCURY_DAEMON_DIR: join(home, 'daemon'),
        MERCURY_LOCAL_PROBE_TARGETS: 'none',
        MERCURY_CREDENTIAL_STORE: 'file',
        ...extra,
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    let stdout = ''
    let stderr = ''
    child.stdout.on('data', d => { stdout += d.toString() })
    child.stderr.on('data', d => { stderr += d.toString() })
    child.on('exit', code => {
      let cert: HealthCert | null = null
      try { cert = JSON.parse(stdout) as HealthCert } catch {}
      resolveDone({ rc: code, cert, stderr })
    })
  })
}

const scratch = mkdtempSync(join(tmpdir(), 'health-auth-unconfigured-'))
try {
  const work = join(scratch, 'work')
  mkdirSync(work, { recursive: true })

  const seedHome = (name: string): string => {
    const home = join(scratch, name)
    mkdirSync(home, { recursive: true })
    writeFileSync(join(home, '.mercury.json'), JSON.stringify({ theme: 'dark', hasCompletedOnboarding: true, numStartups: 1 }))
    return home
  }

  console.log('── §1 home with no sign-in anywhere warns on auth-sign-in, not auth-anthropic ──')
  {
    const home = seedHome('empty')
    const r = await runHealth(work, home)
    check('health --json parsed on empty home', r.rc === 0 && r.cert !== null, `rc=${r.rc} ${r.stderr.slice(-200)}`)
    if (r.cert !== null) {
      const signIn = findCheck(r.cert, 'auth-sign-in')
      const anth = findCheck(r.cert, 'auth-anthropic')
      check(
        'auth-sign-in reads warn saying no provider is signed in',
        signIn?.status === 'warn' && Boolean(signIn.evidence.includes('no provider is signed in')),
        JSON.stringify(signIn),
      )
      check(
        'auth-anthropic reads info (not warn) when never set up and not pinned',
        anth?.status === 'info' && Boolean(anth.evidence.startsWith('absent')),
        JSON.stringify(anth),
      )
      check('verdict is caution on a home with no sign-in at all', r.cert.verdict === 'caution', `verdict=${r.cert.verdict}`)
    }
  }

  console.log('\n── §2 home signed in to Gemini only (stored key & env key) reads certified ──')
  {
    const storedHome = seedHome('gemini-stored')
    writeFileSync(join(storedHome, '.provider-secrets.json'), JSON.stringify({ version: 1, geminiApiKey: 'fixture-stored-gemini-key' }))
    const stored = await runHealth(work, storedHome)
    check('stored-Gemini health --json parsed', stored.rc === 0 && stored.cert !== null, `rc=${stored.rc}`)
    if (stored.cert !== null) {
      const signIn = findCheck(stored.cert, 'auth-sign-in')
      const anth = findCheck(stored.cert, 'auth-anthropic')
      const gem = findCheck(stored.cert, 'auth-gemini')
      check('stored Gemini only: no auth-sign-in warn, auth-gemini ok, auth-anthropic info, verdict certified',
        signIn === undefined && gem?.status === 'ok' && anth?.status === 'info' && stored.cert.verdict === 'certified',
        JSON.stringify({ verdict: stored.cert.verdict, signIn, gem, anth }),
      )
    }

    const envHome = seedHome('gemini-env')
    const envRun = await runHealth(work, envHome, { GEMINI_API_KEY: 'fixture-env-gemini-key' })
    check('env-Gemini health --json parsed', envRun.rc === 0 && envRun.cert !== null, `rc=${envRun.rc}`)
    if (envRun.cert !== null) {
      const signIn = findCheck(envRun.cert, 'auth-sign-in')
      const anth = findCheck(envRun.cert, 'auth-anthropic')
      const gem = findCheck(envRun.cert, 'auth-gemini')
      check('env Gemini only: no auth-sign-in warn, auth-gemini ok, auth-anthropic info, verdict certified',
        signIn === undefined && gem?.status === 'ok' && anth?.status === 'info' && envRun.cert.verdict === 'certified',
        JSON.stringify({ verdict: envRun.cert.verdict, signIn, gem, anth }),
      )
    }
  }

  console.log('\n── §3 home with only a serving local engine (no cloud sign-in) reads certified ──')
  {
    const home = seedHome('local-only')
    mkdirSync(join(home, 'local-engine'), { recursive: true })
    mkdirSync(join(home, 'services', projectSlug(work)), { recursive: true })
    const server = createServer((req, res) => {
      if (req.url === '/health' || req.url === '/') {
        res.setHeader('content-type', 'application/json')
        res.end(JSON.stringify({
          status: 'ok',
          model: 'Qwen3.5-4B',
          memory: { active: 2_000_000_000 },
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
    await new Promise<void>(resolveListen => server.listen(0, '127.0.0.1', resolveListen))
    const port = (server.address() as { port: number }).port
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
    try {
      const r = await runHealth(work, home)
      check('local-only health --json parsed', r.rc === 0 && r.cert !== null, `rc=${r.rc}`)
      if (r.cert !== null) {
        const signIn = findCheck(r.cert, 'auth-sign-in')
        const anth = findCheck(r.cert, 'auth-anthropic')
        const local = findCheck(r.cert, 'auth-local')
        check(
          'serving local engine only: no auth-sign-in warn, auth-anthropic info, auth-local ok, verdict certified',
          signIn === undefined && anth?.status === 'info' && local?.status === 'ok' && r.cert.verdict === 'certified',
          JSON.stringify({ verdict: r.cert.verdict, signIn, anth, local }),
        )
      }
    } finally {
      await new Promise<void>(resolveClose => server.close(() => resolveClose()))
    }
  }

  console.log('\n── §4 explicit Anthropic model pin with no Anthropic credential still warns on auth-anthropic ──')
  {
    const home = seedHome('anthropic-pinned')
    const r = await runHealth(work, home, { MERCURY_MODEL: 'claude-opus-5-5' })
    check('pinned-Anthropic health --json parsed', r.rc === 0 && r.cert !== null, `rc=${r.rc}`)
    if (r.cert !== null) {
      const signIn = findCheck(r.cert, 'auth-sign-in')
      const anth = findCheck(r.cert, 'auth-anthropic')
      check(
        'explicit Anthropic pin with no credential warns on auth-anthropic (not auth-sign-in)',
        signIn === undefined && anth?.status === 'warn' && Boolean(anth.evidence.startsWith('not signed in')),
        JSON.stringify({ signIn, anth }),
      )
    }
  }
} finally {
  removeScratch(scratch)
}

if (failures > 0) {
  console.log(`\n❌ ${failures} CHECK(S) FAILED`)
  process.exit(1)
}
console.log('\n✅ unconfigured providers read info and no-sign-in warns via auth-sign-in')
