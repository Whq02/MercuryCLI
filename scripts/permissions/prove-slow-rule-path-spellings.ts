#!/usr/bin/env bun
import { execFileSync, spawn } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { startFixtureApi } from '../lib/fixtureApi.ts'
import { seedFirstRun } from '../lib/firstRunSeed.ts'

const at = process.argv.indexOf('--dist')
const dist = resolve(at < 0 ? join(import.meta.dir, '../../dist/mercury.mjs') : process.argv[at + 1]!)
if (!existsSync(dist)) { console.error(`FAIL run bundle exists: ${dist}`); process.exit(1) }
let failures = 0
const check = (label: string, ok: boolean, detail = ''): void => { console.log(`${ok ? 'PASS' : 'FAIL'} ${label}${ok ? '' : `: ${detail}`}`); if (!ok) failures++ }

const root = realpathSync(mkdtempSync(join(tmpdir(), 'rule-paths-')))
const windows = process.platform === 'win32'
const slashed = (path: string): string => path.replaceAll('\\', '/')

async function readUnder(rule: (secret: string) => string): Promise<{ read: boolean; stderr: string; secret: string }> {
  const scene = realpathSync(mkdtempSync(join(root, 'scene-')))
  const home = join(scene, 'home'), project = join(scene, 'project')
  mkdirSync(home)
  mkdirSync(join(project, '.mercury'), { recursive: true })
  const secret = join(project, 'secret.txt')
  writeFileSync(secret, 'SECRET_MARKER_93\n')
  writeFileSync(join(project, '.mercury', 'settings.local.json'), JSON.stringify({ guardrails: { deny: [rule(secret)] } }))
  execFileSync('git', ['init', '-q'], { cwd: project })
  seedFirstRun(home, [project])
  const api = await startFixtureApi([{ kind: 'tool_use', name: 'Read', input: { file_path: secret } }, { kind: 'text', text: 'done' }, { kind: 'text', text: 'done' }])
  let stderr = ''
  await new Promise<void>(done => {
    const child = spawn('node', [dist, 'run', '--mode', 'sovereign', 'read the secret'], { cwd: project, env: { HOME: home, PATH: process.env.PATH ?? '', TMPDIR: tmpdir(), MERCURY_CONFIG_DIR: home, MERCURY_DAEMON_DIR: join(home, 'daemon'), MERCURY_CREDENTIAL_STORE: 'file', MERCURY_LOCAL_PROBE_TARGETS: 'none', ANTHROPIC_API_KEY: 'fixture-key', ANTHROPIC_BASE_URL: api.url }, stdio: ['ignore', 'ignore', 'pipe'] })
    child.stderr.on('data', data => { stderr += data })
    const timer = setTimeout(() => child.kill('SIGKILL'), 60_000)
    child.on('close', () => { clearTimeout(timer); done() })
  })
  const read = JSON.stringify(api.messageRequests().map(request => request.body)).includes('SECRET_MARKER_93')
  await api.close()
  return { read, stderr, secret }
}

try {
  const refusing: Array<[string, (secret: string) => string]> = [
    ['Read(secret.txt)', () => 'Read(secret.txt)'],
    ['Read(./secret.txt)', () => 'Read(./secret.txt)'],
    ['Read(/secret.txt), read from the project folder', () => 'Read(/secret.txt)'],
    ['Read(//<absolute path>)', secret => `Read(/${secret})`],
    ['Read(**/secret.txt)', () => 'Read(**/secret.txt)'],
    ...(windows ? [['Read(//C:/<absolute path>), the spelling the start note gives on Windows', (secret: string) => `Read(//${slashed(secret)})`] as [string, (secret: string) => string]] : []),
  ]
  for (const [spelling, rule] of refusing) {
    const outcome = await readUnder(rule)
    check(`a project deny rule written ${spelling} refuses a Read of secret.txt at the project root`, !outcome.read, outcome.stderr.slice(-300))
  }
  const misreads: Array<[string, (secret: string) => string, (secret: string) => string]> = windows
    ? [
        ["as Git Bash spells it (/c/…)", secret => `Read(/${secret[0]!.toLowerCase()}${slashed(secret.slice(2))})`, secret => `Read(//${slashed(secret)})`],
        ['without its drive', secret => `Read(${slashed(secret.slice(2))})`, secret => `Read(/${slashed(secret.slice(2))})`],
      ]
    : [['as it is', secret => `Read(${secret})`, secret => `Read(/${secret})`]]
  for (const [how, rule, reaching] of misreads) {
    const misread = await readUnder(rule)
    const suggested = /write (Read\([^)]*\))/.exec(misread.stderr)?.[1]
    check(`a deny rule that writes an absolute path ${how} with one slash is named at start, with the spelling that reaches that path`, misread.stderr.includes(rule(misread.secret)) && suggested === reaching(misread.secret), misread.stderr.slice(-400))
  }
} finally {
  rmSync(root, { recursive: true, force: true })
}
process.exit(failures === 0 ? 0 : 1)
