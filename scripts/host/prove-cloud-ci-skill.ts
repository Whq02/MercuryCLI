import { execFileSync, spawn } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { builtDist, systemPromptOf, withFixtureRunner } from '../lib/builtProduct.ts'
import { nodeBinPath } from '../lib/nodeBin.ts'

const ROOT = resolve(import.meta.dir, '..', '..')
const dist = builtDist()
const node = nodeBinPath()

let failures = 0
const check = (label: string, ok: boolean, detail?: unknown): void => {
  if (!ok) failures++
  console.log(`  [${ok ? 'PASS' : 'FAIL'}] ${label}${ok ? '' : ` — ${JSON.stringify(detail).slice(0, 1200)}`}`)
}

const work = mkdtempSync(join(tmpdir(), 'prove-cloud-ci-skill-'))
const configDir = join(work, 'config')
const homeDir = join(work, 'home')
mkdirSync(configDir, { recursive: true })
mkdirSync(homeDir, { recursive: true })

const mkFixture = (name: string): string => {
  const dir = join(work, name)
  mkdirSync(dir, { recursive: true })
  return dir
}

const writeFixture = (dir: string, rel: string, content: string): void => {
  const abs = join(dir, rel)
  mkdirSync(join(abs, '..'), { recursive: true })
  writeFileSync(abs, content, 'utf8')
}

type CliRun = { status: number | null; stdout: string; stderr: string }

function runProfile(cwd: string, args: string[]): Promise<CliRun> {
  return new Promise(done => {
    const env: NodeJS.ProcessEnv = {
      PATH: process.env.PATH,
      HOME: homeDir,
      MERCURY_CONFIG_DIR: configDir,
      MERCURY_CREDENTIAL_STORE: 'file',
      ...(process.env.TMPDIR ? { TMPDIR: process.env.TMPDIR } : {}),
      ...(process.env.NODE_COMPILE_CACHE ? { NODE_COMPILE_CACHE: process.env.NODE_COMPILE_CACHE } : {}),
    }
    const child = spawn(node, [dist, 'cloud', 'profile', ...args], {
      cwd,
      env,
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    })
    let stdout = ''
    let stderr = ''
    child.stdout.on('data', chunk => (stdout += String(chunk)))
    child.stderr.on('data', chunk => (stderr += String(chunk)))
    child.once('close', status => done({ status, stdout, stderr }))
    child.once('error', err => done({ status: 1, stdout, stderr: String(err) }))
  })
}

type ProfileJson = {
  status: 'loaded' | 'generated' | 'stale'
  needsApproval: boolean
  path: string
  digest: string
  summary: string
  hasCommand: boolean
  sourcesRead: string[]
  changedSources: string[]
  skillText: string
  skillTokens: number
  profile: {
    version: number
    setup: string[]
    build: string[]
    command: string | null
    shards: { total: number; parallel?: number; indexBase: 0 | 1 } | null
    runtime: { kind: string; file?: string; baseImage?: string; image?: string } | null
    env: Record<string, string>
    limits: { timeoutMinutes: number | null; maxSeconds: number }
    extraChecks: string[]
    requirements: string[]
    sources: Record<string, string>
    checked: string[]
    unknown: string[]
  }
}

function parseJson<T>(run: CliRun, label: string): T | null {
  if (run.status !== 0) {
    check(`${label} exited 0`, false, run)
    return null
  }
  try {
    return JSON.parse(run.stdout) as T
  } catch (error) {
    check(`${label} returned valid JSON`, false, { error: String(error), stdout: run.stdout, stderr: run.stderr })
    return null
  }
}

try {
  const wf1 = mkFixture('wf-1based')
  writeFixture(
    wf1,
    '.github/workflows/ci.yml',
    `name: CI
on: [push, pull_request]
env:
  CI: 'true'
  API_SECRET: \${{ secrets.API_SECRET }}
jobs:
  test:
    runs-on: ubuntu-latest
    container: node:22-bookworm
    timeout-minutes: 20
    strategy:
      max-parallel: 2
      matrix:
        shard: [1, 2, 3, 4]
    steps:
      - uses: actions/checkout@v4
      - name: Install
        run: npm ci
      - name: Build
        run: npm run build
      - name: Test
        run: npx playwright test --shard=\${{ matrix.shard }}/4
`,
  )

  const wf0 = mkFixture('wf-0based')
  writeFixture(
    wf0,
    '.github/workflows/test.yaml',
    `on: pull_request
jobs:
  unit:
    runs-on: ubuntu-latest
    strategy:
      matrix:
        shard_index: [0, 1, 2]
        shard_total: [3]
    steps:
      - working-directory: web
        run: pytest --shard-id \${{ matrix.shard_index }} --num-shards \${{ matrix.shard_total }}
`,
  )

  const wfFrac = mkFixture('wf-fraction')
  writeFixture(
    wfFrac,
    '.github/workflows/ci.yml',
    `on: push
jobs:
  ci:
    runs-on: ubuntu-latest
    strategy:
      matrix:
        shard: ['1/3', '2/3', '3/3']
    steps:
      - run: vitest run --shard=\${{ matrix.shard }}
`,
  )

  const pkgRepo = mkFixture('pkg-only')
  writeFixture(pkgRepo, 'pnpm-lock.yaml', 'lockfileVersion: 9.0\n')
  writeFixture(
    pkgRepo,
    'package.json',
    JSON.stringify({
      name: 'demo',
      scripts: { build: 'tsc', test: 'vitest run', lint: 'oxlint', typecheck: 'tsc --noEmit' },
    }),
  )

  const dockerRepo = mkFixture('dockerfile-repo')
  writeFixture(dockerRepo, 'Dockerfile', 'FROM node:22-slim\nRUN npm -v\n')
  writeFixture(dockerRepo, 'package-lock.json', '{}\n')
  writeFixture(dockerRepo, 'package.json', JSON.stringify({ name: 'dock', scripts: { test: 'node --test' } }))

  const devcontainerRepo = mkFixture('devcontainer-repo')
  writeFixture(devcontainerRepo, 'Dockerfile', 'FROM node:22\n')
  writeFixture(
    devcontainerRepo,
    '.devcontainer/devcontainer.json',
    `{
  // JSONC comment
  "image": "mcr.microsoft.com/devcontainers/javascript-node:22",
}
`,
  )
  writeFixture(devcontainerRepo, 'package.json', JSON.stringify({ name: 'dc', scripts: { test: 'node --test' } }))

  const emptyRepo = mkFixture('empty-repo')
  writeFixture(emptyRepo, 'README.md', '# No CI here\n')

  const placeholderRepo = mkFixture('placeholder-repo')
  writeFixture(
    placeholderRepo,
    'package.json',
    JSON.stringify({ name: 'init', scripts: { test: 'echo "Error: no test specified" && exit 1' } }),
  )

  const bootOnlyRepo = mkFixture('bootstrap-only')
  writeFixture(
    bootOnlyRepo,
    '.github/workflows/ci.yml',
    `on: push
jobs:
  prep:
    runs-on: ubuntu-latest
    steps:
      - name: Bootstrap
        run: ./scripts/bootstrap.sh
`,
  )

  const [rWf1Raw, rWf0Raw, rWfFracRaw, rPkgRaw] = await Promise.all([
    runProfile(wf1, ['--json']),
    runProfile(wf0, ['--json']),
    runProfile(wfFrac, ['--json']),
    runProfile(pkgRepo, ['--json']),
  ])

  const rWf1 = parseJson<ProfileJson>(rWf1Raw, 'wf-1based')
  if (rWf1) {
    check('wf-1based: generated and needs approval before save', rWf1.status === 'generated' && rWf1.needsApproval === true && !existsSync(rWf1.path), rWf1)
    check('wf-1based: maps 1-based shard matrix onto CI_SHARD_INDEX + 1 / CI_SHARD_TOTAL', rWf1.profile.command === 'npx playwright test --shard=$((CI_SHARD_INDEX + 1))/$CI_SHARD_TOTAL', rWf1.profile.command)
    check('wf-1based: captures setup, build, 4 shards, parallel 2, container image, 20m limit', rWf1.profile.setup[0] === 'npm ci' && rWf1.profile.build[0] === 'npm run build' && rWf1.profile.shards?.total === 4 && rWf1.profile.shards?.parallel === 2 && rWf1.profile.shards?.indexBase === 1 && rWf1.profile.runtime?.kind === 'image' && rWf1.profile.runtime?.image === 'node:22-bookworm' && rWf1.profile.limits.maxSeconds === 1200, rWf1.profile)
    check('wf-1based: keeps literal env and omits secrets with unknown note', rWf1.profile.env['CI'] === 'true' && !('API_SECRET' in rWf1.profile.env) && rWf1.profile.unknown.some(u => u.includes('API_SECRET')), { env: rWf1.profile.env, unknown: rWf1.profile.unknown })
    const shBin = Bun.which('sh')
    if (shBin) {
      const evalShard = execFileSync(shBin, ['-ec', 'printf %s "--shard=$((CI_SHARD_INDEX + 1))/$CI_SHARD_TOTAL"'], {
        env: { ...process.env, CI_SHARD_INDEX: '2', CI_SHARD_TOTAL: '4' },
        encoding: 'utf8',
      })
      check('wf-1based: mapped shell expression evaluates shard 2 of 4 to 3/4', evalShard === '--shard=3/4', evalShard)
    }
  }

  const rWf0 = parseJson<ProfileJson>(rWf0Raw, 'wf-0based')
  if (rWf0) {
    check('wf-0based: maps 0-based matrix directly and honours working-directory', rWf0.profile.command === "(cd 'web' && pytest --shard-id $CI_SHARD_INDEX --num-shards $CI_SHARD_TOTAL)" && rWf0.profile.shards?.indexBase === 0 && rWf0.profile.shards?.total === 3, rWf0.profile)
  }

  const rWfFrac = parseJson<ProfileJson>(rWfFracRaw, 'wf-fraction')
  if (rWfFrac) {
    check('wf-fraction: maps fraction matrix onto $((CI_SHARD_INDEX + 1))/$CI_SHARD_TOTAL', rWfFrac.profile.command === 'vitest run --shard=$((CI_SHARD_INDEX + 1))/$CI_SHARD_TOTAL' && rWfFrac.profile.shards?.total === 3 && rWfFrac.profile.shards?.indexBase === 1, rWfFrac.profile)
  }

  const rPkg = parseJson<ProfileJson>(rPkgRaw, 'pkg-only')
  if (rPkg) {
    check('pkg-only: derives pnpm install, build, test, extraChecks, bare-ssh, and no shards', rPkg.hasCommand && rPkg.profile.setup[0] === 'pnpm install --frozen-lockfile' && rPkg.profile.build[0] === 'pnpm run build' && rPkg.profile.command === 'pnpm run test' && rPkg.profile.shards === null && rPkg.profile.runtime?.kind === 'bare-ssh' && rPkg.profile.extraChecks.includes('pnpm run typecheck') && rPkg.profile.extraChecks.includes('pnpm run lint'), rPkg.profile)
  }

  const [rDockerRaw, rDevRaw, rEmptyRaw, rPlaceholderRaw] = await Promise.all([
    runProfile(dockerRepo, ['--json']),
    runProfile(devcontainerRepo, ['--json']),
    runProfile(emptyRepo, ['--json']),
    runProfile(placeholderRepo, ['--json']),
  ])

  const rDocker = parseJson<ProfileJson>(rDockerRaw, 'dockerfile-repo')
  if (rDocker) {
    check('dockerfile-repo: detects Dockerfile runtime and baseImage', rDocker.profile.runtime?.kind === 'dockerfile' && rDocker.profile.runtime?.baseImage === 'node:22-slim' && rDocker.profile.command === 'npm run test' && rDocker.sourcesRead.includes('Dockerfile'), rDocker)
  }

  const rDev = parseJson<ProfileJson>(rDevRaw, 'devcontainer-repo')
  if (rDev) {
    check('devcontainer-repo: devcontainer JSONC overrides Dockerfile', rDev.profile.runtime?.kind === 'devcontainer' && rDev.profile.runtime?.image === 'mcr.microsoft.com/devcontainers/javascript-node:22', rDev.profile.runtime)
  }

  const rEmpty = parseJson<ProfileJson>(rEmptyRaw, 'empty-repo')
  if (rEmpty) {
    check('empty-repo: invents no command and states what it checked', rEmpty.hasCommand === false && rEmpty.profile.command === null && rEmpty.profile.checked.length > 0 && rEmpty.profile.unknown.some(u => u.includes('no command was invented')), rEmpty)
  }

  const rPlaceholder = parseJson<ProfileJson>(rPlaceholderRaw, 'placeholder-repo')
  if (rPlaceholder) {
    check('placeholder-repo: ignores npm default no-test-specified placeholder', rPlaceholder.hasCommand === false && rPlaceholder.profile.command === null, rPlaceholder)
  }

  const [rMercuryRaw, rBootRaw, savedWf1Raw] = await Promise.all([
    runProfile(ROOT, ['--json']),
    runProfile(bootOnlyRepo, ['--json']),
    runProfile(wf1, ['--save', '--json']),
  ])

  const rMercury = parseJson<ProfileJson>(rMercuryRaw, 'mercury-repo')
  if (rMercury) {
    check('mercury: reads .github/workflows/ci.yml install, build, and 4-shard test command', rMercury.sourcesRead.includes('.github/workflows/ci.yml') && rMercury.profile.setup.includes('bun install --frozen-lockfile') && rMercury.profile.setup.includes('bun run scripts/vendor/fetch-node.ts') && rMercury.profile.build.length === 1 && rMercury.profile.build[0] === 'bun run build' && rMercury.profile.command === 'bash scripts/test.sh -j 2 --limit 30 --shard $((CI_SHARD_INDEX + 1))/$CI_SHARD_TOTAL' && rMercury.profile.shards?.total === 4 && rMercury.profile.shards?.indexBase === 1 && rMercury.profile.limits.timeoutMinutes === 30 && rMercury.profile.limits.maxSeconds === 1800, rMercury.profile)
    check('mercury: loaded skill text is compact (<= 90 tokens) and names bare mercury cloud ci', rMercury.skillTokens <= 90 && rMercury.skillText.includes('mercury cloud ci') && rMercury.skillText.includes('run_in_background'), { tokens: rMercury.skillTokens, text: rMercury.skillText })
  }

  const rBoot = parseJson<ProfileJson>(rBootRaw, 'bootstrap-only')
  if (rBoot) {
    check('bootstrap-only: named setup step is not promoted to CI command', rBoot.hasCommand === false && rBoot.profile.command === null, rBoot)
  }

  const savedWf1 = parseJson<ProfileJson>(savedWf1Raw, 'wf-1based-save')
  const loadedWf1 = parseJson<ProfileJson>(await runProfile(wf1, ['--json']), 'wf-1based-load')
  if (savedWf1 && loadedWf1) {
    check('save + reload: second run loads without approval and keeps identical digest', loadedWf1.status === 'loaded' && loadedWf1.needsApproval === false && loadedWf1.digest === savedWf1.digest, { saved: savedWf1.digest, loaded: loadedWf1.digest, status: loadedWf1.status })
    const customCmd = 'npx playwright test --workers=2 --shard=$((CI_SHARD_INDEX + 1))/$CI_SHARD_TOTAL'
    writeFileSync(savedWf1.path, JSON.stringify({ ...loadedWf1.profile, command: customCmd }, null, 2) + '\n', 'utf8')
    const editedWf1 = parseJson<ProfileJson>(await runProfile(wf1, ['--json']), 'wf-1based-edited')
    check('owner edit: preserved on next load without regenerating', editedWf1?.status === 'loaded' && editedWf1.needsApproval === false && editedWf1.profile.command === customCmd && editedWf1.digest !== savedWf1.digest, editedWf1)
    writeFixture(wf1, '.github/workflows/ci.yml', readFileSync(join(wf1, '.github/workflows/ci.yml'), 'utf8').replace('[1, 2, 3, 4]', '[1, 2, 3, 4, 5, 6]').replace('/4', '/6'))
    const staleWf1 = parseJson<ProfileJson>(await runProfile(wf1, ['--json']), 'wf-1based-stale')
    const onDiskAfterStale = JSON.parse(readFileSync(savedWf1.path, 'utf8')) as { command: string }
    check('source change: marks stale, needs approval, lists changed file, leaves saved file untouched until --save', staleWf1?.status === 'stale' && staleWf1.needsApproval === true && staleWf1.changedSources.includes('.github/workflows/ci.yml') && staleWf1.profile.shards?.total === 6 && onDiskAfterStale.command === customCmd, { staleWf1, onDiskAfterStale })
    writeFileSync(savedWf1.path, '{corrupt json', 'utf8')
    const invalidRun = await runProfile(wf1, ['--json'])
    const regenRun = await runProfile(wf1, ['--regenerate', '--save', '--json'])
    check('broken saved file: refuses on normal load naming cloud-ci.json', invalidRun.status === 1 && invalidRun.stdout.includes('cloud-ci.json'), invalidRun)
    const regen = parseJson<ProfileJson>(regenRun, 'wf-1based-regenerate')
    check('broken saved file: --regenerate --save recovers cleanly', regen?.status === 'stale' && regen.profile.shards?.total === 6, regen)
  }

  const zeroTokRepo = mkFixture('zero-tok-repo')
  writeFixture(
    zeroTokRepo,
    '.github/workflows/ci.yml',
    `on: push\njobs:\n  test:\n    runs-on: ubuntu-latest\n    steps:\n      - run: echo CANARY_CLOUD_CI_CMD_999\n`,
  )
  const savedZero = parseJson<ProfileJson>(await runProfile(zeroTokRepo, ['--save', '--json']), 'zero-tok-save')
  if (savedZero) {
    const prompt = await withFixtureRunner(
      [{ kind: 'text', text: 'ok' }],
      async (runner, api) => {
        await runner.prompt('hi')
        await runner.waitFor('turn ends', row => row.type === 'outcome')
        return systemPromptOf(api)
      },
      { cwd: zeroTokRepo },
    )
    check('normal session without /cloud pays 0 tokens for saved .mercury/cloud-ci.json', !prompt.includes('CANARY_CLOUD_CI_CMD_999') && !prompt.includes('cloud-ci.json'), { hasCanary: prompt.includes('CANARY_CLOUD_CI_CMD_999'), hasPath: prompt.includes('cloud-ci.json') })
  }
} finally {
  rmSync(work, { recursive: true, force: true })
}

if (failures > 0) {
  console.error(`FAIL prove-cloud-ci-skill: ${failures} check(s) failed`)
  process.exit(1)
}
console.log('PASS prove-cloud-ci-skill')
