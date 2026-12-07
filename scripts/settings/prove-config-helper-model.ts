#!/usr/bin/env bun
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import { spawn } from 'node:child_process'
import { existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { KEY, mountOffscreen, pinScratchHome, releaseScratchHome, settle, waitFor, type Mounted } from '../lib/settingsPopupHarness.ts'

const REPO = join(import.meta.dir, '..', '..')
process.chdir(REPO)
const HOME = pinScratchHome('mercury-config-helper-model')
process.env.HOME = HOME
process.env.ANTHROPIC_API_KEY = 'proof-key-ci-gate-not-a-real-key'
delete process.env.MERCURY_LOCAL_BASE_URL
delete process.env.MERCURY_LOCAL_API_KEY
const frameDir = ((): string | undefined => {
  const index = process.argv.indexOf('--frames')
  return index < 0 ? undefined : process.argv[index + 1]
})()
if (frameDir) mkdirSync(frameDir, { recursive: true })

let failures = 0
const HELPER_MODEL_FAIL_HINT = 'fix the helper model setting, choices and serving in src/models/roads/local/helperModel.ts (helperModelChoices, readHelperModelSetting, readHelperModelState), the routing in src/models/catalogue/utilityModel.ts (utilityCallFor), the fold choice in src/engine/compaction/autoFold.ts (foldModelFor), or the /config rows in src/screen/settings/Config.tsx'
function check(label: string, ok: boolean, detail = ''): void {
  if (!ok) failures++
  console.log(`  [${ok ? 'PASS' : 'FAIL'}] ${label}${!ok ? ` — ${detail ? `${detail} · ` : ''}${HELPER_MODEL_FAIL_HINT}` : ''}`)
}
function section(title: string): void {
  console.log(`\n${title}`)
}
async function finish(): Promise<never> {
  await releaseScratchHome(HOME)
  console.log(`\nprove-config-helper-model: ${failures === 0 ? 'ALL PASS' : `${failures} FAILED`}`)
  process.exit(failures === 0 ? 0 : 1)
}

type Route = (req: IncomingMessage, res: ServerResponse) => boolean
function serve(route: Route): Promise<{ server: Server; root: string; port: number }> {
  return new Promise(resolve => {
    const server = createServer((req, res) => {
      req.on('data', () => {})
      req.on('end', () => {
        if (!route(req, res)) {
          res.writeHead(404, { 'content-type': 'application/json' })
          res.end('{}')
        }
      })
    })
    server.listen(0, '127.0.0.1', () => {
      const address = server.address()
      const port = typeof address === 'object' && address !== null ? address.port : 0
      resolve({ server, root: `http://127.0.0.1:${port}`, port })
    })
  })
}
const json = (res: ServerResponse, body: unknown): true => {
  res.writeHead(200, { 'content-type': 'application/json' })
  res.end(JSON.stringify(body))
  return true
}
const mercuryEngine = (model: string, window: number): Route => (req, res) => {
  const url = req.url ?? ''
  if (url === '/health') return json(res, { status: 'ok', model, memory: { active: 3006477107 }, version: '1.1.4', backend: 'cpu', device: 'Apple M5 Pro', served_by: 'mercury-llamacpp' })
  if (/\/models$/.test(url)) return json(res, { object: 'list', data: [{ id: model, object: 'model', created: 1, owned_by: 'mercury', served_by: 'mercury-llamacpp', context_length: window, reasoning: { default_enabled: true } }] })
  return false
}
const helper2b = await serve(mercuryEngine('qwen3.5-2b', 32768))
const session4b = await serve(mercuryEngine('qwen3.5-4b', 131072))
process.env.MERCURY_LOCAL_PROBE_TARGETS = `mercury=${session4b.root}`

section('§0 the modules import (red on the base: no helper setting, no helper module)')
const mods = await (async () => {
  try {
    return {
      helper: await import('../../src/models/roads/local/helperModel.js'),
      remembered: await import('../../src/models/local-engine/remembered.js'),
      utility: await import('../../src/models/catalogue/utilityModel.js'),
      discovery: await import('../../src/models/roads/local/localDiscovery.js'),
      catalogue: await import('../../src/models/roads/local/localCatalogue.js'),
      config: await import('../../src/platform/config/globalConfig.js'),
    }
  } catch (error) {
    check('the helper module imports', false, error instanceof Error ? error.message.split('\n')[0] ?? '' : String(error))
    return undefined
  }
})()
const ready = mods ?? (await finish())
check('the helper module imports', true)
const { helper, remembered, utility, discovery, catalogue, config } = ready
config.enableConfigs()
helper.__pinHelperServeIoForTest({ entry: join(HOME, 'no-such-engine') })
remembered.rememberEnginePort(helper2b.port)
await discovery.refreshLocalDiscovery({ force: true })
const GIB = 1024 ** 3
const session = catalogue.localRecordFor('local/qwen3.5-4b')

helper.__pinHelper2bOnDiskForTest(true)
helper.__pinHelperEngineForTest({ found: true })

section('§1 the choices: sizes tagged with their engine, memory and fit, and the session\'s local model')
{
  const choices = helper.helperModelChoices({ usable: 36 * GIB, banked4b: false, session })
  const notPulled = helper.helperModelChoices({ usable: 36 * GIB, banked4b: false, session, twoBOnDisk: false })[1]!
  check('2B says pull the 2B in /model when the 2B is not on disk', !notPulled.available && notPulled.reason === helper.HELPER_2B_NOT_PULLED_REASON && helper.helperChoiceWords(notPulled).endsWith('· pull the 2B in /model'), JSON.stringify(notPulled))
  const needsInstall = helper.helperModelChoices({ usable: 36 * GIB, banked4b: false, session, twoBOnDisk: true, engine: { found: false, reason: helper.HELPER_2B_NEEDS_LLAMACPP_REASON } })[1]!
  check('2B on disk without llama.cpp is not available and says where it is installed', !needsInstall.available && helper.helperChoiceWords(needsInstall) === "2B (Mercury's engine) · ~5.0 GiB · an estimate · install llama.cpp in /model", JSON.stringify(needsInstall))
  {
    const { findLocalEngine } = await import('../../src/models/local-engine/engine.js')
    const { llamaCppInstallPlan } = await import('../../src/models/local-engine/install.js')
    const nobody = { env: { PATH: join(HOME, 'nobody', 'bin') }, home: join(HOME, 'nobody') }
    helper.__pinHelperServeIoForTest({ entry: join(HOME, 'no-such-engine'), ...nobody })
    helper.__pinHelperEngineForTest(undefined)
    helper.writeHelperModelSetting({ size: '2b' })
    const plan = await llamaCppInstallPlan(await findLocalEngine(nobody), nobody)
    const row = await helper.readHelperHealth()
    const said = plan === null ? 'llama.cpp found' : plan.kind === 'fetch' ? 'install llama.cpp in /model' : `needs ${plan.needs}`
    check("on a machine with no llama-server the 2B is not running, and the /health row gives the installer's own answer for this platform", plan !== null && row?.status === 'warn' && row.evidence === `2B (Mercury's engine) · ~5.0 GiB · an estimate · ${said} · not running` && helper.readHelperModelState().enabled === false && helper.helperModelId({ start: false }) === undefined, JSON.stringify({ plan, row }))
    helper.writeHelperModelSetting({ size: 'off' })
    helper.__pinHelperEngineForTest({ found: true })
    helper.__pinHelperServeIoForTest({ entry: join(HOME, 'no-such-engine') })
  }
  check('four choices: off, 2B, 4B, the session\'s local model', JSON.stringify(choices.map(choice => choice.size)) === JSON.stringify(['off', '2b', '4b', 'session']))
  const twoB = choices[1]!
  check("2B is tagged (Mercury's engine) with its memory as an estimate and fits", twoB.label === "2B (Mercury's engine)" && twoB.engine === 'mercury' && twoB.memory === '~5.0 GiB · an estimate' && twoB.fit === 'fits' && twoB.available, JSON.stringify(twoB))
  const fourB = choices[2]!
  check('4B is tagged (llama.cpp) and says pull it first when no 4B is banked', fourB.label === '4B (llama.cpp)' && fourB.engine === 'llamacpp' && fourB.reason === 'pull it first · /localsetup' && !fourB.available, JSON.stringify(fourB))
  check('a banked 4B is offered', helper.helperModelChoices({ usable: 36 * GIB, banked4b: true, session })[2]!.available)
  const sessionChoice = choices[3]!
  check("the session's local model is offered under its server's name, with its bytes in use", sessionChoice.available && sessionChoice.label === "qwen3.5-4b (Mercury's engine)" && sessionChoice.engine === 'mercury' && sessionChoice.memory === '2.8 GiB in use' && sessionChoice.modelId === 'local/qwen3.5-4b', JSON.stringify(sessionChoice))
  const { servedBytes: _given, ...unmeasured } = session!
  const faint = helper.helperModelChoices({ usable: 36 * GIB, banked4b: false, session: { ...unmeasured, servedBytes: 20 * 1024 ** 2 } })[3]!
  const silent = helper.helperModelChoices({ usable: 36 * GIB, banked4b: false, session: unmeasured })[3]!
  check('a figure that would read 0.0 GiB is not written, and a server that gives none has no memory words: the row is the name alone', [faint, silent].every(choice => choice.memory === undefined && helper.helperChoiceWords(choice) === "qwen3.5-4b (Mercury's engine)"), JSON.stringify([faint, silent].map(choice => helper.helperChoiceWords(choice))))
  const noSession = helper.helperModelChoices({ usable: 36 * GIB, banked4b: false, session: undefined })[3]!
  check('no local session model: the row says so', !noSession.available && noSession.reason === helper.HELPER_NO_SESSION_LOCAL_REASON)
  const tight = helper.helperModelChoices({ usable: 3 * GIB, banked4b: true, session: undefined })
  check('a machine too small greys the sizes with does not fit', tight[1]!.fit === 'does not fit' && !tight[1]!.available && tight[2]!.fit === 'does not fit')
  const eightGb = helper.helperModelChoices({ usable: 5.6 * GIB, banked4b: false, session: undefined })
  const smaller = helper.helperModelChoices({ usable: 3 * GIB, banked4b: false, session: undefined, twoBOnDisk: false })
  const noEngine = helper.helperModelChoices({ usable: 3 * GIB, banked4b: false, session: undefined, engine: { found: false, reason: helper.HELPER_2B_NEEDS_LLAMACPP_REASON } })
  check('a size that does not fit is offered no pull and no install: on an 8 GB Mac the 4B\'s words end at does not fit, and so do the 2B\'s where it does not fit', helper.helperChoiceWords(eightGb[2]!) === '4B (llama.cpp) · ~8.0 GiB · an estimate · does not fit' && eightGb[1]!.available && [smaller[1]!, smaller[2]!, noEngine[1]!].every(choice => choice.reason === undefined && helper.helperChoiceWords(choice).endsWith('· an estimate · does not fit')), JSON.stringify([eightGb[2]!, smaller[1]!, smaller[2]!, noEngine[1]!].map(choice => helper.helperChoiceWords(choice))))
  check('the jobs words: titles and summaries, the judge, compaction opt-in with its reason', helper.helperJobsWords(false) === 'titles and summaries ✓ · the judge ✓ · compaction ✗ · a small model can drop details' && helper.helperJobsWords(true) === 'titles and summaries ✓ · the judge ✓ · compaction ✓')
  check('← → skip unavailable rows', helper.nextHelperModelSetting('off', 1, choices) === '2b' && helper.nextHelperModelSetting('2b', 1, choices) === 'session' && helper.nextHelperModelSetting('session', 1, choices) === 'off' && helper.nextHelperModelSetting('off', -1, choices) === 'session')
}

section('§2 the setting: off by default; on, the helper\'s own process answers the default selection of every seat\'s utility calls through utilityCallFor (a named model is itself)')
{
  check('off by default', helper.readHelperModelSetting().size === 'off' && helper.readHelperModelSetting().compaction === false)
  check('helperModelState reports off', JSON.stringify(helper.readHelperModelState()) === JSON.stringify({ enabled: false }))
  check('off: titles ride the seat\'s own model', utility.utilityCallFor('claude-opus-5-5').model === 'claude-opus-5-5' && utility.utilityCallFor('local/qwen3.5-4b').model === 'local/qwen3.5-4b')
  check('off: nothing in the heading', helper.helperHeadingWords() === undefined)
  helper.writeHelperModelSetting({ size: '2b' })
  const state = helper.readHelperModelState()
  check('2B: the state names the engine, the repo and the port of its own process', state.enabled && state.size === '2b' && state.engine === 'mercury' && state.repo === helper.HELPER_2B_REPO && state.repo === 'unsloth/Qwen3.5-2B-GGUF' && state.port === helper2b.port, JSON.stringify(state))
  check('2B: titles, summaries and the judges route to the helper on a local seat and on an Anthropic seat alike (the user turned it on)', utility.utilityCallFor('local/qwen3.5-4b').model === 'local/qwen3.5-2b' && utility.utilityCallFor('claude-opus-5-5').model === 'local/qwen3.5-2b')
  check('2B: the call carries the helper\'s own road: thinking adaptive and the floor of the helper\'s ladder, not the seat\'s', utility.utilityCallFor('claude-opus-5-5').thinkingConfig.type === 'adaptive', JSON.stringify(utility.utilityCallFor('claude-opus-5-5')))
  check('2B: a hook that names the 4B gets the 4B at its own floor, never the slot, on a local seat', utility.utilityCallFor('local/qwen3.5-4b', { named: true }).model === 'local/qwen3.5-4b')
  process.env.MERCURY_MODEL = 'claude-opus-5-5'
  const hostedLabel = utility.labelCallFor()
  check('2B: on an Anthropic seat the default selection is the slot and a named model is itself', utility.utilityCallFor().model === 'local/qwen3.5-2b' && hostedLabel.model === 'local/qwen3.5-2b' && hostedLabel.thinkingConfig.type === 'disabled' && hostedLabel.maxOutputTokensOverride === 1024 && utility.utilityCallFor('local/qwen3.5-4b', { named: true }).model === 'local/qwen3.5-4b' && utility.utilityCallFor('claude-opus-5-5', { named: true }).model === 'claude-opus-5-5', JSON.stringify(hostedLabel))
  process.env.MERCURY_MODEL = 'local/qwen3.5-4b'
  check('2B: on a local seat the default selection is the slot and a named local model is itself', utility.utilityCallFor().model === 'local/qwen3.5-2b' && utility.utilityCallFor('local/qwen3.5-4b', { named: true }).model === 'local/qwen3.5-4b' && utility.utilityCallFor('local/qwen3.5-2b', { named: true }).model === 'local/qwen3.5-2b')
  delete process.env.MERCURY_MODEL
  check('2B: the heading words', helper.helperHeadingWords() === 'helper 2B')
  check('2B: compaction stays on the session model until opted in', helper.helperFoldModelId() === undefined)
  helper.writeHelperModelSetting({ compaction: true })
  check('compaction opt-in routes compaction to the helper', helper.helperFoldModelId() === 'local/qwen3.5-2b')
  const { foldModelFor } = await import('../../src/engine/compaction/autoFold.js')
  const { createUserMessage } = await import('../../src/engine/message-shapes/factories.js')
  const short = [createUserMessage({ content: 'a short history' })]
  const long = [createUserMessage({ content: 'x'.repeat(400_000) })]
  helper.writeHelperModelSetting({ compaction: false })
  check('opt-in off: the seated model folds', foldModelFor(short, 'claude-opus-5-5', { forced: false }).source === 'seated')
  helper.writeHelperModelSetting({ compaction: true })
  const folded = foldModelFor(short, 'claude-opus-5-5', { forced: false })
  check('opt-in on, the helper serving, the history under its window: the helper folds', folded.model === 'local/qwen3.5-2b' && folded.source === 'helper', JSON.stringify(folded))
  const over = foldModelFor(long, 'claude-opus-5-5', { forced: false })
  check('opt-in on, the history past the helper\'s window: the seated model folds and the reason says why', over.model === 'claude-opus-5-5' && over.source === 'seated' && over.reason !== undefined && over.reason.includes('the helper local/qwen3.5-2b\'s window does not hold the history'), JSON.stringify(over))
  helper.writeHelperModelSetting({ size: '2b', compaction: true })
  const onLocal = foldModelFor(short, 'local/qwen3.5-4b', { forced: false })
  check('opt-in on with the session on a serving local model that holds the history: the strongest serving local model folds, not the helper (the plan\'s row 7)', onLocal.model === 'local/qwen3.5-4b' && onLocal.source === 'seated' && onLocal.reason === undefined, JSON.stringify(onLocal))
  const onLocalOver = foldModelFor([createUserMessage({ content: 'x'.repeat(600_000) })], 'local/qwen3.5-4b', { forced: false })
  check('the history past the session model\'s window and the helper\'s: the fold falls through to the existing law', onLocalOver.source !== 'helper', JSON.stringify(onLocalOver))
  helper.writeHelperModelSetting({ size: 'off', compaction: false })
  check('opt-in with the helper off: the seated model folds, no reason', foldModelFor(short, 'claude-opus-5-5', { forced: false }).reason === undefined)
}

section('§2b the helper is its own process beside the session\'s server, started by the product when a session opens with the slot set or with the first small job: role helper, the session model\'s record untouched')
{
  helper.__resetHelperForTest()
  const sessionRecord = { repo: 'unsloth/Qwen3.5-4B-GGUF', name: 'qwen3.5-4b', port: session4b.port, window: 131072, pid: 4242, startedAt: '2026-11-05T00:00:00.000Z', promptCacheGib: 1 }
  const started: Array<Record<string, unknown>> = []
  const stopped: string[] = []
  let helperRecord: { repo: string; name: string; port: number; window: number; pid: number; startedAt: string; promptCacheGib: number } | undefined
  helper.__pinHelperServeSeamForTest(() => ({
    start: async request => {
      started.push({ ...request })
      helperRecord = { repo: request.repo, name: request.name ?? 'x', port: helper2b.port, window: request.window, pid: 777, startedAt: '2026-11-05T00:00:01.000Z', promptCacheGib: 1 }
      return helperRecord
    },
    stop: async name => {
      stopped.push(name)
      helperRecord = undefined
    },
    served: () => (helperRecord === undefined ? [] : [helperRecord]),
  }))
  remembered.forgetEnginePort(helper2b.port)
  await discovery.refreshLocalDiscovery({ force: true })
  helper.writeHelperModelSetting({ size: '2b' })
  check('before the start the helper is not serving and a named model never consults it', helper.readHelperModelState().port === undefined && utility.utilityCallFor('local/qwen3.5-4b', { named: true }).model === 'local/qwen3.5-4b')
  const quiet = async (ms: number): Promise<void> => { await new Promise(resolve => setTimeout(resolve, ms)) }
  const until = async (done: () => boolean, ms = 5_000): Promise<void> => {
    const begun = Date.now()
    while (!done() && Date.now() - begun < ms) await quiet(25)
  }
  process.env.MERCURY_MODEL = 'local/qwen3.5-4b'
  const { armLocalWarm, disarmLocalWarm } = await import('../../src/models/roads/local/localWarm.js')
  helper.__pinHelper2bOnDiskForTest(false)
  armLocalWarm(() => ({ messages: [], systemPrompt: [], tools: [] } as never), { io: { settleMs: 0 } })
  await quiet(500)
  disarmLocalWarm()
  check('a stored 2B that is not available (not on disk) is not started when a local session opens: the start goes through the availability gate', started.length === 0, JSON.stringify(started))
  helper.__pinHelper2bOnDiskForTest(true)
  armLocalWarm(() => ({ messages: [], systemPrompt: [], tools: [] } as never), { io: { settleMs: 0 } })
  const startedBy = Date.now()
  await until(() => started.length > 0)
  disarmLocalWarm()
  delete process.env.MERCURY_MODEL
  check('a local session opening with the slot set starts the helper itself: no start after the unavailable open, one start after the warm-up settle armed with the 2B available (the trigger is the settle)', started.length === 1, JSON.stringify(started))
  console.log(`  the start the seam saw: role=${started[0]?.role} name=${started[0]?.name} · recorded after armLocalWarm on the 4B seat, ${Date.now() - startedBy} ms after arming`)
  const request = started[0]
  check('the helper started once, with role helper, its own name, window, port and prompt cache', started.length === 1 && request?.role === 'helper' && request.name === 'qwen3.5-2b' && request.repo === helper.HELPER_2B_REPO && request.window === 32768 && request.promptCacheGib === 1 && typeof request.port === 'number', JSON.stringify(request))
  check('the session model\'s record is untouched (never stopped)', stopped.length === 0 && sessionRecord.port === session4b.port)
  check('the helper\'s served record is its own', helper.helperServedRecord()?.name === 'qwen3.5-2b' && helper.helperServedRecord()?.port === helper2b.port)
  check('after the start the helper answers the local seat\'s small jobs', helper.readHelperModelState().port === helper2b.port && utility.utilityCallFor('local/qwen3.5-4b').model === 'local/qwen3.5-2b')
  await helper.stopHelperServing()
  check('stopping the helper stops only the helper\'s name through its role', JSON.stringify(stopped) === JSON.stringify(['qwen3.5-2b']) && helper.helperServedRecord() === undefined)
  remembered.forgetEnginePort(helper2b.port)
  await discovery.refreshLocalDiscovery({ force: true })
  process.env.MERCURY_MODEL = 'claude-opus-5-5'
  armLocalWarm(() => ({ messages: [], systemPrompt: [], tools: [] } as never), { io: { settleMs: 0 } })
  const cloudStartedBy = Date.now()
  while (started.length < 2 && Date.now() - cloudStartedBy < 5_000) await new Promise(resolve => setTimeout(resolve, 25))
  disarmLocalWarm()
  delete process.env.MERCURY_MODEL
  check('a cloud session opening with the slot set starts the helper too: the setting is the user\'s choice on every road', started.length === 2 && started[1]?.role === 'helper' && started[1].name === 'qwen3.5-2b', JSON.stringify(started))
  await helper.stopHelperServing()
  remembered.forgetEnginePort(helper2b.port)
  await discovery.refreshLocalDiscovery({ force: true })
  check('the helper stopped and nothing is serving before the first small job', helper.readHelperModelState().port === undefined && started.length === 2)
  process.env.MERCURY_MODEL = 'claude-opus-5-5'
  const firstJob = utility.utilityCallFor()
  check('the first small job with the setting on and nothing serving runs on the seat\'s model (never blocked on a model load)', firstJob.model === 'claude-opus-5-5', JSON.stringify(firstJob))
  await until(() => started.length > 2)
  check('that job fired the start once: role helper, the 2B by name', started.length === 3 && started[2]?.role === 'helper' && started[2].name === 'qwen3.5-2b', JSON.stringify(started))
  await until(() => helper.readHelperModelState().port === helper2b.port)
  const secondJob = utility.utilityCallFor()
  await quiet(300)
  check('the next small job rides the helper, and no second start fired', secondJob.model === 'local/qwen3.5-2b' && started.length === 3, JSON.stringify({ secondJob, started }))
  delete process.env.MERCURY_MODEL
  await helper.stopHelperServing()
  helper.__pinHelperServeSeamForTest(undefined)
  helper.writeHelperModelSetting({ size: 'off', compaction: false })
  remembered.forgetEnginePort(helper2b.port)
  await discovery.refreshLocalDiscovery({ force: true })
}

section('§2c a start the engine refuses is told by /health in every process of the home, for as long as the process that met it lives, and until a start succeeds')
{
  const REFUSAL = '4.6 GiB needed · 1.1 GiB free'
  const failureFile = join(HOME, 'local-engine', 'helper-failure.json')
  const refusing = `{ start: async () => { throw new Error(${JSON.stringify(REFUSAL)}) }, stop: async () => undefined, served: () => [] }`
  const otherProcess = `
    globalThis.MACRO = { VERSION: '1.0.0' }
    const helper = await import(${JSON.stringify(join(REPO, 'src/models/roads/local/helperModel.ts'))})
    const config = await import(${JSON.stringify(join(REPO, 'src/platform/config/globalConfig.ts'))})
    config.enableConfigs()
    helper.__pinHelperServeIoForTest({ entry: ${JSON.stringify(join(HOME, 'no-such-engine'))} })
    helper.__pinHelper2bOnDiskForTest(true)
    helper.__pinHelperEngineForTest({ found: true })
    helper.__pinHelperServeSeamForTest(() => (${refusing}))
    await helper.ensureHelperServing()
    process.stdout.write('refused')
    process.stdin.resume()
  `
  helper.__resetHelperForTest()
  helper.writeHelperModelSetting({ size: '2b' })
  const untried = await helper.readHelperHealth()
  check('before any start the row is a fact: starting when first needed', untried?.status === 'info' && untried.evidence.startsWith("2B (Mercury's engine) · starting when first needed · "), JSON.stringify(untried))
  const session = spawn(process.execPath, ['-e', otherProcess], { env: process.env, stdio: ['pipe', 'pipe', 'ignore'] })
  const refused = await new Promise<boolean>(resolve => {
    session.stdout.once('data', () => resolve(true))
    session.once('exit', () => resolve(false))
  })
  const told = await helper.readHelperHealth()
  check("a session's own process is refused its start, and this process's row says so with the engine's words and the fix", refused && told?.status === 'warn' && told.evidence === `2B (Mercury's engine) · ${REFUSAL}` && told.fix === '/config → Helper model', JSON.stringify({ refused, told }))
  const ended = new Promise<void>(resolve => session.once('exit', () => resolve()))
  session.kill()
  await ended
  const after = await helper.readHelperHealth()
  check('that process gone, its failure is no longer told: the row is starting when first needed again', after?.status === 'info' && after.evidence.includes('starting when first needed'), JSON.stringify(after))
  helper.writeHelperModelSetting({ size: '4b' })
  await helper.ensureHelperServing()
  helper.writeHelperModelSetting({ size: '2b' })
  const otherSize = await helper.readHelperHealth()
  check("a refusal met for one size is never told under another's label: the 4B's failed start leaves the 2B's row at starting when first needed", otherSize?.status === 'info' && otherSize.evidence.includes('starting when first needed'), JSON.stringify(otherSize))
  let refuse = true
  helper.__pinHelperServeSeamForTest(() => ({
    start: async request => {
      if (refuse) throw new Error(REFUSAL)
      return { repo: request.repo, name: request.name ?? 'x', port: helper2b.port, window: request.window, pid: 777, startedAt: '2026-12-06T17:00:00.000Z', promptCacheGib: 1 }
    },
    stop: async () => undefined,
    served: () => [],
  }))
  await helper.ensureHelperServing()
  const own = await helper.readHelperHealth()
  refuse = false
  await helper.ensureHelperServing()
  const served = await helper.readHelperHealth()
  check('refused in this process the row says the same, and the start that then succeeds takes the failure away: the row names the helper serving and no record is left', own?.status === 'warn' && own.evidence === `2B (Mercury's engine) · ${REFUSAL}` && served?.status === 'ok' && served.evidence.startsWith(`2B (Mercury's engine) · qwen3.5-2b on 127.0.0.1:${helper2b.port} · `) && !existsSync(failureFile), JSON.stringify({ own, served, left: existsSync(failureFile) }))
  await helper.stopHelperServing()
  helper.__pinHelperServeSeamForTest(undefined)
  helper.writeHelperModelSetting({ size: 'off' })
  helper.__resetHelperForTest()
  remembered.forgetEnginePort(helper2b.port)
  await discovery.refreshLocalDiscovery({ force: true })
}

const React = await import('react')
const { Box } = await import('../../src/screen/themedRenderer.js')
const { AppStateProvider } = await import('../../src/screen/app-state/AppState.js')
const { ThemeProvider } = await import('../../src/screen/theme/ThemeProvider.js')
const { SettingsPopupSlot } = await import('../../src/screen/overlays/SettingsPopupSlot.js')
const store = await import('../../src/screen/cockpit/settingsPopup.js')
const { configPopupRequest } = await import('../../src/commands/config/config.js')
const { CONFIG_POPUP_HINT, CONFIG_ROW_MARK } = await import('../../src/screen/settings/Config.js')

async function mount(columns: number, rows: number): Promise<Mounted> {
  const element = React.createElement(
    AppStateProvider as never,
    {},
    React.createElement(ThemeProvider as never, {}, React.createElement(Box, { flexDirection: 'column', width: columns, height: rows }, React.createElement(SettingsPopupSlot, { overlay: true }))),
  )
  const m = await mountOffscreen(element, columns, rows)
  store.openSettingsPopup(configPopupRequest({ messages: [], options: {} } as never))
  await waitFor(() => m.screen().includes(CONFIG_POPUP_HINT.slice(-20)), 4000)
  await settle(150)
  return m
}
const save = (name: string, m: Mounted): void => {
  if (frameDir) writeFileSync(join(frameDir, `${name}.txt`), m.lines().join('\n') + '\n')
}
const rowOf = (m: Mounted, label: string): string => m.lines().find(line => line.includes(label)) ?? ''
const flatScreen = (m: Mounted): string => m.lines().map(line => line.replace(/^\s*│\s?/, '').replace(/\s*│\s*$/, '').trim()).filter(line => line !== '').join(' ')
const selectedLabel = (m: Mounted): string => ((m.lines().find(line => line.includes(`${CONFIG_ROW_MARK} `)) ?? '').split(`${CONFIG_ROW_MARK} `)[1] ?? '').split(/\s{2,}/)[0]?.trim() ?? ''

section('§3 the /config rows at 120x40: off → 2B → off, and the compaction row; stepping the row writes the setting and starts nothing')
{
  const started: Array<Record<string, unknown>> = []
  helper.__pinHelperServeSeamForTest(() => ({
    start: async request => {
      started.push({ ...request })
      return { repo: request.repo, name: request.name ?? 'x', port: helper2b.port, window: request.window, pid: 777, startedAt: '2026-11-05T00:00:01.000Z', promptCacheGib: 1 }
    },
    stop: async () => undefined,
    served: () => [],
  }))
  const m = await mount(120, 40)
  m.push('helper model')
  await settle(200)
  m.push(KEY.enter)
  await settle(200)
  check('the search lands on the Helper model row', selectedLabel(m) === 'Helper model', selectedLabel(m))
  check('off by default, the choices listed under the row with their engines', rowOf(m, 'Helper model ').includes('off') && flatScreen(m).includes("2B (Mercury's engine)") && flatScreen(m).includes('4B (llama.cpp)'), flatScreen(m).slice(0, 400))
  check('the compaction row stands beside with its reason', rowOf(m, 'Helper model for compaction').includes('off · a small model can drop details'), rowOf(m, 'Helper model for compaction'))
  save('config-helper-model-off-120x40', m)
  m.push(KEY.right)
  await settle(500)
  check("→ chooses 2B (Mercury's engine) with its memory", rowOf(m, 'Helper model ').includes("2B (Mercury's engine) · ~5.0 GiB · an estimate"), rowOf(m, 'Helper model '))
  check('the line under the row says when the helper starts and what it costs, then the jobs words', flatScreen(m).includes('starts with the next small job · ~5.0 GiB · an estimate · titles and summaries ✓ · the judge ✓ · compaction ✗ · a small model can drop details'), flatScreen(m).slice(0, 600))
  check('the setting is written', helper.readHelperModelSetting().size === '2b')
  check('stepping the row to 2B starts nothing: the seam saw no start', started.length === 0, JSON.stringify(started))
  save('config-helper-model-2b-120x40', m)
  m.push(KEY.right)
  await settle(300)
  check('→ again skips the unavailable 4B and the absent session model, back to off', rowOf(m, 'Helper model ').includes('off') && helper.readHelperModelSetting().size === 'off', rowOf(m, 'Helper model '))
  m.push(KEY.down)
  await settle(150)
  m.push(KEY.right)
  await settle(300)
  check('→ on the compaction row opts in and keeps the reason', rowOf(m, 'Helper model for compaction').includes('on · a small model can drop details') && helper.readHelperModelSetting().compaction === true, rowOf(m, 'Helper model for compaction'))
  save('config-helper-model-compaction-120x40', m)
  m.push(KEY.esc)
  await settle(100)
  m.unmount()
  check('the whole visit started nothing', started.length === 0, JSON.stringify(started))
  helper.__pinHelperServeSeamForTest(undefined)
  helper.__resetHelperForTest()
}

section("§4 Mercury's engine has its own /health row: what it found, what it serves and what to do when there is no llama.cpp, every word of a path or a platform from the seam given")
{
  const { fakeWorld, METAL_DEVICES } = await import('../local-engine/fixtures/world.ts')
  const { fakeLlamaEnv } = await import('../local-engine/fixtures/fake-llama-server.ts')
  const { LLAMACPP_RELEASE } = await import('../../src/models/local-engine/server/identity.js')
  const { QWEN_2B_GGUF, ENGINE_CHECKPOINTS } = await import('../../src/models/local-engine/server/models.js')
  const fourB = ENGINE_CHECKPOINTS.find(point => point.shortName === 'qwen3.5-4b')!
  const tag = LLAMACPP_RELEASE.build
  const row = helper.readEngineHealth
  const noCard = async (): Promise<Record<string, never>> => ({})
  const glibc = (version: string | undefined) => async (): Promise<string | undefined> => version
  const mac = fakeWorld('engine-health-mac', { env: { ...fakeLlamaEnv(LLAMACPP_RELEASE), FAKE_LLAMA_DEVICES: METAL_DEVICES } })
  const macIo = { env: mac.env, home: mac.home, platform: 'darwin' as const, arch: 'arm64' }
  const idle = await row({ ...macIo, served: [] })
  check('a llama.cpp found and nothing served is a fact, not a fault: its build, its GPU and the way to serve', idle.status === 'info' && idle.evidence === `llama.cpp ${tag} · Metal · nothing served` && idle.fix === '/model', JSON.stringify(idle))
  const serving = await row({ ...macIo, served: [{ repo: fourB.repo, name: fourB.shortName, port: 8080, window: 32_768, pid: 1, startedAt: '2026-12-06T16:00:00.000Z', promptCacheGib: 1, backend: 'metal', kv: 'f16' }] })
  check('serving, the row names the model, its address, its window, the llama.cpp and where it runs', serving.status === 'ok' && serving.evidence === `qwen3.5-4b on 127.0.0.1:8080 · 32k · llama.cpp ${tag} · Metal` && serving.fix === undefined, JSON.stringify(serving))
  const bare = fakeWorld('engine-health-bare', { ggufSeeds: [QWEN_2B_GGUF.gguf] })
  const bareIo = { env: { ...bare.env, PATH: '/usr/bin:/bin' }, home: bare.home, platform: 'linux' as const, drivers: noCard, served: [] }
  const ubuntu = await row({ ...bareIo, arch: 'arm64', glibc: glibc('2.39') })
  check('Linux with a checkpoint pulled and no llama-server, where a pinned build can start: a warning, and /model installs it', ubuntu.status === 'warn' && ubuntu.evidence === 'llama.cpp is not installed' && ubuntu.fix === `/model installs release ${tag}`, JSON.stringify(ubuntu))
  const debian = await row({ ...bareIo, arch: 'arm64', glibc: glibc('2.36') })
  check('Debian 12 on ARM: the same warning, and the fix is what the machine needs, its folder from the home given and not from the machine the proof runs on', debian.status === 'warn' && debian.evidence === 'llama.cpp is not installed' && debian.fix === `needs a llama-server built from the tag ${tag} on PATH, or in ${join(bare.home, '.local', 'share', 'mercury-host', 'runtime', 'llama.cpp', 'build', 'bin')} · llama.cpp ${tag} needs glibc 2.38 on linux arm64 and this machine has glibc 2.36 · then /model again`, JSON.stringify(debian))
  const loaderLine = 'llama-server: error while loading shared libraries: libgomp.so.1: cannot open shared object file: No such file or directory'
  const broken = join(bare.root, 'broken')
  mkdirSync(broken, { recursive: true })
  writeFileSync(join(broken, 'llama-server'), `#!/bin/sh\necho "${loaderLine}" >&2\nexit 127\n`, { mode: 0o755 })
  const unstartable = process.platform === 'win32' ? undefined : await row({ ...bareIo, env: { ...bare.env, PATH: `${broken}:/usr/bin:/bin` }, arch: 'arm64', glibc: glibc('2.39') })
  check("a llama-server the loader refuses (Ubuntu 24.04 as pulled) is named with the loader's own line, the library's name whole", unstartable === undefined || (unstartable.status === 'warn' && unstartable.evidence === `${join(broken, 'llama-server')} does not start on this machine (${loaderLine})` && unstartable.fix === `/model installs release ${tag}`), JSON.stringify(unstartable))
  const untouched = fakeWorld('engine-health-untouched')
  const reads: string[] = []
  const counted = { drivers: async (): Promise<Record<string, never>> => { reads.push('drivers'); return {} }, glibc: async (): Promise<string> => { reads.push('glibc'); return '2.39' } }
  const never = await row({ env: { ...untouched.env, PATH: '/usr/bin:/bin' }, home: untouched.home, platform: 'linux', arch: 'x64', ...counted, served: [] })
  const neverRead = reads.splice(0)
  const pulledToo = await row({ ...bareIo, arch: 'x64', ...counted })
  check("on a machine where nothing was pulled for the engine the absence is a fact and never a warning, and the row costs a hosted-only session nothing: the machine's graphics drivers and glibc are not read for it (nvidia-smi, vulkaninfo and getconf start only in that read), and the way on is /model, which reads them when it is opened; with a checkpoint on disk they are read, once each, for the fix", never.status === 'info' && never.evidence === 'llama.cpp is not installed' && never.fix === '/model' && neverRead.length === 0 && pulledToo.status === 'warn' && pulledToo.fix === `/model installs release ${tag}` && reads.join(' ') === 'drivers glibc', JSON.stringify({ never, neverRead, pulledToo, reads }))
  const { helperModelHealthChecks, localEngineHealthChecks } = await import('../../src/platform/health/healthReport.js')
  const mounted = await localEngineHealthChecks()
  check("health mounts it as one row, Mercury's engine, beside the helper's", mounted.length === 1 && mounted[0]!.id === 'local-engine' && mounted[0]!.label === "Mercury's engine" && typeof helperModelHealthChecks === 'function', JSON.stringify(mounted.map(spec => [spec.id, spec.label])))
}

for (const s of [helper2b.server, session4b.server]) s.close()
await finish()
