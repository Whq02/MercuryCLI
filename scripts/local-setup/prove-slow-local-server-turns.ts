#!/usr/bin/env bun
import { childEnded } from '../lib/processGroup.ts'
import './fixtures/loopbackFetch.ts'
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { BOOT_FACE_READY } from '../lib/bootFace.ts'
import { builtDist, withLiveRunner } from '../lib/builtProduct.ts'
import { posixCaptureOrNoteSkip, vshotBudgetMs } from '../lib/captureDriver.ts'
import { seedFirstRun } from '../lib/firstRunSeed.ts'
import { nodeBinPath } from '../lib/nodeBin.ts'
import { searchPath } from '../lib/platformPath.ts'
import { FAKE_LMSTUDIO_MODEL, FAKE_LMSTUDIO_REPLY, createFakeLmStudio, fakeLmStudioInstanceBytes, serveFakeLmStudio, type FakeLmStudio, type FakeLmStudioOptions, type FakeLmStudioRequest } from './fixtures/fake-lmstudio.ts'
import { createFakeOllama, serveFakeOllama, FAKE_OLLAMA_MODEL, type FakeOllamaRequest } from './fixtures/fake-ollama.ts'

const ROOT = resolve(import.meta.dir, '..', '..')
const dist = builtDist()
const node = nodeBinPath()
const ASKED = 'say ready'
const TURN_MS = 120_000
let failures = 0
const claim = (rule: string) => (label: string, ok: boolean, detail = '', where = rule): void => {
  if (!ok) failures++
  console.log(`  [${ok ? 'PASS' : 'FAIL'}] ${label}${ok ? '' : ` — ${detail.slice(0, 900)} — ${where}`}`)
}

const scratch = realpathSync(mkdtempSync(join(tmpdir(), 'local-servers-')))
type Home = { config: string; cwd: string }

function home(name: string): Home {
  const config = join(scratch, name, 'config')
  const cwd = join(scratch, name, 'work')
  mkdirSync(cwd, { recursive: true })
  seedFirstRun(config, [cwd])
  return { config, cwd }
}

function envOf(config: string, targets: string): NodeJS.ProcessEnv {
  return { HOME: join(scratch, 'home'), PATH: searchPath('/usr/bin', '/bin', dirname(node)), MERCURY_CONFIG_DIR: config, MERCURY_LOCAL_PROBE_TARGETS: targets, HF_HUB_CACHE: join(scratch, 'hub'), MERCURY_DISABLE_NONESSENTIAL_TRAFFIC: '1', MERCURY_CREDENTIAL_STORE: 'file', ANTHROPIC_BASE_URL: 'http://127.0.0.1:1' }
}

async function shot(at: Home, targets: string, model: string): Promise<{ answer: string; status: number | null }> {
  const child = spawn(node, [dist, 'run', '--model', model, ASKED], { cwd: at.cwd, env: envOf(at.config, targets) })
  let answer = ''
  child.stdout.on('data', chunk => (answer += chunk))
  child.stderr.on('data', chunk => (answer += chunk))
  child.stdin.end()
  const ceiling = setTimeout(() => child.kill('SIGKILL'), TURN_MS)
  const status = await new Promise<number | null>(done => child.on('close', code => done(code)))
  clearTimeout(ceiling)
  return { answer: answer.trim(), status }
}

try {
  {
    const check = claim('probeOllama in src/models/roads/local/localDiscovery.ts lists every tag and bounds only its POST /api/show reads')
    const SHOW_BOUND = 32
    const TAGS = Array.from({ length: 40 }, (_, n) => `fixture-${String(n + 1).padStart(2, '0')}:latest`)
    const LOADED = TAGS[39]!
    const UNLOADED = TAGS[38]!
    const at = home('tags')
    const ollama = createFakeOllama({ pulled: TAGS })
    ollama.state.loaded.set(LOADED, { contextLength: 32_768, expiresAt: new Date(Date.now() + 3_600_000).toISOString() })
    const served = await serveFakeOllama(ollama, 0)

    const turn = async (model: string): Promise<{ answer: string; asked: FakeOllamaRequest[] }> => {
      const before = ollama.state.requests.length
      const { answer } = await shot(at, `ollama=${served.root}`, model)
      return { answer, asked: ollama.state.requests.slice(before) }
    }
    const shownOf = (asked: FakeOllamaRequest[]): string[] => asked.filter(entry => entry.path === '/api/show').map(entry => String((entry.body as { model?: unknown } | undefined)?.model))
    const at0 = (asked: FakeOllamaRequest[], path: string, tag: string): number => asked.findIndex(entry => entry.path === path && (entry.body as { model?: unknown } | undefined)?.model === tag)

    console.log(`Ollama tags — ${TAGS.length} tags pulled, ${LOADED} loaded`)
    const none = await turn('local/no-such-model')
    check(`one read of the tag list asks no more than ${SHOW_BOUND} model details`, shownOf(none.asked).length > 0 && shownOf(none.asked).length <= SHOW_BOUND * none.asked.filter(entry => entry.path === '/api/tags').length, `${shownOf(none.asked).length} POST /api/show for ${none.asked.filter(entry => entry.path === '/api/tags').length} GET /api/tags`)
    check('the loaded tag past the bound is among the details read', shownOf(none.asked).includes(LOADED), `details were read for ${shownOf(none.asked).length} tags, the last ${shownOf(none.asked).at(-1)}`)

    const loaded = await turn(`local/${LOADED}`)
    check('the loaded tag past the bound answers a turn', loaded.answer.includes('ready') && at0(loaded.asked, '/api/chat', LOADED) >= 0, `answer: ${loaded.answer.slice(0, 300)}`)

    const unloaded = await turn(`local/${UNLOADED}`)
    const showAt = at0(unloaded.asked, '/api/show', UNLOADED)
    const chatAt = at0(unloaded.asked, '/api/chat', UNLOADED)
    check('a tag past the bound that is not loaded answers a turn', unloaded.answer.includes('ready') && chatAt >= 0, `answer: ${unloaded.answer.slice(0, 300)}`)
    check('its details are read before its first chat is sent', showAt >= 0 && showAt < chatAt, `POST /api/show at request ${showAt}, POST /api/chat at request ${chatAt}`)
    served.server.close()
  }
  {
    const check = claim('the rule lives in settleLmStudio of src/models/roads/local/localDiscovery.ts, which the first send of a turn reaches through ensureLmStudioWindow in src/models/roads/local/localCallModel.ts')
    const MODEL = `local/${FAKE_LMSTUDIO_MODEL}`
    const SECOND = `${FAKE_LMSTUDIO_MODEL}:2`
    type Leg = { fixture: FakeLmStudio; root: string; home: string; cwd: string; close: () => Promise<void> }
    async function leg(name: string, options: FakeLmStudioOptions, window?: number | 'server'): Promise<Leg> {
      const at = home(name)
      if (window !== undefined) setWindow(at.config, window)
      const fixture = createFakeLmStudio(options)
      const served = await serveFakeLmStudio(fixture)
      return { fixture, root: served.root, home: at.config, cwd: at.cwd, close: () => new Promise(done => served.server.close(() => done())) }
    }
    function setWindow(home: string, window: number | 'server'): void {
      const file = join(home, '.mercury.json')
      const config = JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>
      writeFileSync(file, JSON.stringify({ ...config, localModelWindows: { [MODEL]: window } }))
    }

    const oneTurn = (run: Leg): Promise<{ answer: string; status: number | null }> => shot({ config: run.home, cwd: run.cwd }, `lmstudio=${run.root}`, MODEL)

    type Session = { child: ChildProcessWithoutNullStreams; said: () => string; turn: () => Promise<boolean>; end: () => Promise<void> }

    function session(run: Leg): Session {
      const child: ChildProcessWithoutNullStreams = spawn(node, [dist, 'run', '--model', MODEL, '--input', 'rows', '--format', 'rows'], { cwd: run.cwd, env: envOf(run.home, `lmstudio=${run.root}`) })
      let said = ''
      let waiting: (() => void) | undefined
      const heard = (chunk: Buffer): void => {
        said += chunk
        waiting?.()
      }
      child.stdout.on('data', heard)
      child.stderr.on('data', heard)
      const closed = new Promise<void>(done => child.once('close', () => { waiting?.(); done() }))
      const outcomes = (): number => said.split('\n').filter(line => line.includes('"type":"outcome"')).length
      const ceiling = setTimeout(() => child.kill('SIGKILL'), TURN_MS * 3)
      return {
        child,
        said: () => said,
        turn: async () => {
          const before = outcomes()
          child.stdin.write(`${JSON.stringify({ type: 'prompt', content: ASKED })}\n`)
          const deadline = Date.now() + TURN_MS
          while (outcomes() === before && !childEnded(child) && Date.now() < deadline) {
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
          if (!childEnded(child)) child.stdin.end()
          await closed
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

    for (const [contextLength, foldLine] of [[4096, 2048], [8192, 4096], [24_000, 12_000], [32_000, 17_000]] as const) {
      const at = await leg(`fold-${contextLength}`, { loaded: [{ model: FAKE_LMSTUDIO_MODEL, contextLength }] })
      try {
        await withLiveRunner(async runner => {
          await runner.prompt(ASKED)
          await runner.waitFor('the turn settles', row => row.type === 'outcome', TURN_MS)
          const facts = await runner.request('session/facts', {}) as { usage?: { context?: { window?: number; compact_at_pct?: number } } }
          const context = facts.usage?.context
          const line = Math.round((context?.compact_at_pct ?? 0) * contextLength / 100)
          check(`the ${contextLength}-token window folds at ${foldLine} tokens`, context?.window === contextLength && line === foldLine, `read ${line} from ${JSON.stringify(context)}`, 'foldWindowLimits in src/engine/compaction-window/autoFoldWindow.ts reserves at most one eighth of this window for a manual fold')
        }, { argv: ['--model', MODEL], env: { MERCURY_LOCAL_PROBE_TARGETS: `lmstudio=${at.root}`, MERCURY_DISABLE_NONESSENTIAL_TRAFFIC: '1' } })
      } finally {
        await at.close()
      }
    }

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
  }
  {
    const ID_RULE = 'the ids are made by localModelIdOf and read by localRecordFor in src/models/roads/local/localCatalogue.ts'
    const check = claim(ID_RULE)
    const KEY_RULE = 'the setting is written and read under localWindowSettingKey in src/models/roads/local/localWindow.ts'
    const FIXTURES = join(ROOT, 'scripts', 'provider-compat', 'fixtures', 'llamacpp-single-model')
    const VSHOT = join(ROOT, 'scripts', 'ui', 'vshot.py')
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

    const turn = async (at: Home, targets: string, model: string): Promise<string> => (await shot(at, targets, model)).answer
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
    const driver = posixCaptureOrNoteSkip('prove-slow-local-server-turns')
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
  }
} finally {
  rmSync(scratch, { recursive: true, force: true })
}

console.log(failures === 0 ? '\nprove-slow-local-server-turns: green' : `\nprove-slow-local-server-turns: ${failures} check(s) failed`)
process.exit(failures === 0 ? 0 : 1)
