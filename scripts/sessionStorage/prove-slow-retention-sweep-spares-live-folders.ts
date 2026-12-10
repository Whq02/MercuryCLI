#!/usr/bin/env bun
import { execFileSync, spawn } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, realpathSync, utimesSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { startFixtureApi } from '../lib/fixtureApi.ts'
import { seedFirstRun } from '../lib/firstRunSeed.ts'
import { nodeBinPath } from '../lib/nodeBin.ts'
import { removeScratch } from '../lib/removeScratch.ts'

const dist = resolve(join(import.meta.dir, '../../dist/mercury.mjs'))
if (!existsSync(dist)) {
  console.error(`FAIL run bundle exists: ${dist}`)
  process.exit(1)
}
let failures = 0
const check = (label: string, ok: boolean, detail = ''): void => {
  console.log(`${ok ? 'PASS' : 'FAIL'} ${label}${ok ? '' : `: ${detail}`}`)
  if (!ok) failures++
}

const root = realpathSync(mkdtempSync(join(tmpdir(), 'retention-live-')))
const home = join(root, 'home'), repo = join(root, 'repo')
mkdirSync(home)
mkdirSync(repo)
execFileSync('git', ['init', '-q'], { cwd: repo })
seedFirstRun(home, [repo])
const project = join(home, 'projects', 'C--planted-project')
const live = join(project, '11111111-1111-4111-8111-111111111111', 'tool-results')
const old = join(project, '22222222-2222-4222-8222-222222222222', 'tool-results')
mkdirSync(live, { recursive: true })
mkdirSync(old, { recursive: true })
const longAgo = new Date(Date.now() - 400 * 86_400_000)
utimesSync(old, longAgo, longAgo)
utimesSync(dirname(old), longAgo, longAgo)

try {
  const api = await startFixtureApi([{ kind: 'paced', deltas: ['a slow ', 'answer ', 'that keeps ', 'the run ', 'open past ', 'its housekeeping'], gapMs: 2500 }])
  const code = await new Promise<number | null>(done => {
    const child = spawn(nodeBinPath(), [dist, 'run', 'answer slowly'], { cwd: repo, stdio: 'ignore', env: { HOME: home, USERPROFILE: home, PATH: process.env.PATH ?? '', TMPDIR: tmpdir(), MERCURY_CONFIG_DIR: home, MERCURY_DAEMON_DIR: join(home, 'daemon'), MERCURY_CREDENTIAL_STORE: 'file', MERCURY_LOCAL_PROBE_TARGETS: 'none', ANTHROPIC_API_KEY: 'k', ANTHROPIC_BASE_URL: api.url } })
    const timer = setTimeout(() => child.kill('SIGKILL'), 120_000)
    child.on('close', exit => { clearTimeout(timer); done(exit) })
  })
  await api.close()
  check('a run that stays open past its housekeeping start ends', code === 0, `rc=${code}`)
  check("the retention sweep spares the empty tool-results folder a live session has just made, so the session's first saved result has somewhere to go", existsSync(live), live)
  check('…and still removes an empty session folder older than the retention window', !existsSync(dirname(old)), dirname(old))
} finally {
  removeScratch(root)
}
process.exit(failures === 0 ? 0 : 1)
