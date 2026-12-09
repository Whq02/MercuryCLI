#!/usr/bin/env bun
import { execFileSync, spawn } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { startFixtureApi, type ScriptedTurn } from '../lib/fixtureApi.ts'
import { seedFirstRun } from '../lib/firstRunSeed.ts'

const at = process.argv.indexOf('--dist')
const dist = resolve(at < 0 ? join(import.meta.dir, '../../dist/mercury.mjs') : process.argv[at + 1]!)
if (!existsSync(dist)) { console.error(`FAIL run bundle exists: ${dist}`); process.exit(1) }
let failures = 0
const check = (label: string, ok: boolean, detail = ''): void => { console.log(`${ok ? 'PASS' : 'FAIL'} ${label}${ok ? '' : `: ${detail}`}`); if (!ok) failures++ }

const root = realpathSync(mkdtempSync(join(tmpdir(), 'sovereign-config-')))
const home = join(root, 'home'), project = join(root, 'project')
mkdirSync(home)
mkdirSync(project)
execFileSync('git', ['init', '-q'], { cwd: project })
seedFirstRun(home, [project])
const callOf = (path: string): string => `toolu_${path.replace(/\W/g, '_')}`
const write = (path: string): ScriptedTurn => ({ kind: 'tool_use', id: callOf(path), name: 'Write', input: { file_path: join(project, path), content: '{}\n' } })
const guarded = ['.mercury/mcp.json', '.mercury/hooks/guard.mjs', '.mercury/launch.json', 'tools/.git/config']
const api = await startFixtureApi([write('.mercury/SESSION_STATE.md'), write('tools/notes.md'), ...guarded.map(write), { kind: 'text', text: 'written' }])
const transcripts = (dir: string): string[] => existsSync(dir) ? readdirSync(dir).flatMap(name => statSync(join(dir, name)).isDirectory() ? transcripts(join(dir, name)) : name.endsWith('.jsonl') ? [readFileSync(join(dir, name), 'utf8')] : []) : []
try {
  const code = await new Promise<number | null>(done => {
    const child = spawn('node', [dist, 'run', '--mode', 'sovereign', 'write the files'], { cwd: project, env: { HOME: home, PATH: process.env.PATH ?? '', TMPDIR: tmpdir(), MERCURY_CONFIG_DIR: home, MERCURY_DAEMON_DIR: join(home, 'daemon'), MERCURY_CREDENTIAL_STORE: 'file', MERCURY_LOCAL_PROBE_TARGETS: 'none', ANTHROPIC_API_KEY: 'fixture-key', ANTHROPIC_BASE_URL: api.url }, stdio: 'ignore' })
    const timer = setTimeout(() => child.kill('SIGKILL'), 60_000)
    child.on('close', status => { clearTimeout(timer); done(status) })
  })
  type SessionRow = { payload?: { attachmentType?: string; fields?: { toolUseID?: string } } }
  const bypassed = transcripts(join(home, 'projects')).join('\n').split('\n').filter(line => line.includes('"bypassed_ask"')).map(line => JSON.parse(line) as SessionRow).filter(row => row.payload?.attachmentType === 'bypassed_ask').map(row => row.payload?.fields?.toolUseID)
  check('the sovereign run writes every file', code === 0 && guarded.every(path => existsSync(join(project, path))), String(code))
  for (const path of guarded) {
    check(`writing ${path} into a folder the session made is recorded as an ask sovereign mode passed over`, bypassed.includes(callOf(path)), `${bypassed.length} rows`)
  }
  check('an ordinary file in that folder is not', !bypassed.includes(callOf('tools/notes.md')), '')
} finally {
  await api.close()
  rmSync(root, { recursive: true, force: true })
}
process.exit(failures === 0 ? 0 : 1)
