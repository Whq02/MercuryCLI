#!/usr/bin/env bun
import '../lib/hermetic.ts'
import { spawnSync } from 'node:child_process'
import { chmodSync, copyFileSync, cpSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { removeScratch } from '../lib/removeScratch.ts'

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..')
const RUNNER = join(REPO, 'scripts', 'typecheck', 'run-all.sh')
const TS6_BIN = join(REPO, 'node_modules', 'typescript', 'bin', 'tsc')
const TS7_BIN = join(REPO, 'node_modules', '@typescript', 'native', 'bin', 'tsc')
const FINGERPRINT_SED = join(REPO, 'scripts', 'typecheck', 'fingerprint.sed')

let failures = 0
function check(label: string, cond: boolean, detail = ''): void {
  if (!cond) failures++
  console.log(`  [${cond ? 'PASS' : 'FAIL'}] ${label}${!cond && detail ? ` — ${detail}` : ''}`)
}

function toPosixPath(p: string): string {
  return p.replace(/\\/g, '/')
}

function runRunner(args: string[], extraEnv: Record<string, string | undefined>): { status: number; out: string } {
  const env: NodeJS.ProcessEnv = {}
  for (const [k, v] of Object.entries(process.env)) {
    if (k.startsWith('MERCURY_') && k !== 'MERCURY_CONFIG_DIR') continue
    if (v !== undefined) env[k] = v
  }
  for (const [k, v] of Object.entries(extraEnv)) {
    if (v === undefined) delete env[k]
    else env[k] = v
  }
  const r = spawnSync('bash', [RUNNER, ...args], {
    cwd: REPO,
    encoding: 'utf8',
    timeout: 120_000,
    env,
  })
  return {
    status: r.status ?? 1,
    out: `${r.stdout ?? ''}${r.stderr ?? ''}`,
  }
}

const work = mkdtempSync(join(tmpdir(), 'prove-ts7-typecheck-'))
try {
  const fakeBin = join(work, 'fake-bin')
  mkdirSync(fakeBin, { recursive: true })
  const fakeTsc = join(fakeBin, 'tsc')
  writeFileSync(fakeTsc, '#!/usr/bin/env sh\necho "Version 6.0.3-fake"\nexit 0\n')
  chmodSync(fakeTsc, 0o755)

  const ver = runRunner(['--version'], { PATH: `${fakeBin}:${process.env.PATH ?? ''}` })
  check(
    'typecheck runner reports TypeScript 7 even when PATH shadows tsc',
    ver.status === 0 && /^Version 7\./m.test(ver.out),
    `rc=${ver.status} out=${ver.out.trim().slice(0, 160)}`,
  )

  const manifest = JSON.parse(readFileSync(join(REPO, 'package.json'), 'utf8')) as { devDependencies?: Record<string, string> }
  const pin = manifest.devDependencies?.['@typescript/native'] ?? ''
  const pinned = /^npm:typescript@((\d+)\.(\d+)\.\d+(?:-[0-9A-Za-z.-]+)?)$/.exec(pin)
  check(
    'package.json pins the type check to one exact TypeScript version, 7.1 or later',
    pinned !== null && (Number(pinned[2]) > 7 || (Number(pinned[2]) === 7 && Number(pinned[3]) >= 1)),
    `package.json devDependencies["@typescript/native"] is ${JSON.stringify(pin)}; write it as "npm:typescript@<one exact version, 7.1 or later>" with no range, then run bun install`,
  )
  const installed = /^Version (\S+)$/m.exec(ver.out)?.[1] ?? 'none'
  check(
    'typecheck runner runs the TypeScript version package.json pins',
    pinned !== null && installed === pinned[1],
    `installed: TypeScript ${installed} in node_modules/@typescript/native; pinned: ${pinned?.[1] ?? JSON.stringify(pin)} in package.json; run bun install in this tree so the type check runs the pinned compiler`,
  )

  const ts6 = spawnSync(process.execPath, [TS6_BIN, '--version'], { cwd: REPO, encoding: 'utf8', timeout: 30_000 })
  const ts6Out = `${ts6.stdout ?? ''}${ts6.stderr ?? ''}`.trim()
  check(
    'TypeScript 6 remains installed side-by-side at node_modules/typescript',
    ts6.status === 0 && /^Version 6\./m.test(ts6Out),
    `rc=${ts6.status} out=${ts6Out}`,
  )

  writeFileSync(join(work, 'ok.ts'), 'export const ok: number = 1\n')
  writeFileSync(
    join(work, 'planted.ts'),
    'export const lineOne: number = 1\nexport const planted: number = "not-a-number"\n',
  )
  writeFileSync(
    join(work, 'tsconfig.ok.json'),
    JSON.stringify({ compilerOptions: { strict: true, noEmit: true }, files: ['ok.ts'] }),
  )
  writeFileSync(
    join(work, 'tsconfig.baseurl.json'),
    JSON.stringify({
      compilerOptions: { strict: true, noEmit: true, baseUrl: '.', ignoreDeprecations: '6.0' },
      files: ['ok.ts'],
    }),
  )
  writeFileSync(
    join(work, 'tsconfig.bad.json'),
    JSON.stringify({ compilerOptions: { strict: true, noEmit: true }, files: ['planted.ts'] }),
  )
  const baseFile = join(work, 'baseline.txt')
  const hzFile = join(work, 'hard-zero.txt')
  writeFileSync(baseFile, '')
  writeFileSync(hzFile, '')

  const baseEnv = {
    MERCURY_TYPECHECK_BASELINE: toPosixPath(baseFile),
    MERCURY_TYPECHECK_HARDZERO: toPosixPath(hzFile),
  }

  const okRes = runRunner([], { ...baseEnv, MERCURY_TYPECHECK_CFG: toPosixPath(join(work, 'tsconfig.ok.json')) })
  check(
    'clean scratch project passes under TypeScript 7 runner',
    okRes.status === 0 && /TypeScript 7\./.test(okRes.out),
    `rc=${okRes.status} out=${okRes.out.trim().slice(0, 200)}`,
  )

  const baseUrlRes = runRunner([], {
    ...baseEnv,
    MERCURY_TYPECHECK_CFG: toPosixPath(join(work, 'tsconfig.baseurl.json')),
  })
  check(
    'runner rejects removed TypeScript 6 baseUrl option (proves TS 7 compiler runs)',
    baseUrlRes.status !== 0 && /TS5102/.test(baseUrlRes.out),
    `rc=${baseUrlRes.status} out=${baseUrlRes.out.trim().slice(0, 200)}`,
  )

  const badRes = runRunner([], { ...baseEnv, MERCURY_TYPECHECK_CFG: toPosixPath(join(work, 'tsconfig.bad.json')) })
  check(
    'planted type error turns the run red and reports its file, line, and TS2322',
    badRes.status !== 0 && /planted\.ts\(2,\d+\).*TS2322/.test(badRes.out),
    `rc=${badRes.status} out=${badRes.out.trim().slice(0, 240)}`,
  )

  const rawBad = spawnSync(process.execPath, [TS7_BIN, '--noEmit', '-p', toPosixPath(join(work, 'tsconfig.bad.json'))], {
    cwd: REPO,
    encoding: 'utf8',
    timeout: 30_000,
  })
  const rawText = `${rawBad.stdout ?? ''}${rawBad.stderr ?? ''}`
  const errorLine = rawText.split('\n').find(l => /error TS2322:/.test(l)) ?? ''
  const sedRes = spawnSync('sed', ['-E', '-f', FINGERPRINT_SED], {
    cwd: REPO,
    input: `${errorLine}\n`,
    encoding: 'utf8',
  })
  const fingerprint = (sedRes.stdout ?? '').trim()
  writeFileSync(baseFile, `1\t${fingerprint}\n`)
  const baselinedRes = runRunner([], {
    ...baseEnv,
    MERCURY_TYPECHECK_CFG: toPosixPath(join(work, 'tsconfig.bad.json')),
  })
  check(
    'baselined diagnostic is tolerated when not in hard-zero',
    baselinedRes.status === 0,
    `rc=${baselinedRes.status} out=${baselinedRes.out.trim().slice(0, 200)}`,
  )

  const filePrefix = errorLine.slice(0, errorLine.indexOf('('))
  writeFileSync(hzFile, `${filePrefix}\n`)
  const hzRes = runRunner([], { ...baseEnv, MERCURY_TYPECHECK_CFG: toPosixPath(join(work, 'tsconfig.bad.json')) })
  check(
    'hard-zero path stays red even when baselined',
    hzRes.status !== 0 && /HARD-ZERO/.test(hzRes.out) && /planted\.ts\(2,\d+\)/.test(hzRes.out),
    `rc=${hzRes.status} out=${hzRes.out.trim().slice(0, 200)}`,
  )
  writeFileSync(baseFile, '')
  writeFileSync(hzFile, '')

  const caps = await import('../../src/models/facts/capabilities.ts')
  check(
    'bare src/* import resolves under bun without baseUrl',
    typeof caps.modelSupportsStructuredOutputs === 'function',
    `typeof=${typeof caps.modelSupportsStructuredOutputs}`,
  )

  const mktempDir = join(work, 'mktemp-fail')
  mkdirSync(mktempDir, { recursive: true })
  const fakeMktemp = join(mktempDir, 'mktemp')
  writeFileSync(fakeMktemp, '#!/usr/bin/env sh\nexit 73\n')
  chmodSync(fakeMktemp, 0o755)
  const mkRes = runRunner([], {
    ...baseEnv,
    MERCURY_TYPECHECK_CFG: toPosixPath(join(work, 'tsconfig.ok.json')),
    PATH: `${mktempDir}:${process.env.PATH ?? ''}`,
  })
  check(
    'temporary-file creation refusal stays nonzero',
    mkRes.status !== 0 && /cannot create temporary/.test(mkRes.out),
    `rc=${mkRes.status} out=${mkRes.out.trim().slice(0, 200)}`,
  )

  const missingTree = join(work, 'missing-ts7')
  mkdirSync(join(missingTree, 'scripts', 'typecheck'), { recursive: true })
  mkdirSync(join(missingTree, 'node_modules'), { recursive: true })
  copyFileSync(RUNNER, join(missingTree, 'scripts', 'typecheck', 'run-all.sh'))
  cpSync(join(REPO, 'scripts', 'lib'), join(missingTree, 'scripts', 'lib'), { recursive: true })
  mkdirSync(join(missingTree, 'scripts', 'gate'))
  copyFileSync(join(REPO, 'scripts', 'gate', 'dead-letter.py'), join(missingTree, 'scripts', 'gate', 'dead-letter.py'))
  const missingEnv: NodeJS.ProcessEnv = {}
  for (const [k, v] of Object.entries(process.env)) {
    if (k.startsWith('MERCURY_') && k !== 'MERCURY_CONFIG_DIR') continue
    if (v !== undefined) missingEnv[k] = v
  }
  const missingRun = spawnSync('bash', [join(missingTree, 'scripts', 'typecheck', 'run-all.sh')], {
    cwd: missingTree,
    encoding: 'utf8',
    timeout: 30_000,
    env: missingEnv,
  })
  const missingOut = `${missingRun.stdout ?? ''}${missingRun.stderr ?? ''}`.trim()
  const missingLines = missingOut.split('\n').filter(l => l.trim().length > 0)
  check(
    'missing @typescript/native fails with one sentence telling the user to run bun install',
    (missingRun.status ?? 0) !== 0 && missingLines.length === 1 && /bun install/.test(missingOut),
    `rc=${missingRun.status} lines=${missingLines.length} out=${missingOut.slice(0, 200)}`,
  )
} finally {
  removeScratch(work)
}

if (failures > 0) {
  console.log(`FAIL prove-ts7-typecheck: ${failures} failure(s)`)
  process.exit(1)
}
console.log('PASS prove-ts7-typecheck: TypeScript 7 runner, line diagnostics, hard-zero, and bare src/* imports hold')
