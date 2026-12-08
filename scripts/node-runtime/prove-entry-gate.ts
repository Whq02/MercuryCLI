#!/usr/bin/env bun
import { execFileSync, spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir, homedir } from 'node:os'
import { join, dirname } from 'node:path'
import { NODE_SUPPORT } from '../../src/platform/node-runtime/nodePolicy.js'
import { readDistCliText } from '../lib/copyDistChunks.ts'

const REPO = join(import.meta.dir, '..', '..')
let failures = 0
let sectionFixHint = ''
const sectionFixHints: Record<string, string> = {
  '(2)': 'fix evaluateNodeRuntime / nodeRefusalMessage in src/platform/node-runtime/nodePolicy.ts or the gate call in src/boot/entrypoints/cli.tsx, then rebuild dist with bun run build.ts since this reads dist/mercury.mjs',
  '(3)': 'fix the route that failed in src/boot/entrypoints/cli.tsx (the gate must pass on a supported Node), or for health --json nodeRuntimeProjection in src/platform/node-runtime/nodePolicy.ts and src/platform/health/healthReport.ts, then rebuild dist with bun run build.ts',
  '(4)': 'fix the expect-refusal mode of scripts/node-runtime/qualify-artifact.sh or the refusal in src/platform/node-runtime/nodePolicy.ts, then rebuild dist with bun run build.ts',
}
const check = (name: string, cond: boolean, detail?: string): void => {
  if (cond) console.log(`  [PASS] ${name}`)
  else {
    failures++
    const shownDetail = [detail, sectionFixHint].filter(Boolean).join(' | ')
    console.log(`  [FAIL] ${name}${shownDetail ? ` — ${shownDetail}` : ''}`)
  }
}
const section = (s: string): void => {
  sectionFixHint = sectionFixHints[s.split(' ')[0] ?? ''] ?? ''
  console.log(`\n── ${s} ──`)
}


section('(2) the REAL bundle refuses unsupported runtimes on every route')
const dist = join(REPO, 'dist', 'mercury.mjs')
if (!existsSync(dist)) {
  console.log('  [SKIP] dist/mercury.mjs absent — the pooled gate prebuilds it; build to run legs (2)-(4)')
} else {
  const bundle = readDistCliText(dirname(dist))
  check('bundle carries the refusal copy (contiguous literal)', bundle.includes('Mercury currently supports '))

  const fakeDir = mkdtempSync(join(tmpdir(), 'uplift-fakever-'))
  const fakeFor = (v: string): string => {
    const p = join(fakeDir, `fake-${v.replace(/[^0-9a-z.]/gi, '_')}.mjs`)
    require('node:fs').writeFileSync(p, `Object.defineProperty(process.versions, 'node', { value: ${JSON.stringify(v)}, configurable: true })\n`)
    return p
  }
  const refusal = (v: string, args: string[]): { status: number | null; out: string } => {
    const r = spawnSync('node', ['--import', fakeFor(v), dist, ...args], { encoding: 'utf8', timeout: 60_000 })
    return { status: r.status, out: `${r.stdout}${r.stderr}` }
  }
  for (const [v, args] of [
    ['22.21.0', ['--version']],
    ['22.21.0', ['--help']],
    ['22.21.0', ['frobnicate', '--help']],
    ['22.21.0', ['health', '--json']],
    ['20.19.0', ['--version']],
    ['24.10.9', ['--version']],
  ] as Array<[string, string[]]>) {
    const r = refusal(v, args)
    check(
      `faked ${v} · ${args.join(' ')} → concise non-zero refusal`,
      r.status === 1 && r.out.includes(NODE_SUPPORT.label) && r.out.includes(NODE_SUPPORT.range) && !/^\s+at /m.test(r.out),
      `status=${r.status} out=${r.out.slice(0, 160)}`,
    )
  }
  {
    const r = refusal('25.0.0', ['--version'])
    check('faked 25.0.0 → unqualified-major refusal (the upper bound is ENFORCED)', r.status === 1 && r.out.includes('not yet qualified'), r.out.slice(0, 160))
  }
  {
    const r = refusal('26.1.0', ['--version'])
    check('faked 26.1.0 → unqualified-major refusal', r.status === 1 && r.out.includes('not yet qualified'), r.out.slice(0, 160))
  }
  rmSync(fakeDir, { recursive: true, force: true })

  section('(3) every route succeeds through the gate on THIS supported runtime')
  const home = mkdtempSync(join(tmpdir(), 'uplift-gate-home-'))
  const env = {
    ...process.env,
    HOME: home,
    MERCURY_CONFIG_DIR: join(home, '.mercury'),
    CI: 'true',
    TERM: 'dumb',
    ANTHROPIC_API_KEY: 'proof-key-uplift-not-a-real-key',
  }
  const run = (args: string[]): { status: number | null; out: string } => {
    const r = spawnSync('node', [dist, ...args], { encoding: 'utf8', env, timeout: 120_000 })
    return { status: r.status, out: `${r.stdout}${r.stderr}` }
  }
  const ver = run(['--version'])
  check('--version exits 0 + identity', ver.status === 0 && ver.out.includes('Mercury'), ver.out.slice(0, 120))
  {
    const bunBin = `${process.env.HOME}/.bun/bin/bun`
    const r = spawnSync(bunBin, [dist, '--version'], { encoding: 'utf8', env, timeout: 60_000 })
    check('bun-hosted --version exits 0 (verification-runtime exemption)', r.status === 0 && `${r.stdout}`.includes('Mercury'), `status=${r.status} ${`${r.stdout}${r.stderr}`.slice(0, 120)}`)
  }
  const help = run(['--help'])
  check('--help exits 0', help.status === 0, help.out.slice(0, 120))
  const kit = run(['join-kit', '--help'])
  const nonsense = run(['frobnicate', '--help'])
  check('a former verb rides the gate as any unknown word does (the same exit and the same answer as nonsense)', kit.status === nonsense.status && kit.out === nonsense.out, `${kit.status} ${kit.out.slice(0, 160)}`)
  const doc = run(['health', '--json'])
  check('health --json exits 0', doc.status === 0, doc.out.slice(0, 200))
  try {
    const jsonStart = doc.out.indexOf('{')
    const cert = JSON.parse(doc.out.slice(jsonStart)) as {
      nodeRuntime?: { observed: string | null; label: string; range: string; verdict: string }
    }
    const realNode = spawnSync('node', ['-p', 'process.versions.node'], { encoding: 'utf8', timeout: 30_000 }).stdout.trim()
    check(
      'health --json projects observed/label/range/verdict from the owner',
      cert.nodeRuntime?.verdict === 'supported' &&
        cert.nodeRuntime.label === NODE_SUPPORT.label &&
        cert.nodeRuntime.range === NODE_SUPPORT.range &&
        cert.nodeRuntime.observed === realNode,
      JSON.stringify(cert.nodeRuntime),
    )
  } catch (e) {
    check('health --json parses', false, String(e))
  }
  rmSync(home, { recursive: true, force: true })

  section('(4) real-refusal leg (older Node, when discoverable)')
  const candidates: string[] = []
  const nvmDir = join(homedir(), '.nvm', 'versions', 'node')
  if (existsSync(nvmDir)) {
    for (const d of require('node:fs').readdirSync(nvmDir) as string[]) {
      if (/^v(1[0-9]|2[0-3])\./.test(d)) candidates.push(join(nvmDir, d, 'bin'))
    }
  }
  for (const p of ['/opt/homebrew/opt/node@20/bin', '/opt/homebrew/opt/node@22/bin', '/usr/local/opt/node@22/bin']) {
    if (existsSync(join(p, 'node'))) candidates.push(p)
  }
  if (candidates.length === 0) {
    console.log('  [SKIP] no older Node runtime on this machine — the hosted gate.yml Node-22 leg owns the real-process refusal')
  } else {
    const bin = candidates[0]!
    const r = spawnSync('bash', [join(REPO, 'scripts/node-runtime/qualify-artifact.sh'), dist, 'expect-refusal'], {
      encoding: 'utf8',
      env: { ...process.env, PATH: `${bin}:${process.env.PATH}` },
      timeout: 120_000,
    })
    check(`older node at ${bin} receives the concise refusal`, r.status === 0, `${r.stdout}${r.stderr}`.slice(0, 300))
  }
}

try {
  execFileSync('bash', ['-n', join(REPO, 'scripts/node-runtime/qualify-artifact.sh')])
  check('qualify-artifact.sh survives bash -n', true)
} catch (e) {
  sectionFixHint = 'fix the shell syntax error that bash -n reports in scripts/node-runtime/qualify-artifact.sh'
  check('qualify-artifact.sh survives bash -n', false, String(e))
}

console.log('\n============================================================')
if (failures === 0) {
  console.log(' ✅ ENTRY GATE PROOFS PASS')
  process.exit(0)
}
console.log(` ❌ ${failures} CHECK(S) FAILED`)
process.exit(1)
