#!/usr/bin/env bun
import { spawn } from 'node:child_process'
import { existsSync, mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { handoffTurn, startFixtureApi } from '../lib/fixtureApi.ts'
import { FIXTURE_API_KEY, seedFirstRun } from '../lib/firstRunSeed.ts'
import { nodeBinPath } from '../lib/nodeBin.ts'

const at = process.argv.indexOf('--dist')
const dist = resolve(at < 0 ? join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'dist', 'mercury.mjs') : process.argv[at + 1]!)
if (!existsSync(dist)) {
  console.error(`FAIL run bundle exists: ${dist}`)
  process.exit(1)
}

const NODE = nodeBinPath()
const MARK = '\uFEFF'
const WORDS = 'THE_PIPED_WORDS_AFTER_THE_MARK'
const READER = 'a byte-order mark at the head of piped text is not part of it: stripBOM where the text is read, readStdinWithPeek in src/boot/main/runPrompt.ts and extensionApiCli in src/commands/verbs/extensionApi.ts'
const home = realpathSync(mkdtempSync(join(tmpdir(), 'piped-mark-')))
seedFirstRun(home, [home])

let failures = 0
const check = (label: string, ok: boolean, detail = ''): void => {
  console.log(`${ok ? 'PASS' : 'FAIL'} ${label}${ok ? '' : `: ${detail} (what to change: ${READER})`}`)
  if (!ok) failures++
}

function childEnv(apiUrl: string): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env }
  for (const key of Object.keys(env)) {
    if (/^MERCURY_|_API_KEY$|TOKEN|^ANTHROPIC_|^CI$|^NODE_ENV$|^NODE_OPTIONS$/.test(key)) delete env[key]
  }
  return {
    ...env,
    MERCURY_CONFIG_DIR: home,
    MERCURY_CREDENTIAL_STORE: 'file',
    MERCURY_LOCAL_PROBE_TARGETS: 'none',
    MERCURY_DAEMON_DIR: join(home, 'daemon'),
    ANTHROPIC_API_KEY: FIXTURE_API_KEY,
    ANTHROPIC_BASE_URL: apiUrl,
  }
}

async function piped(args: string[], input: string, apiUrl: string): Promise<{ code: number | null; out: string; err: string }> {
  const child = spawn(NODE, [dist, ...args], { cwd: home, env: childEnv(apiUrl), stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true })
  let out = ''
  let err = ''
  child.stdout.on('data', data => (out += data))
  child.stderr.on('data', data => (err += data))
  child.stdin.on('error', () => {})
  child.stdin.end(input)
  const timeout = setTimeout(() => child.kill('SIGKILL'), 60_000)
  const code = await new Promise<number | null>(done => child.on('close', done))
  clearTimeout(timeout)
  return { code, out, err }
}

async function sentToTheModel(args: string[], input: string): Promise<{ code: number | null; bodies: string; err: string }> {
  const api = await startFixtureApi([{ kind: 'text' as const, text: 'The piped words answered.' }, handoffTurn()])
  try {
    const ran = await piped(['run', ...args], input, api.url)
    return { code: ran.code, bodies: JSON.stringify(api.messageRequests().map(request => request.body)), err: ran.err }
  } finally {
    await api.close()
  }
}

try {
  for (const [how, args] of [['as the whole prompt', []], ['named by -', ['-']], ['beside a prompt argument', ['answer about this:']]] as const) {
    const marked = await sentToTheModel([...args], `${MARK}${WORDS}\n`)
    check(`piped text with a leading mark, ${how}: the model is sent the words`, marked.code === 0 && marked.bodies.includes(WORDS), `exit ${marked.code} ${marked.err.slice(0, 300)}`)
    check(`piped text with a leading mark, ${how}: the model is not sent the mark`, marked.code === 0 && !marked.bodies.includes(MARK) && !marked.bodies.includes('\\ufeff'), `the request carries U+FEFF before ${WORDS}`)
  }
  const inner = await sentToTheModel([], `first ${MARK}second ${WORDS}\n`)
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
} finally {
  rmSync(home, { recursive: true, force: true })
}

console.log(failures === 0 ? 'prove-piped-prompt-drops-the-mark: ALL HOLD' : `prove-piped-prompt-drops-the-mark: ${failures} FAILURE(S)`)
process.exit(failures === 0 ? 0 : 1)
