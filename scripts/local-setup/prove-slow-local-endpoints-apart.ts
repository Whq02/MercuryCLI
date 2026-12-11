#!/usr/bin/env bun
import './fixtures/loopbackFetch.ts'
import { spawn } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { BOOT_FACE_READY } from '../lib/bootFace.ts'
import { posixCaptureOrNoteSkip, vshotBudgetMs } from '../lib/captureDriver.ts'
import { seedFirstRun } from '../lib/firstRunSeed.ts'
import { searchPath } from '../lib/platformPath.ts'
import { createFakeLmStudio, serveFakeLmStudio } from './fixtures/fake-lmstudio.ts'
import { createFakeOllama, serveFakeOllama, FAKE_OLLAMA_MODEL } from './fixtures/fake-ollama.ts'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..')
const at = process.argv.indexOf('--dist')
const dist = resolve(at >= 0 ? process.argv[at + 1]! : join(ROOT, 'dist', 'mercury.mjs'))
const node = join(dirname(dist), 'vendor', 'node', ...(process.platform === 'win32' ? ['node.exe'] : ['bin', 'node']))
if (!existsSync(dist) || !existsSync(node)) {
  console.error(`x built bundle absent: ${dist}; run bun run build.ts first`)
  process.exit(2)
}
const ID_RULE = 'the ids are made by localModelIdOf and read by localRecordFor in src/models/roads/local/localCatalogue.ts'
const KEY_RULE = 'the setting is written and read under localWindowSettingKey in src/models/roads/local/localWindow.ts'
const FIXTURES = join(ROOT, 'scripts', 'provider-compat', 'fixtures', 'llamacpp-single-model')
const VSHOT = join(ROOT, 'scripts', 'ui', 'vshot.py')
const ASKED = 'say ready'
let failures = 0
const check = (label: string, ok: boolean, detail: string, rule: string): void => {
  if (!ok) failures++
  console.log(`  [${ok ? 'PASS' : 'FAIL'}] ${label}${ok ? '' : ` — ${detail.slice(0, 900)} — ${rule}`}`)
}

const scratch = realpathSync(mkdtempSync(join(tmpdir(), 'local-endpoints-')))
const listen = (server: Server): Promise<number> => new Promise(done => server.listen(0, '127.0.0.1', () => done((server.address() as { port: number }).port)))

async function llamacpp(): Promise<{ host: string; chats: () => number; close: () => void }> {
  const bytes = (name: string): string => readFileSync(join(FIXTURES, name), 'utf8')
  const pages: Record<string, string> = { '/health': 'health.json', '/v1/models': 'v1-models.json', '/models': 'models.json', '/props': 'props.json' }
  let chats = 0
  const server = createServer((request, response) => {
    request.resume()
    request.on('end', () => {
      const page = request.method === 'GET' ? pages[request.url ?? ''] : undefined
      if (request.method === 'POST' && request.url === '/v1/chat/completions') chats++
      else if (page === undefined) {
        response.writeHead(404)
        response.end()
        return
      }
      response.writeHead(200, { 'content-type': page === undefined ? 'text/event-stream' : 'application/json' })
      response.end(bytes(page ?? 'reply.sse'))
    })
  })
  const port = await listen(server)
  return { host: `127.0.0.1:${port}`, chats: () => chats, close: () => server.close() }
}

function home(name: string): { config: string; cwd: string } {
  const config = join(scratch, name, 'config')
  const cwd = join(scratch, name, 'work')
  mkdirSync(cwd, { recursive: true })
  seedFirstRun(config, [cwd])
  return { config, cwd }
}

function envOf(config: string, targets: string): NodeJS.ProcessEnv {
  return { HOME: join(scratch, 'home'), PATH: searchPath('/usr/bin', '/bin', dirname(node)), MERCURY_CONFIG_DIR: config, MERCURY_LOCAL_PROBE_TARGETS: targets, HF_HUB_CACHE: join(scratch, 'hub'), MERCURY_DISABLE_NONESSENTIAL_TRAFFIC: '1', MERCURY_CREDENTIAL_STORE: 'file', ANTHROPIC_BASE_URL: 'http://127.0.0.1:1' }
}

async function turn(at: { config: string; cwd: string }, targets: string, model: string): Promise<string> {
  const child = spawn(node, [dist, 'run', '--model', model, ASKED], { cwd: at.cwd, env: envOf(at.config, targets) })
  let answer = ''
  child.stdout.on('data', chunk => (answer += chunk))
  child.stderr.on('data', chunk => (answer += chunk))
  child.stdin.end()
  const ceiling = setTimeout(() => child.kill('SIGKILL'), 120_000)
  await new Promise(done => child.on('close', done))
  clearTimeout(ceiling)
  return answer.trim()
}

console.log(`local endpoints — bundle ${dist}`)
try {
  console.log('\ntwo llama.cpp servers that serve a model of the same name')
  const first = await llamacpp()
  const second = await llamacpp()
  const two = home('two')
  const targets = `llamacpp=http://${first.host},llamacpp=http://${second.host}`
  const named = await turn(two, targets, 'local/no-such-model')
  const ids = [...(/discovered: ([^)]*)\)/.exec(named)?.[1] ?? '').matchAll(/local\/[^,\s]+/g)].map(found => found[0])
  check('the sentence that lists what was discovered names two different ids', ids.length === 2 && ids[0] !== ids[1], `named: ${ids.join(' and ') || named}`, ID_RULE)
  const idOf = (host: string): string => ids.find(id => id.includes(host)) ?? `local/llamacpp@${host}/qwen3.5:9b`
  const beforeSecond = [first.chats(), second.chats()]
  const fromSecond = await turn(two, targets, idOf(second.host))
  check("the second server's id is answered by the second server", second.chats() === beforeSecond[1]! + 1 && first.chats() === beforeSecond[0], `asked ${idOf(second.host)} · chats first ${first.chats() - beforeSecond[0]!} second ${second.chats() - beforeSecond[1]!} · answer: ${fromSecond}`, ID_RULE)
  const beforeFirst = [first.chats(), second.chats()]
  const fromFirst = await turn(two, targets, idOf(first.host))
  check("the first server's id is answered by the first server", first.chats() === beforeFirst[0]! + 1 && second.chats() === beforeFirst[1], `asked ${idOf(first.host)} · chats first ${first.chats() - beforeFirst[0]!} second ${second.chats() - beforeFirst[1]!} · answer: ${fromFirst}`, ID_RULE)
  const beforeOld = first.chats() + second.chats()
  const fromOld = await turn(two, targets, 'local/llamacpp/qwen3.5:9b')
  check('an id saved before the two had ids of their own is still answered', first.chats() + second.chats() === beforeOld + 1, `answer: ${fromOld}`, ID_RULE)
  const beforeGone = first.chats() + second.chats()
  const fromGone = await turn(two, targets, 'local/llamacpp@127.0.0.1:9/qwen3.5:9b')
  check('an id that names a server which is not there goes to no other server', first.chats() + second.chats() === beforeGone && fromGone.includes('no local server lists this model'), `answer: ${fromGone}`, ID_RULE)
  first.close()
  second.close()

  console.log('\nan Ollama and an LM Studio that serve a model of the same name')
  const ollama = createFakeOllama({ pulled: [FAKE_OLLAMA_MODEL] })
  const ollamaAt = await serveFakeOllama(ollama, 0)
  const lmstudio = createFakeLmStudio({ models: [FAKE_OLLAMA_MODEL], defaultContext: 65_536 })
  const lmstudioAt = await serveFakeLmStudio(lmstudio)
  const both = home('both')
  const bothTargets = `ollama=${ollamaAt.root},lmstudio=${lmstudioAt.root}`
  const driver = posixCaptureOrNoteSkip('prove-slow-local-endpoints-apart')
  if (driver !== null) {
    writeFileSync(join(both.config, 'settings.json'), JSON.stringify({ engine: { model: `local/ollama/${FAKE_OLLAMA_MODEL}` }, view: { reducedMotion: true }, activity: { tips: { enabled: false } } }))
    const grid = join(scratch, 'grid.json')
    const plan = join(scratch, 'vshot.json')
    writeFileSync(plan, JSON.stringify({
      argv: [node, dist],
      cwd: both.cwd,
      cols: 120,
      rows: 40,
      total: 420,
      readySettleTicks: 4,
      stableTicks: 3,
      readyText: ['↑↓ select · pgup/pgdn page · ←/→ change · ↵ save · / search · esc closes'],
      out: grid,
      sends: [
        { atTick: 999, requireAwait: true, awaitText: '↑↓', awaitPattern: BOOT_FACE_READY, minTick: 3, awaitSettleTicks: 2, data: '\r' },
        { atTick: 999, requireAwait: true, awaitText: '← back', minTick: 5, awaitSettleTicks: 4, awaitStableTicks: 3, data: 'hello there' },
        { afterPrevTicks: 2, data: '\r' },
        { requireAwait: true, awaitText: 'heard: hello there', awaitSettleTicks: 4, awaitStableTicks: 3, data: '/config' },
        { afterPrevTicks: 2, data: '\r' },
        { requireAwait: true, awaitText: 'Auto-compact', awaitSettleTicks: 4, data: 'Local model window' },
        { requireAwait: true, awaitText: 'Local model window', awaitSettleTicks: 3, awaitStableTicks: 3, data: '\r' },
        { afterPrevTicks: 3, data: '', mark: 'before' },
        { afterPrevTicks: 1, data: '\x1b[C' },
        { requireAwait: true, awaitText: 'server default', awaitSettleTicks: 3, awaitStableTicks: 3, mark: 'after', data: '' },
      ],
    }))
    const drive = spawn(driver.python, [VSHOT, plan], { cwd: ROOT, env: { ...envOf(both.config, bothTargets), TERM: 'xterm-256color', MERCURY_BOOT_PREFLIGHT: '0', MERCURY_LIVE_CLOCK: '0', MERCURY_LIVE_GLYPHS: '0', MERCURY_CRITTER_GAZE: '0', MERCURY_CRITTER_IDLE: '0', MERCURY_CRITTER_SLEEP: '0', MERCURY_DAEMON_DIR: join(both.config, 'daemon'), MERCURY_HEALTH_STATE_DIR: join(both.config, 'health') } })
    let stderr = ''
    drive.stderr.on('data', chunk => (stderr += chunk))
    drive.stdout.resume()
    const ceiling = setTimeout(() => drive.kill('SIGKILL'), vshotBudgetMs(170_000))
    const drove = { status: await new Promise<number | null>(done => drive.on('close', code => done(code))), stderr }
    clearTimeout(ceiling)
    const marks = existsSync(grid) ? ((JSON.parse(readFileSync(grid, 'utf8')) as { marks?: Array<{ label: string; grid: Array<Array<{ c: string }>> }> }).marks ?? []) : []
    const rowOf = (label: string): string => marks.find(mark => mark.label === label)?.grid.map(row => row.map(cell => cell.c).join('')).find(line => line.includes('› Local model window')) ?? ''
    check('/config moves the window of the Ollama model from auto to server default', drove.status === 0 && rowOf('after').includes('server default') && !rowOf('before').includes('server default'), `vshot exit ${drove.status} · before: ${rowOf('before').trim()} · after: ${rowOf('after').trim()} · ${drove.stderr.slice(-300)}`, KEY_RULE)
    const saved = Object.keys((JSON.parse(readFileSync(join(both.config, '.mercury.json'), 'utf8')) as { localModelWindows?: Record<string, unknown> }).localModelWindows ?? {})
    check('the setting is saved under a key that names the Ollama server', saved.length === 1 && saved[0]!.includes(new URL(ollamaAt.root).host), `saved keys: ${saved.join(' · ') || 'none'}`, KEY_RULE)
    rmSync(join(both.config, 'settings.json'))
    const lmAnswer = await turn(both, bothTargets, `local/lmstudio/${FAKE_OLLAMA_MODEL}`)
    const loads = lmstudio.state.requests.filter(entry => entry.path === '/api/v1/models/load')
    check('the LM Studio model of the same name is still on auto: Mercury loads it at a window of its own choosing', loads.length === 1 && typeof (loads[0]!.body as { context_length?: unknown }).context_length === 'number' && lmAnswer.includes('ready'), `loads asked of LM Studio: ${loads.map(entry => JSON.stringify(entry.body)).join(' · ') || 'none'} · answer: ${lmAnswer}`, KEY_RULE)
  }
  const beforeLegacy = home('before')
  const config = JSON.parse(readFileSync(join(beforeLegacy.config, '.mercury.json'), 'utf8')) as Record<string, unknown>
  writeFileSync(join(beforeLegacy.config, '.mercury.json'), JSON.stringify({ ...config, localModelWindows: { [`local/${FAKE_OLLAMA_MODEL}`]: 32_768 } }))
  ollama.state.requests.length = 0
  const legacyAnswer = await turn(beforeLegacy, bothTargets, `local/ollama/${FAKE_OLLAMA_MODEL}`)
  const chat = ollama.state.requests.filter(entry => entry.path === '/api/chat').at(-1)
  check('a window saved before servers had keys of their own is still read', (chat?.body as { options?: { num_ctx?: unknown } } | undefined)?.options?.num_ctx === 32_768, `the chat carried ${JSON.stringify((chat?.body as { options?: unknown } | undefined)?.options)} · answer: ${legacyAnswer}`, KEY_RULE)
  ollamaAt.server.close()
  lmstudioAt.server.close()
} finally {
  rmSync(scratch, { recursive: true, force: true })
}

console.log(failures === 0 ? '\nprove-slow-local-endpoints-apart: green' : `\nprove-slow-local-endpoints-apart: ${failures} check(s) failed`)
process.exit(failures === 0 ? 0 : 1)
