#!/usr/bin/env bun
import { spawn } from 'node:child_process'
import { existsSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { handoffTurn, startFixtureApi } from '../lib/fixtureApi.ts'
import { seedFirstRun } from '../lib/firstRunSeed.ts'

const at = process.argv.indexOf('--dist')
const dist = resolve(at < 0 ? join(import.meta.dir, '../../dist/mercury.mjs') : process.argv[at + 1]!)
if (!existsSync(dist)) { console.error(`FAIL run bundle exists: ${dist}`); process.exit(1) }
const home = realpathSync(mkdtempSync(join(tmpdir(), 'run-literal-')))
seedFirstRun(home, [home])
const note = join(home, 'note.txt')
const argNote = join(home, 'arg-note.txt')
const marker = 'THE_FILE_ATTACHMENT_MARKER'
const argMarker = 'THE_ARG_ATTACHMENT_MARKER'
writeFileSync(note, marker)
writeFileSync(argNote, argMarker)
const api = await startFixtureApi([...Array.from({ length: 8 }, () => ({ kind: 'text' as const, text: 'The literal input answered.' })), ...Array.from({ length: 8 }, () => handoffTurn())])
let failures = 0
const check = (label: string, ok: boolean, detail = ''): void => { console.log(`${ok ? 'PASS' : 'FAIL'} ${label}${ok ? '' : `: ${detail} (what to change: text piped on stdin to mercury run must reach the model as literal text, with no slash command invoked and no @path expanded, while an @path or slash command in the prompt argument keeps its normal road; the evidence above gives the exit code, output and whether the file marker reached the request)`}`); if (!ok) failures++ }
async function run(prompt: string | undefined, input: string) {
  const before = api.messageRequests().length
  const child = spawn('node', [dist, 'run', ...(prompt === undefined ? [] : [prompt])], { cwd: home, env: { HOME: home, PATH: process.env.PATH, TMPDIR: tmpdir(), ...(process.env.NODE_COMPILE_CACHE ? { NODE_COMPILE_CACHE: process.env.NODE_COMPILE_CACHE } : {}), MERCURY_CONFIG_DIR: home, MERCURY_CREDENTIAL_STORE: 'file', MERCURY_LOCAL_PROBE_TARGETS: 'none', MERCURY_DAEMON_DIR: join(home, 'daemon'), ANTHROPIC_API_KEY: 'fixture-key', ANTHROPIC_BASE_URL: api.url }, stdio: ['pipe', 'pipe', 'pipe'] })
  let out = '', err = ''
  child.stdout.on('data', data => { out += data })
  child.stderr.on('data', data => { err += data })
  child.stdin.on('error', () => {})
  child.stdin.end(input)
  const timeout = setTimeout(() => child.kill('SIGKILL'), 60_000)
  const code = await new Promise<number | null>(resolve => child.on('close', resolve))
  clearTimeout(timeout)
  return { code, out, err, bodies: JSON.stringify(api.messageRequests().slice(before).map(request => request.body)) }
}
const spelled = (text: string): string => JSON.stringify(text).slice(1, -1)
const evidence = (result: Awaited<ReturnType<typeof run>>) => JSON.stringify({ code: result.code, out: result.out, err: result.err, requests: JSON.parse(result.bodies).length, expandedFile: result.bodies.includes(marker), expandedArgFile: result.bodies.includes(argMarker) })
try {
  for (const prompt of ['-', undefined] as const) {
    const input = `/help\n@${note}`
    const result = await run(prompt, input)
    check('stdin prompt text does not invoke a command or expand a path', result.code === 0 && result.out.trim() === 'The literal input answered.' && result.bodies.includes(spelled('/help')) && result.bodies.includes(spelled(note)) && !result.bodies.includes(marker), evidence(result))
  }
  const combined = await run(`summarize @${argNote}`, `@${note}`)
  check('piped context stays literal beside an argument', combined.code === 0 && combined.bodies.includes(spelled(note)) && !combined.bodies.includes(marker), evidence(combined))
  check('a path in the prompt argument still expands', combined.code === 0 && combined.bodies.includes(argMarker), evidence(combined))
  const command = await run('/help', `@${note}`)
  check('a command argument still takes its command road', command.code === 1 && command.err.includes('/help') && command.bodies === '[]', evidence(command))
} finally {
  await api.close()
  rmSync(home, { recursive: true, force: true })
}
process.exit(failures === 0 ? 0 : 1)
