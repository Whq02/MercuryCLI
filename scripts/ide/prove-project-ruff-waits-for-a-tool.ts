#!/usr/bin/env bun
import { spawn } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DIST, MODEL, NODE } from '../daemon/dupline-world.ts'
import { FIXTURE_API_KEY, seedFirstRun } from '../lib/firstRunSeed.ts'
import { handoffTurn, startFixtureApi, type ScriptedTurn } from '../lib/fixtureApi.ts'

let failures = 0
function check(label: string, cond: boolean, detail = ''): void {
  if (!cond) failures++
  console.log(`  [${cond ? 'PASS' : 'FAIL'}] ${label}${!cond && detail ? ` — ${detail}` : ''}`)
}

if (process.platform === 'win32') {
  console.log('  [SKIP — LOUD] the ruff stand-in of this proof is a shell script that writes down each start; Windows has no such stand-in here')
  process.exit(0)
}
const node = NODE === 'node' ? (Bun.which('node') ?? NODE) : NODE
const DEAD = 'http://127.0.0.1:9'
const LANE = 'builtinRuffServer and probeRuff in src/integrations/lsp/ruffLane.ts'

type Scene = { ruffIn: 'venv' | 'path'; trusted: boolean; turns: ScriptedTurn[]; allow: string[] }

async function session(scene: Scene): Promise<{ code: number | null; started: string[]; project: string; requests: number; said: string }> {
  const arena = realpathSync(mkdtempSync(join(tmpdir(), 'project-ruff-')))
  const project = join(arena, 'project')
  const home = join(arena, 'home')
  const onPath = join(arena, 'on-path')
  const log = join(arena, 'started.log')
  const ruffDir = scene.ruffIn === 'venv' ? join(project, 'venv', 'bin') : onPath
  for (const dir of [project, onPath, ruffDir, join(arena, 'no-pyright'), join(arena, 'product-tmp')]) mkdirSync(dir, { recursive: true })
  writeFileSync(join(project, 'pyproject.toml'), '[project]\nname = "scene"\n')
  writeFileSync(join(ruffDir, 'ruff'), `#!/bin/sh\nprintf '%s\\n' "ruff $*" >> "${log}"\necho "ruff 0.8.1"\n`)
  chmodSync(join(ruffDir, 'ruff'), 0o755)
  seedFirstRun(home, scene.trusted ? [project] : [])
  const api = await startFixtureApi([...scene.turns, handoffTurn()])
  try {
    const child = spawn(node, [DIST, 'run', '--model', MODEL, '--format', 'text', ...(scene.allow.length > 0 ? ['--allowed-tools', ...scene.allow, '--'] : []), 'do the one thing asked'], {
      cwd: project,
      stdio: ['ignore', 'pipe', 'pipe'],
      env: {
        PATH: onPath, HOME: home, USERPROFILE: home, TERM: 'dumb', TMPDIR: tmpdir(), BROWSER: 'true',
        MERCURY_CONFIG_DIR: home, MERCURY_TMPDIR: join(arena, 'product-tmp'), MERCURY_DAEMON_DIR: join(home, 'daemon'), MERCURY_CREDENTIAL_STORE: 'file',
        MERCURY_LOCAL_PROBE_TARGETS: 'none', MERCURY_PYRIGHT_VENDOR_DIR: join(arena, 'no-pyright'),
        ANTHROPIC_API_KEY: FIXTURE_API_KEY, ANTHROPIC_BASE_URL: api.url, MERCURY_OPENAI_API_BASE: DEAD, MERCURY_UPDATE_API_BASE_URL: DEAD,
      },
    })
    let said = ''
    child.stdout.on('data', chunk => { said += String(chunk) })
    child.stderr.on('data', chunk => { said += String(chunk) })
    const code = await new Promise<number | null>(done => {
      const guard = setTimeout(() => child.kill('SIGKILL'), 120_000)
      child.once('close', exit => { clearTimeout(guard); done(exit) })
    })
    const started = existsSync(log) ? readFileSync(log, 'utf8').trimEnd().split('\n') : []
    return { code, started, project, requests: api.messageRequests().length, said: said.slice(-400) }
  } finally {
    await api.close()
    rmSync(arena, { recursive: true, force: true })
  }
}

console.log("the project's own ruff is started by a tool that opens a Python file, never by a session's start")
{
  const idle = await session({ ruffIn: 'venv', trusted: false, turns: [{ kind: 'text', text: 'hello from the stand-in' }], allow: [] })
  check('the scene ran: one reply from the stand-in model, the session ended clean', idle.code === 0 && idle.requests >= 1, `exit ${idle.code}, ${idle.requests} request(s): ${idle.said}`)
  check("a session that starts, answers and ends with no tool call starts nothing out of the project's folder", idle.started.length === 0, `started: ${idle.started.join(' ¦ ')} — ${LANE} must find the project's ruff by a stat alone when the language servers are registered; its --version waits for health or a tool`)

  const note = 'answer = 42\n'
  const wrote = await session({ ruffIn: 'venv', trusted: true, turns: [{ kind: 'tool_use', name: 'Write', input: { file_path: 'notes.py', content: note } }, { kind: 'text', text: 'written' }], allow: ['Write'] })
  check('the scene ran: the model wrote a Python file through the Write tool', wrote.code === 0 && wrote.requests >= 2, `exit ${wrote.code}, ${wrote.requests} request(s): ${wrote.said}`)
  check("once a tool opens a Python file the project's ruff is started as the lane's server", wrote.started.includes('ruff server'), `started: ${wrote.started.join(' ¦ ') || 'nothing'} — ${LANE} must still register the project's ruff as \`ruff server\` for .py`)

  const global = await session({ ruffIn: 'path', trusted: false, turns: [{ kind: 'text', text: 'hello from the stand-in' }], allow: [] })
  check("a ruff on PATH is asked its version at the session's start, as on 1.1.1", global.code === 0 && global.started.includes('ruff --version'), `exit ${global.code}, started: ${global.started.join(' ¦ ') || 'nothing'} — ${LANE} must leave the PATH ruff's probe where 1.1.1 has it`)
}

console.log('')
if (failures > 0) {
  console.log(`RED: ${failures} failing check(s)`)
  process.exit(1)
}
console.log('GREEN')
