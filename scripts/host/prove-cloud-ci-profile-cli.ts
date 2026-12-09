#!/usr/bin/env bun
import { execFileSync, spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { builtDist } from '../lib/builtProduct.ts'
import { nodeBinPath } from '../lib/nodeBin.ts'

const dist = builtDist()
const node = nodeBinPath()
let failures = 0
const check = (label: string, ok: boolean, detail?: unknown): void => {
  if (!ok) failures++
  console.log(`  [${ok ? 'PASS' : 'FAIL'}] ${label}${ok ? '' : ` — ${JSON.stringify(detail).slice(0, 600)}`}`)
}

const work = mkdtempSync(join(tmpdir(), 'prove-cloud-ci-profile-cli-'))
const configDir = join(work, 'config')
const repo = join(work, 'repo')
mkdirSync(configDir, { recursive: true })
mkdirSync(repo, { recursive: true })
writeFileSync(join(configDir, 'settings.json'), JSON.stringify({ cloudRunners: { mode: 'auto' } }))
execFileSync('git', ['init', '-q'], { cwd: repo })
execFileSync('git', ['config', 'user.email', 'ci@mercury.invalid'], { cwd: repo })
execFileSync('git', ['config', 'user.name', 'ci'], { cwd: repo })
writeFileSync(join(repo, 'README.md'), '# fixture\n')
execFileSync('git', ['add', 'README.md'], { cwd: repo })
execFileSync('git', ['commit', '-q', '-m', 'init'], { cwd: repo })

const runCloud = (args: string[]) =>
  spawnSync(node, [dist, 'cloud', ...args], {
    cwd: repo,
    encoding: 'utf8',
    env: {
      PATH: process.env.PATH,
      HOME: work,
      MERCURY_CONFIG_DIR: configDir,
      MERCURY_CREDENTIAL_STORE: 'file',
      MERCURY_LOCAL_PROBE_TARGETS: 'none',
      ...(process.env.TMPDIR ? { TMPDIR: process.env.TMPDIR } : {}),
    },
    timeout: 30_000,
  })

try {
  const noProfile = runCloud(['ci', '--target', 'box:missing-box'])
  check('without -- and without .mercury/cloud-ci.json: refuses naming .mercury/cloud-ci.json', noProfile.status === 1 && /cloud-ci\.json/.test(noProfile.stdout + noProfile.stderr), { status: noProfile.status, out: noProfile.stdout, err: noProfile.stderr })

  mkdirSync(join(repo, '.mercury'), { recursive: true })
  writeFileSync(
    join(repo, '.mercury', 'cloud-ci.json'),
    JSON.stringify({
      version: 1,
      setup: ['echo setup-ok'],
      build: ['echo build-ok'],
      command: 'echo test-ok',
      shards: null,
      runtime: { kind: 'bare-ssh' },
      env: { CI: '1' },
      limits: { timeoutMinutes: 10, maxSeconds: 600 },
      extraChecks: [],
      requirements: [],
      sources: {},
      checked: [],
      unknown: [],
    }),
  )
  const withProfile = runCloud(['ci', '--target', 'box:missing-box'])
  const combined = withProfile.stdout + withProfile.stderr
  check('with .mercury/cloud-ci.json and no --: composes from the profile and reaches target validation', withProfile.status === 1 && /missing-box|No computer is saved/i.test(combined) && !/No saved CI profile/.test(combined), { status: withProfile.status, out: combined })
} finally {
  rmSync(work, { recursive: true, force: true })
}

console.log(failures === 0 ? '\nprove-cloud-ci-profile-cli: green' : `\nprove-cloud-ci-profile-cli: ${failures} FAILURE(S)`)
process.exit(failures === 0 ? 0 : 1)
