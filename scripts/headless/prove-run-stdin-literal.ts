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
let failures = 0
const MARK = '\uFEFF'
const WORDS = 'THE_PIPED_WORDS_AFTER_THE_MARK'
const LITERAL = 'text piped on stdin to mercury run must reach the model as literal text, with no slash command invoked and no @path expanded, while an @path or slash command in the prompt argument keeps its normal road; the evidence above gives the exit code, output and whether the file marker reached the request'
const READER = 'a byte-order mark at the head of piped text is not part of it: stripBOM where the text is read, readStdinWithPeek in src/boot/main/runPrompt.ts and extensionApiCli in src/commands/verbs/extensionApi.ts'
const claim = (change: string) => (label: string, ok: boolean, detail = ''): void => { console.log(`${ok ? 'PASS' : 'FAIL'} ${label}${ok ? '' : `: ${detail} (what to change: ${change})`}`); if (!ok) failures++ }
async function piped(args: string[], input: string, apiUrl: string) {
  const child = spawn('node', [dist, ...args], { cwd: home, env: { HOME: home, PATH: process.env.PATH, TMPDIR: tmpdir(), ...(process.env.NODE_COMPILE_CACHE ? { NODE_COMPILE_CACHE: process.env.NODE_COMPILE_CACHE } : {}), MERCURY_CONFIG_DIR: home, MERCURY_CREDENTIAL_STORE: 'file', MERCURY_LOCAL_PROBE_TARGETS: 'none', MERCURY_DAEMON_DIR: join(home, 'daemon'), ANTHROPIC_API_KEY: 'fixture-key', ANTHROPIC_BASE_URL: apiUrl }, stdio: ['pipe', 'pipe', 'pipe'] })
  let out = '', err = ''
  child.stdout.on('data', data => { out += data })
  child.stderr.on('data', data => { err += data })
  child.stdin.on('error', () => {})
  child.stdin.end(input)
  const timeout = setTimeout(() => child.kill('SIGKILL'), 60_000)
  const code = await new Promise<number | null>(resolve => child.on('close', resolve))
  clearTimeout(timeout)
  return { code, out, err }
}
async function run(prompt: string | undefined, input: string) {
  const api = await startFixtureApi([{ kind: 'text' as const, text: 'The literal input answered.' }, handoffTurn()])
  try {
    const ran = await piped(['run', ...(prompt === undefined ? [] : [prompt])], input, api.url)
    return { ...ran, bodies: JSON.stringify(api.messageRequests().map(request => request.body)) }
  } finally {
    await api.close()
  }
}
const spelled = (text: string): string => JSON.stringify(text).slice(1, -1)
const evidence = (result: Awaited<ReturnType<typeof run>>) => JSON.stringify({ code: result.code, out: result.out, err: result.err, requests: JSON.parse(result.bodies).length, expandedFile: result.bodies.includes(marker), expandedArgFile: result.bodies.includes(argMarker) })
try {
  const check = claim(LITERAL)
  const literalInput = `/help\n@${note}`
  const [dash, bare, combined, command] = await Promise.all([
    run('-', literalInput),
    run(undefined, literalInput),
    run(`summarize @${argNote}`, `@${note}`),
    run('/help', `@${note}`),
  ])
  for (const result of [dash, bare]) {
    check('stdin prompt text does not invoke a command or expand a path', result.code === 0 && result.out.trim() === 'The literal input answered.' && result.bodies.includes(spelled('/help')) && result.bodies.includes(spelled(note)) && !result.bodies.includes(marker), evidence(result))
  }
  check('piped context stays literal beside an argument', combined.code === 0 && combined.bodies.includes(spelled(note)) && !combined.bodies.includes(marker), evidence(combined))
  check('a path in the prompt argument still expands', combined.code === 0 && combined.bodies.includes(argMarker), evidence(combined))
  check('a command argument still takes its command road', command.code === 1 && command.err.includes('/help') && command.bodies === '[]', evidence(command))
  {
    const check = claim(READER)
    for (const [how, prompt] of [['as the whole prompt', undefined], ['named by -', '-'], ['beside a prompt argument', 'answer about this:']] as const) {
      const marked = await run(prompt, `${MARK}${WORDS}\n`)
      check(`piped text with a leading mark, ${how}: the model is sent the words`, marked.code === 0 && marked.bodies.includes(WORDS), `exit ${marked.code} ${marked.err.slice(0, 300)}`)
      check(`piped text with a leading mark, ${how}: the model is not sent the mark`, marked.code === 0 && !marked.bodies.includes(MARK) && !marked.bodies.includes('\\ufeff'), `the request carries U+FEFF before ${WORDS}`)
    }
    const inner = await run(undefined, `first ${MARK}second ${WORDS}\n`)
    check('a mark that is not at the head stays where the person put it', inner.code === 0 && (inner.bodies.includes(`first ${MARK}second`) || inner.bodies.includes('first \\ufeffsecond')), `exit ${inner.code} ${inner.err.slice(0, 300)}`)
    const request = JSON.stringify({ version: 1, op: 'redact', value: WORDS })
    const answered = await piped(['extension-api', '--json'], `${MARK}${request}`, 'http://127.0.0.1:9')
    let answer: { ok?: boolean; result?: { value?: unknown }; error?: string } = {}
    try {
      answer = JSON.parse(answered.out)
    } catch {
      answer = { error: answered.out.slice(0, 200) }
    }
    check('extension-api reads a request that begins with a mark', answered.code === 0 && answer.ok === true && answer.result?.value === WORDS, `exit ${answered.code} ${JSON.stringify(answer).slice(0, 300)}`)
  }
} finally {
  rmSync(home, { recursive: true, force: true })
}
process.exit(failures === 0 ? 0 : 1)
