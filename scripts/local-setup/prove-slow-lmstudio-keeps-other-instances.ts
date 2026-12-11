#!/usr/bin/env bun
import './fixtures/loopbackFetch.ts'
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { seedFirstRun } from '../lib/firstRunSeed.ts'
import { searchPath } from '../lib/platformPath.ts'
import { FAKE_LMSTUDIO_MODEL, FAKE_LMSTUDIO_REPLY, createFakeLmStudio, fakeLmStudioInstanceBytes, serveFakeLmStudio, type FakeLmStudio, type FakeLmStudioOptions, type FakeLmStudioRequest } from './fixtures/fake-lmstudio.ts'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..')
const at = process.argv.indexOf('--dist')
const dist = resolve(at >= 0 ? process.argv[at + 1]! : join(ROOT, 'dist', 'mercury.mjs'))
const node = join(dirname(dist), 'vendor', 'node', ...(process.platform === 'win32' ? ['node.exe'] : ['bin', 'node']))
if (!existsSync(dist) || !existsSync(node)) {
  console.error(`x built bundle absent: ${dist}; run bun run build.ts first`)
  process.exit(2)
}
const RULE = 'the rule lives in settleLmStudio of src/models/roads/local/localDiscovery.ts, which the first send of a turn reaches through ensureLmStudioWindow in src/models/roads/local/localCallModel.ts'
const MODEL = `local/${FAKE_LMSTUDIO_MODEL}`
const SECOND = `${FAKE_LMSTUDIO_MODEL}:2`
const ASKED = 'say ready'
const TURN_MS = 120_000
let failures = 0
const check = (label: string, ok: boolean, detail = ''): void => {
  if (!ok) failures++
  console.log(`  [${ok ? 'PASS' : 'FAIL'}] ${label}${ok ? '' : ` — ${detail.slice(0, 900)} — ${RULE}`}`)
}

const scratch = realpathSync(mkdtempSync(join(tmpdir(), 'lmstudio-instances-')))
type Leg = { fixture: FakeLmStudio; root: string; home: string; cwd: string; close: () => Promise<void> }

async function leg(name: string, options: FakeLmStudioOptions, window?: number | 'server'): Promise<Leg> {
  const home = join(scratch, name, 'config')
  const cwd = join(scratch, name, 'work')
  mkdirSync(cwd, { recursive: true })
  seedFirstRun(home, [cwd])
  if (window !== undefined) setWindow(home, window)
  const fixture = createFakeLmStudio(options)
  const served = await serveFakeLmStudio(fixture)
  return { fixture, root: served.root, home, cwd, close: () => new Promise(done => served.server.close(() => done())) }
}

function setWindow(home: string, window: number | 'server'): void {
  const file = join(home, '.mercury.json')
  const config = JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>
  writeFileSync(file, JSON.stringify({ ...config, localModelWindows: { [MODEL]: window } }))
}

function envOf(run: Leg): NodeJS.ProcessEnv {
  return { HOME: join(scratch, 'home'), PATH: searchPath('/usr/bin', '/bin', dirname(node)), MERCURY_CONFIG_DIR: run.home, MERCURY_LOCAL_PROBE_TARGETS: `lmstudio=${run.root}`, HF_HUB_CACHE: join(scratch, 'hub'), MERCURY_DISABLE_NONESSENTIAL_TRAFFIC: '1', MERCURY_CREDENTIAL_STORE: 'file', ANTHROPIC_BASE_URL: 'http://127.0.0.1:1' }
}

async function oneTurn(run: Leg): Promise<{ answer: string; status: number | null }> {
  const child = spawn(node, [dist, 'run', '--model', MODEL, ASKED], { cwd: run.cwd, env: envOf(run) })
  let answer = ''
  child.stdout.on('data', chunk => (answer += chunk))
  child.stderr.on('data', chunk => (answer += chunk))
  child.stdin.end()
  const ceiling = setTimeout(() => child.kill('SIGKILL'), TURN_MS)
  const status = await new Promise<number | null>(done => child.on('close', code => done(code)))
  clearTimeout(ceiling)
  return { answer: answer.trim(), status }
}

type Session = { child: ChildProcessWithoutNullStreams; said: () => string; turn: () => Promise<boolean>; end: () => Promise<void> }

function session(run: Leg): Session {
  const child = spawn(node, [dist, 'run', '--model', MODEL, '--input', 'rows', '--format', 'rows'], { cwd: run.cwd, env: envOf(run) })
  let said = ''
  let waiting: (() => void) | undefined
  const heard = (chunk: Buffer): void => {
    said += chunk
    waiting?.()
  }
  child.stdout.on('data', heard)
  child.stderr.on('data', heard)
  child.on('close', () => waiting?.())
  const outcomes = (): number => said.split('\n').filter(line => line.includes('"type":"outcome"')).length
  const ceiling = setTimeout(() => child.kill('SIGKILL'), TURN_MS * 3)
  return {
    child,
    said: () => said,
    turn: async () => {
      const before = outcomes()
      child.stdin.write(`${JSON.stringify({ type: 'prompt', content: ASKED })}\n`)
      const deadline = Date.now() + TURN_MS
      while (outcomes() === before && child.exitCode === null && Date.now() < deadline) {
        await new Promise<void>(done => {
          const timer = setTimeout(done, 1_000)
          waiting = () => {
            clearTimeout(timer)
            done()
          }
        })
      }
      waiting = undefined
      return outcomes() > before
    },
    end: async () => {
      child.stdin.end()
      if (child.exitCode === null) await new Promise(done => child.on('close', done))
      clearTimeout(ceiling)
    },
  }
}

const asks = (run: Leg, path: string): FakeLmStudioRequest[] => run.fixture.state.requests.filter(entry => entry.method === 'POST' && entry.path === path)
const loads = (run: Leg): FakeLmStudioRequest[] => asks(run, '/api/v1/models/load')
const unloads = (run: Leg): FakeLmStudioRequest[] => asks(run, '/api/v1/models/unload')
const chats = (run: Leg): FakeLmStudioRequest[] => asks(run, '/v1/chat/completions')
const held = (run: Leg): string => run.fixture.state.instances.map(instance => `${instance.id}@${instance.contextLength}`).join(' ') || 'nothing'
const window = (entry: FakeLmStudioRequest | undefined): unknown => (entry?.body as { context_length?: unknown } | undefined)?.context_length
const wire = (entry: FakeLmStudioRequest | undefined): unknown => (entry?.body as { model?: unknown } | undefined)?.model
const said = (entries: FakeLmStudioRequest[]): string => entries.map(entry => `${entry.path.split('/').at(-1)} ${entry.path === '/v1/chat/completions' ? String(wire(entry)) : JSON.stringify(entry.body)} → ${entry.status}`).join(' · ') || 'none'

async function untilLoadAsked(run: Leg, live: Session, tokens: number): Promise<boolean> {
  const deadline = Date.now() + TURN_MS
  while (!loads(run).some(entry => window(entry) === tokens) && Date.now() < deadline) {
    if (!(await live.turn())) return false
  }
  return loads(run).some(entry => window(entry) === tokens)
}

console.log(`LM Studio instances — bundle ${dist}`)
try {
  console.log('\ntwo instances another program loaded at 8k, and no room for a larger one')
  const others = await leg('others', { loaded: [{ model: FAKE_LMSTUDIO_MODEL, contextLength: 8192 }, { model: FAKE_LMSTUDIO_MODEL, contextLength: 8192 }], memoryBytes: 16_000_000_000 })
  const first = await oneTurn(others)
  check('no instance is unloaded', unloads(others).length === 0, `unload was asked: ${said(unloads(others))}`)
  check('no load is asked beside them', loads(others).length === 0, `load was asked: ${said(loads(others))}`)
  check('both instances are still loaded at 8k', held(others) === `${FAKE_LMSTUDIO_MODEL}@8192 ${SECOND}@8192`, `LM Studio now holds ${held(others)}`)
  check('the turn is answered by an instance that was already there', first.answer.includes(FAKE_LMSTUDIO_REPLY) && chats(others).length === 1 && chats(others)[0]!.servedBy === FAKE_LMSTUDIO_MODEL, `answer: ${first.answer} · chat served by ${chats(others).map(entry => entry.servedBy).join(',') || 'nothing'}`)
  await others.close()

  console.log("\nanother program's instance at LM Studio's small default window")
  const small = await leg('small', { loaded: [{ model: FAKE_LMSTUDIO_MODEL, contextLength: 4096 }] })
  const tooSmall = await oneTurn(small)
  check('the turn ends with a sentence that names LM Studio, the model, its 4096-token window, whose instance it is and what to do there', tooSmall.status !== 0 && [`'${FAKE_LMSTUDIO_MODEL}'s served context window (4096 tokens — the window LM Studio serves it at)`, 'Mercury did not load this instance and leaves it as it is', 'in LM Studio, eject the model or load it there with a larger window', 'Mercury loads it itself at a 131072-token window'].every(words => tooSmall.answer.includes(words)), `exit ${tooSmall.status} · answer: ${tooSmall.answer}`)
  check('nothing is unloaded, loaded or sent for it', unloads(small).length === 0 && loads(small).length === 0 && chats(small).length === 0 && held(small) === `${FAKE_LMSTUDIO_MODEL}@4096`, `unloads: ${said(unloads(small))} · loads: ${said(loads(small))} · chats: ${chats(small).length} · LM Studio holds ${held(small)}`)
  await small.close()

  console.log("\nanother program's instance at a window far larger than Mercury would choose")
  const large = await leg('large', { loaded: [{ model: FAKE_LMSTUDIO_MODEL, contextLength: 262_144 }] })
  const atLarge = await oneTurn(large)
  check('the turn runs on it as it is served: nothing unloaded, nothing loaded', atLarge.answer.includes(FAKE_LMSTUDIO_REPLY) && unloads(large).length === 0 && loads(large).length === 0 && held(large) === `${FAKE_LMSTUDIO_MODEL}@262144`, `answer: ${atLarge.answer} · unloads: ${said(unloads(large))} · loads: ${said(loads(large))} · LM Studio holds ${held(large)}`)
  await large.close()

  console.log('\nnothing loaded')
  const empty = await leg('empty', {})
  const loadedHere = await oneTurn(empty)
  check('Mercury asks one load with a window and the turn is answered', loads(empty).length === 1 && typeof window(loads(empty)[0]) === 'number' && loadedHere.answer.includes(FAKE_LMSTUDIO_REPLY), `loads: ${said(loads(empty))} · answer: ${loadedHere.answer}`)
  check('the chat goes to the instance that load returned', chats(empty).length === 1 && wire(chats(empty)[0]) === loads(empty)[0]?.servedBy, `chat model ${String(wire(chats(empty)[0]))} · load returned ${loads(empty)[0]?.servedBy}`)
  await empty.close()

  console.log('\nnothing loaded, the window left to LM Studio')
  const serverDefault = await leg('server-default', { defaultContext: 65_536 }, 'server')
  const atDefault = await oneTurn(serverDefault)
  const firstChat = serverDefault.fixture.state.requests.findIndex(entry => entry.path === '/v1/chat/completions')
  const firstLoad = serverDefault.fixture.state.requests.findIndex(entry => entry.path === '/api/v1/models/load')
  check('the model is loaded without a window before the chat is sent, so the window is read first', firstLoad >= 0 && firstLoad < firstChat && window(loads(serverDefault)[0]) === undefined && atDefault.answer.includes(FAKE_LMSTUDIO_REPLY), `requests: ${said(serverDefault.fixture.state.requests.filter(entry => entry.method === 'POST'))} · answer: ${atDefault.answer}`)
  await serverDefault.close()

  console.log('\nnothing loaded, and LM Studio cannot load it')
  const noRoom = await leg('no-room', { memoryBytes: fakeLmStudioInstanceBytes(4096) })
  const refused = await oneTurn(noRoom)
  check('the turn ends with a sentence that names LM Studio and its reason', refused.status !== 0 && refused.answer.includes('LM Studio did not load') && refused.answer.includes('insufficient system resources'), `exit ${refused.status} · answer: ${refused.answer}`)
  check('no chat is sent to a model whose window is not known', chats(noRoom).length === 0, `chat was sent: ${said(chats(noRoom))} · LM Studio now holds ${held(noRoom)}`)
  await noRoom.close()

  console.log("\nthe window setting changes while Mercury's own instance is loaded")
  const own = await leg('own', {}, 32_768)
  const live = session(own)
  const opened = await live.turn()
  check('the first turn loads the model at the 32k setting', opened && loads(own).length === 1 && window(loads(own)[0]) === 32_768 && held(own) === `${FAKE_LMSTUDIO_MODEL}@32768`, `loads: ${said(loads(own))} · LM Studio holds ${held(own)} · ${live.said().slice(-300)}`)
  setWindow(own.home, 65_536)
  const asked = await untilLoadAsked(own, live, 65_536)
  await live.turn()
  const requests = own.fixture.state.requests
  const loadedAt = requests.findIndex(entry => entry.path === '/api/v1/models/load' && window(entry) === 65_536 && entry.status === 200)
  const unloadedAt = requests.findIndex(entry => entry.path === '/api/v1/models/unload')
  check('the 64k instance answers before the 32k one is unloaded', asked && loadedAt >= 0 && unloadedAt > loadedAt, `requests in order: ${said(requests.filter(entry => entry.method === 'POST' && entry.path !== '/v1/chat/completions'))}`)
  check('LM Studio is left with the 64k instance alone, and the chat goes to it', held(own) === `${SECOND}@65536` && wire(chats(own).at(-1)) === SECOND, `LM Studio holds ${held(own)} · last chat model ${String(wire(chats(own).at(-1)))}`)
  await live.end()
  await own.close()

  console.log("\nthe window setting changes and a second copy does not fit beside Mercury's own instance")
  const tight = await leg('tight', { memoryBytes: 16_000_000_000 }, 32_768)
  const swapped = session(tight)
  await swapped.turn()
  setWindow(tight.home, 65_536)
  const triedLarger = await untilLoadAsked(tight, swapped, 65_536)
  await swapped.turn()
  check('the 64k load is asked beside the 32k instance first, and only when that is refused is the 32k instance unloaded and the 64k one loaded', triedLarger && said(tight.fixture.state.requests.filter(entry => entry.method === 'POST' && entry.path !== '/v1/chat/completions')) === [`load {"model":"${FAKE_LMSTUDIO_MODEL}","context_length":32768} → 200`, `load {"model":"${FAKE_LMSTUDIO_MODEL}","context_length":65536} → 500`, `unload {"instance_id":"${FAKE_LMSTUDIO_MODEL}"} → 200`, `load {"model":"${FAKE_LMSTUDIO_MODEL}","context_length":65536} → 200`].join(' · '), `requests in order: ${said(tight.fixture.state.requests.filter(entry => entry.method === 'POST' && entry.path !== '/v1/chat/completions'))}`)
  check('LM Studio holds the 64k instance and the turns after it are answered by it', held(tight) === `${FAKE_LMSTUDIO_MODEL}@65536` && chats(tight).at(-1)?.servedBy === FAKE_LMSTUDIO_MODEL && chats(tight).at(-1)?.status === 200, `LM Studio holds ${held(tight)} · last chat: ${said(chats(tight).slice(-1))}`)
  await swapped.end()
  await tight.close()

  console.log('\nthe window setting changes to a window LM Studio cannot load at all')
  const never = await leg('never', { memoryBytes: 12_000_000_000 }, 32_768)
  const restored = session(never)
  await restored.turn()
  setWindow(never.home, 65_536)
  const triedNever = await untilLoadAsked(never, restored, 65_536)
  await restored.turn()
  await restored.turn()
  check('the 32k instance is loaded back when the 64k load fails with nothing else loaded', triedNever && held(never) === `${FAKE_LMSTUDIO_MODEL}@32768` && loads(never).at(-1)?.status === 200 && window(loads(never).at(-1)) === 32_768, `LM Studio holds ${held(never)} · loads: ${said(loads(never))}`)
  check('the person reads what happened and what is served now', restored.said().includes('LM Studio did not load') && restored.said().includes('65536-token window') && restored.said().includes('It is loaded again at 32768 tokens'), `rows: ${restored.said().split('\n').filter(line => line.includes('LM Studio')).join(' | ').slice(0, 600) || 'no row names LM Studio'}`)
  check('the 64k load is not asked again on the turns after it, and they are answered', loads(never).filter(entry => window(entry) === 65_536).length === 2 && unloads(never).length === 1 && chats(never).at(-1)?.status === 200 && chats(never).length >= 3, `loads: ${said(loads(never))} · unloads: ${said(unloads(never))} · chats: ${chats(never).length}`)
  await restored.end()
  await never.close()
} finally {
  rmSync(scratch, { recursive: true, force: true })
}

console.log(failures === 0 ? '\nprove-slow-lmstudio-keeps-other-instances: green' : `\nprove-slow-lmstudio-keeps-other-instances: ${failures} check(s) failed`)
process.exit(failures === 0 ? 0 : 1)
