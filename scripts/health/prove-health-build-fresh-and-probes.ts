#!/usr/bin/env bun
import { execFileSync, spawnSync } from 'node:child_process'
import { cpSync, mkdirSync, mkdtempSync, readdirSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { builtDist } from '../lib/builtProduct.ts'
import { nodeBinPath } from '../lib/nodeBin.ts'
import { removeScratch } from '../lib/removeScratch.ts'

const distEntry = builtDist()
const distDir = dirname(distEntry)
const node = nodeBinPath()
const FIX =
  'computeWorkingTreeSha in src/platform/health/healthReport.ts must agree between its clean-tree fast path and its temp-index path, and ide-plane-fast / local-engine / session-scratch must report intact evidence under async health execution'

let failures = 0
function check(label: string, cond: boolean, detail = ''): void {
  if (!cond) failures++
  console.log(`  [${cond ? 'PASS' : 'FAIL'}] ${label}${cond ? '' : ` — ${detail} — ${FIX}`}`)
}

const scratch = mkdtempSync(join(tmpdir(), 'health-fresh-proof-'))
try {
  const home = join(scratch, 'home')
  const repo = join(scratch, 'repo')
  const repoDist = join(repo, 'dist')
  mkdirSync(home, { recursive: true })
  mkdirSync(join(repo, 'src'), { recursive: true })
  writeFileSync(join(home, '.mercury.json'), JSON.stringify({ theme: 'dark', hasCompletedOnboarding: true, numStartups: 1 }))
  writeFileSync(join(repo, 'build.ts'), 'export {}\n')
  writeFileSync(join(repo, 'src', 'a.ts'), 'export const a = 1\n')
  writeFileSync(join(repo, '.gitignore'), 'dist/\n')

  const git = (...args: string[]): string =>
    execFileSync('git', args, { cwd: repo, encoding: 'utf8', env: { ...process.env, GIT_AUTHOR_NAME: 'test', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 'test', GIT_COMMITTER_EMAIL: 't@t' } }).trim()
  git('init', '-q')
  git('add', 'build.ts', 'src/a.ts', '.gitignore')
  git('commit', '-qm', 'init')
  const headTree = git('rev-parse', 'HEAD^{tree}')

  if (process.platform === 'win32') {
    cpSync(distDir, repoDist, { recursive: true })
  } else {
    mkdirSync(repoDist, { recursive: true })
    for (const name of readdirSync(distDir)) {
      if (name === '.build-tree') continue
      symlinkSync(join(distDir, name), join(repoDist, name))
    }
  }
  writeFileSync(join(repoDist, '.build-tree'), `${headTree}\n`)

  const compileCache = join(scratch, 'compile-cache')
  mkdirSync(compileCache, { recursive: true })
  const runHealth = (): { rc: number | null; cert: { verdict?: string; sections?: Array<{ id: string; checks: Array<{ id: string; status: string; evidence: string }> }>; readiness?: unknown[] } | null; err: string } => {
    const r = spawnSync(node, [join(repoDist, 'mercury.mjs'), 'health', '--json'], {
      cwd: repo,
      encoding: 'utf8',
      maxBuffer: 20 * 1024 * 1024,
      env: {
        PATH: process.env.PATH,
        HOME: home,
        TMPDIR: tmpdir(),
        NODE_COMPILE_CACHE: compileCache,
        MERCURY_CONFIG_DIR: home,
        MERCURY_DAEMON_DIR: join(home, 'daemon'),
        MERCURY_LOCAL_PROBE_TARGETS: 'none',
        MERCURY_CREDENTIAL_STORE: 'file',
      },
    })
    let cert = null
    try {
      cert = JSON.parse(r.stdout)
    } catch {}
    return { rc: r.status, cert, err: r.stderr }
  }

  const findCheck = (cert: NonNullable<ReturnType<typeof runHealth>['cert']>, id: string) =>
    (cert.sections ?? []).flatMap(s => s.checks).find(c => c.id === id)

  console.log('── health --json: clean/dirty build-fresh parity and async probes ──')
  const clean = runHealth()
  check('clean checkout health --json exits cleanly and parses as JSON', (clean.rc === 0 || clean.rc === 3) && clean.cert !== null, `rc=${clean.rc} ${clean.err.slice(-200)}`)
  if (clean.cert) {
    const fresh = findCheck(clean.cert, 'build-fresh')
    check('clean tree reports build-fresh content-bound to HEAD^{tree}', fresh?.status === 'ok' && Boolean(fresh.evidence.includes(headTree.slice(0, 7))), JSON.stringify(fresh))
    const ide = findCheck(clean.cert, 'ide-plane-fast')
    check('ide-plane-fast reports python and debugpy provenance under async probing', ide !== undefined && ide.evidence.includes('python') && ide.evidence.includes('debugpy'), JSON.stringify(ide))
    const engine = findCheck(clean.cert, 'local-engine')
    check('local-engine check runs inside the worker pool and reports evidence', engine !== undefined && engine.evidence.length > 0, JSON.stringify(engine))
    const scratchCheck = findCheck(clean.cert, 'session-scratch')
    check('session-scratch check reports evidence', scratchCheck !== undefined && scratchCheck.evidence.length > 0, JSON.stringify(scratchCheck))
    check('readiness records are present', Array.isArray(clean.cert.readiness) && clean.cert.readiness.length > 0, `len=${clean.cert.readiness?.length}`)
  }

  writeFileSync(join(repo, 'src', 'a.ts'), 'export const a = 2\n')
  const dirtyTracked = runHealth()
  const freshTracked = dirtyTracked.cert ? findCheck(dirtyTracked.cert, 'build-fresh') : undefined
  check('modifying a tracked source file invalidates content-bound build-fresh', freshTracked !== undefined && !freshTracked.evidence.includes('content-bound'), JSON.stringify(freshTracked))

  writeFileSync(join(repo, 'src', 'a.ts'), 'export const a = 1\n')
  writeFileSync(join(repo, 'src', 'new.ts'), 'export const b = 1\n')
  const dirtyUntracked = runHealth()
  const freshUntracked = dirtyUntracked.cert ? findCheck(dirtyUntracked.cert, 'build-fresh') : undefined
  check('adding an untracked source file invalidates content-bound build-fresh', freshUntracked !== undefined && !freshUntracked.evidence.includes('content-bound'), JSON.stringify(freshUntracked))
} finally {
  removeScratch(scratch)
}

if (failures > 0) {
  console.log(`\n❌ ${failures} CHECK(S) FAILED`)
  process.exit(1)
}
console.log('\n✅ health --json build-fresh parity and async probes pass')
