#!/usr/bin/env bun
;(globalThis as Record<string, unknown>).MACRO = { VERSION: '1.0.0' }

import { spawn, type ChildProcess } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { createInterface } from 'node:readline'
import { PassThrough, Readable, Writable } from 'node:stream'

const ROOT = resolve(import.meta.dir, '..', '..')
const DIST = join(ROOT, 'dist', 'mercury.mjs')
const scratch = mkdtempSync(join(tmpdir(), 'acp-asks-nothing-'))
const project = join(scratch, 'project')
mkdirSync(project)
process.env.MERCURY_CONFIG_DIR = join(scratch, 'home')
process.env.MERCURY_CREDENTIAL_STORE = 'file'
process.env.MERCURY_LOCAL_PROBE_TARGETS = 'none'
delete process.env.MERCURY_HOME
delete process.env.MERCURY_MODEL

let failures = 0
let sectionFixWhere = ''
function check(label: string, cond: boolean, detail = ''): void {
  if (!cond) failures++
  console.log(`  [${cond ? 'PASS' : 'FAIL'}] ${label}${!cond && detail ? ` — ${detail}` : ''}${!cond && sectionFixWhere ? ` — change: ${sectionFixWhere}` : ''}`)
}
function section(t: string, fixWhere: string): void {
  sectionFixWhere = fixWhere
  console.log('\n' + '─'.repeat(76) + '\n' + t)
}
const j = (v: unknown): string => JSON.stringify(v)
const sleep = (ms: number): Promise<void> => new Promise(done => setTimeout(done, ms))
const until = async (cond: () => boolean, ms: number): Promise<boolean> => {
  const deadline = Date.now() + ms
  while (Date.now() < deadline) {
    if (cond()) return true
    await sleep(20)
  }
  return cond()
}
const timed = async <T>(work: Promise<T>): Promise<{ value: T; ms: number }> => {
  const began = Date.now()
  const value = await work
  return { value, ms: Date.now() - began }
}

if (!existsSync(DIST)) {
  console.log(`❌ ${DIST} absent — build first`)
  process.exit(1)
}
const guard = setTimeout(() => {
  console.log('\n❌ TIMEOUT — the proof exceeded 240s: session/new or session/load in src/integrations/acp/server/sessionRequests.ts waited on a runner that never answered')
  process.exit(1)
}, 240_000)
guard.unref?.()
const children: ChildProcess[] = []
process.on('exit', () => {
  for (const child of children) child.kill('SIGKILL')
  rmSync(scratch, { recursive: true, force: true })
})

const { ALL_PROVIDER_CREDENTIAL_ENV_VARS } = await import('../../src/models/sign-in/credentials/credentialEnvSpellings.ts')
for (const name of ALL_PROVIDER_CREDENTIAL_ENV_VARS) delete process.env[name]
const UNROUTED = 'http://127.0.0.1:9/stand-in'
const CATALOGUE_PROVIDERS: Record<string, string[]> = {
  DEEPSEEK_API_KEY: ['MERCURY_DEEPSEEK_API_BASE'],
  ZAI_API_KEY: ['MERCURY_ZAI_API_BASE', 'MERCURY_ZAI_CODING_API_BASE'],
  OPENROUTER_API_KEY: ['MERCURY_OPENROUTER_API_BASE'],
}
for (const [key, bases] of Object.entries(CATALOGUE_PROVIDERS)) {
  process.env[key] = 'stand-in-key-not-a-real-key-0000000000'
  for (const base of bases) process.env[base] = UNROUTED
}
const asked: string[] = []
globalThis.fetch = (async (input: RequestInfo | URL): Promise<Response> => {
  asked.push(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url)
  return new Response(j({ data: [] }), { status: 200, headers: { 'content-type': 'application/json' } })
}) as typeof fetch

const { enableConfigs } = await import('../../src/platform/settings/config.ts')
enableConfigs()
const acp = await import('@agentclientprotocol/sdk')
const { runAcpServer } = await import('../../src/integrations/acp/acpServer.ts')

const HOLD_MS = 1_500
const modelFile = join(scratch, 'runner-model.txt')
const runnerSource = (kind: 'offers' | 'silent' | 'dies'): string => `import { createInterface } from 'node:readline'
import { readFileSync } from 'node:fs'
if (${j(kind)} === 'dies') process.exit(3)
const send = value => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...value }) + '\\n')
const arg = name => process.argv[process.argv.indexOf(name) + 1]
let model = readFileSync(${j(modelFile)}, 'utf8').trim()
createInterface({ input: process.stdin }).on('line', line => {
  const message = JSON.parse(line)
  if (message.id === undefined) return
  if (message.method === 'initialize') {
    const offer = ${j(kind)} === 'offers' && message.params.capabilities.models === true ? { model, models: [{ value: 'stub-one', name: 'Stub One' }, { value: 'stub-two', name: 'Stub Two' }] } : {}
    setTimeout(() => send({ id: message.id, result: { protocol: 1, runner: { version: 'stand-in', pid: process.pid }, session_id: arg(process.argv.includes('--resume') ? '--resume' : '--session-id'), ...offer } }), ${HOLD_MS})
  } else if (message.method === 'session/set_mode') send({ id: message.id, result: { mode: message.params.mode } })
  else if (message.method === 'session/set_model') {
    model = message.params.model
    send({ id: message.id, result: { model, at: 'now' } })
  } else send({ id: message.id, error: { code: -32601, message: 'the stand-in runner has no such method' } })
})
`
const runnerOf = (kind: 'offers' | 'silent' | 'dies'): string => {
  const path = join(scratch, `runner-${kind}.mjs`)
  writeFileSync(path, runnerSource(kind))
  return path
}
const node = process.execPath.includes('bun') ? 'node' : process.execPath

type ConfigOption = { id: string; currentValue?: unknown; options?: Array<{ value: string; name: string }> }
type Editor = {
  agent: InstanceType<typeof acp.ClientContext>
  modelsTold: Array<{ sessionId: string; model: unknown }>
  close: () => Promise<void>
}
const modelOf = (options: readonly ConfigOption[] | null | undefined): ConfigOption | undefined => (options ?? []).find(option => option.id === 'model')
const setOption = (e: Editor, sessionId: string, configId: string, value: string): Promise<{ options: ConfigOption[]; refusal: string }> =>
  e.agent.request('session/set_config_option', { sessionId, configId, value }).then(
    (answer: { configOptions?: ConfigOption[] | null }) => ({ options: answer.configOptions ?? [], refusal: '' }),
    (error: unknown) => ({ options: [], refusal: j(error) }),
  )

async function editor(kind: 'offers' | 'silent' | 'dies'): Promise<Editor> {
  const toServer = new PassThrough()
  const fromServer = new PassThrough()
  const served = runAcpServer({ input: toServer, output: fromServer, entry: { node, script: runnerOf(kind) } })
  const modelsTold: Editor['modelsTold'] = []
  const conn = acp
    .client({ name: 'asks-nothing-proof' })
    .onNotification('session/update', ctx => {
      const update = ctx.params.update
      if (update.sessionUpdate === 'config_option_update') modelsTold.push({ sessionId: String(ctx.params.sessionId), model: modelOf(update.configOptions as ConfigOption[])?.currentValue })
    })
    .connect(acp.ndJsonStream(Writable.toWeb(toServer) as WritableStream<Uint8Array>, Readable.toWeb(fromServer) as ReadableStream<Uint8Array>))
  await conn.agent.request('initialize', { protocolVersion: acp.PROTOCOL_VERSION, clientCapabilities: { fs: { readTextFile: false, writeTextFile: false } } })
  return {
    agent: conn.agent,
    modelsTold,
    close: async () => {
      conn.close()
      toServer.end()
      await Promise.race([served, sleep(5_000)])
    },
  }
}

section(
  '§1 a runner that says its model and its models at its start: the first session/new waits for it and carries them; the next answers at once from what the last runner said, and is corrected when its own runner says otherwise',
  'settleModelOffer in src/integrations/acp/server/sessionRequests.ts, rememberedOffer and adoptRunnerStart in src/integrations/acp/server/modes.ts, and `started` in src/integrations/acp/childSession.ts',
)
{
  writeFileSync(modelFile, 'stub-one\n')
  const e = await editor('offers')
  const first = await timed(e.agent.request('session/new', { cwd: project, mcpServers: [] }))
  const option = modelOf(first.value.configOptions as ConfigOption[])
  check('the first session/new holds its answer until its runner has started', first.ms >= HOLD_MS - 200, `${first.ms} ms against a runner that answers after ${HOLD_MS} ms`)
  check('its model option is the runner\'s own: the model it said, the two models it listed', option?.currentValue === 'stub-one' && j(option.options) === j([{ value: 'stub-one', name: 'Stub One' }, { value: 'stub-two', name: 'Stub Two' }]), j(option))
  const mode = await setOption(e, first.value.sessionId, 'permission-mode', 'implement')
  check('a mode change answers both options', j(mode.options.map(o => [o.id, o.currentValue])) === j([['permission-mode', 'implement'], ['model', 'stub-one']]), j(mode.options.map(o => [o.id, o.currentValue])) + mode.refusal)
  const set = await setOption(e, first.value.sessionId, 'model', 'stub-two')
  check('a model set goes to the runner and its answer is the option\'s new value', modelOf(set.options)?.currentValue === 'stub-two', j(modelOf(set.options)?.currentValue) + set.refusal)
  writeFileSync(modelFile, 'stub-two\n')
  const second = await timed(e.agent.request('session/new', { cwd: project, mcpServers: [] }))
  const remembered = modelOf(second.value.configOptions as ConfigOption[])
  check('the second session/new does not wait for its runner', second.ms < HOLD_MS / 2, `${second.ms} ms`)
  check('it answers what the last new session\'s runner said', remembered?.currentValue === 'stub-one' && (remembered.options ?? []).length === 2, j(remembered))
  check('its own runner said another model: a config_option_update carries it', await until(() => e.modelsTold.some(told => told.sessionId === second.value.sessionId && told.model === 'stub-two'), 15_000), j(e.modelsTold))
  const loaded = await timed(e.agent.request('session/load', { sessionId: first.value.sessionId, cwd: project, mcpServers: [] }))
  check('a session the server holds is answered from its own state', modelOf(loaded.value.configOptions as ConfigOption[])?.currentValue === 'stub-two', j(loaded.value.configOptions))
  await sleep(500)
  check(`the server process asked no provider anything (initialize, session/new, a mode change, a model set, session/new again, session/load; keys of ${Object.keys(CATALOGUE_PROVIDERS).length} catalogue providers in its environment)`, asked.length === 0, j(asked))
  await e.close()
}

section(
  '§2 a runner that says nothing of models (another build\'s): session/new answers as 1.1.1 does, and only the first one waits to learn it',
  'adoptRunnerStart in src/integrations/acp/server/modes.ts (a runner that answered without models is remembered as offering none) and configOptionsFor beside it',
)
{
  const e = await editor('silent')
  const first = await timed(e.agent.request('session/new', { cwd: project, mcpServers: [] }))
  check('no model option is answered', j((first.value.configOptions as ConfigOption[]).map(o => o.id)) === j(['permission-mode']), j(first.value.configOptions))
  const second = await timed(e.agent.request('session/new', { cwd: project, mcpServers: [] }))
  check('the next session/new answers at once, with no model option', second.ms < HOLD_MS / 2 && j((second.value.configOptions as ConfigOption[]).map(o => o.id)) === j(['permission-mode']), `${second.ms} ms ${j(second.value.configOptions)}`)
  const { refusal } = await setOption(e, first.value.sessionId, 'model', 'stub-two')
  check('a model set is an unknown option there, and names the one option', refusal.includes('options: permission-mode') && !refusal.includes('permission-mode, model'), refusal)
  await e.close()
}

section(
  '§3 a runner that ends before it answers: session/new answers as 1.1.1 does and does not hang',
  '`started` in src/integrations/acp/childSession.ts (a start that failed settles as not answered) and settleModelOffer in src/integrations/acp/server/sessionRequests.ts',
)
{
  const e = await editor('dies')
  const first = await timed(e.agent.request('session/new', { cwd: project, mcpServers: [] }))
  check('session/new answers, with no model option', first.ms < 10_000 && j((first.value.configOptions as ConfigOption[]).map(o => o.id)) === j(['permission-mode']), `${first.ms} ms ${j(first.value.configOptions)}`)
  await e.close()
}
check('across the three scenes the server process asked no provider anything', asked.length === 0, j(asked))

const builtEnv = (extra: NodeJS.ProcessEnv): NodeJS.ProcessEnv => {
  const env: NodeJS.ProcessEnv = { ...process.env, HOME: scratch, TERM: 'dumb', ...extra }
  for (const name of ['ZAI_API_KEY', 'OPENROUTER_API_KEY']) delete env[name]
  return env
}

section(
  '§4 the built runner, asked by a host that says nothing of models, answers initialize with the four members 1.1.1 answers; asked, it adds its model and its models',
  'the initialize handler in src/daemon/runner/boot/openWireDoor.ts and initializeResultOf in src/daemon/runner/runnerMethods.ts',
)
{
  const answerTo = async (capabilities: Record<string, boolean>): Promise<Record<string, unknown>> => {
    const runner = spawn(node, [DIST, 'runner', '--mode', 'default', '--session-id', crypto.randomUUID()], { cwd: project, stdio: ['pipe', 'pipe', 'inherit'], env: builtEnv({ MERCURY_DISABLE_NONESSENTIAL_TRAFFIC: '1' }) })
    children.push(runner)
    const lines = createInterface({ input: runner.stdout! })
    const answered = new Promise<Record<string, unknown>>(done => {
      lines.on('line', line => {
        const message = JSON.parse(line) as { id?: number; result?: Record<string, unknown> }
        if (message.id === 1 && message.result !== undefined) done(message.result)
      })
    })
    runner.stdin!.write(j({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocol: 1, host: { name: 'proof', version: '0' }, capabilities } }) + '\n')
    const result = await Promise.race([answered, sleep(120_000).then(() => ({ timeout: true }))])
    runner.kill('SIGKILL')
    return result
  }
  const unasked = await answerTo({ holds_asks: true, elicitation: false, partial_rows: false })
  check('unasked: protocol, runner, session_id, file_checkpoints and nothing else', j(Object.keys(unasked).sort()) === j(['file_checkpoints', 'protocol', 'runner', 'session_id']), j(Object.keys(unasked)))
  const asking = await answerTo({ holds_asks: true, elicitation: false, partial_rows: false, models: true })
  const models = (asking.models ?? []) as Array<{ value: string; name: string }>
  check('asked: a model, and models that each carry a value and a name, none of them a sign-in row', typeof asking.model === 'string' && models.length > 0 && models.every(row => row.value !== '' && row.name !== '' && !row.value.startsWith('__')), j({ model: asking.model, models: models.slice(0, 4) }))
}

section(
  '§5 the built `mercury acp` and its runner against a loopback stand-in for a provider\'s catalogue: with the traffic switch on, nothing asks it',
  'the catalogue reads stay behind the one gate (src/models/roads/catalogueGate.ts); src/integrations/acp/server/ must build no model list of its own',
)
{
  const hits: string[] = []
  const catalogue = createServer((request, response) => {
    hits.push(`${request.method} ${request.url}`)
    response.writeHead(200, { 'content-type': 'application/json' })
    response.end(j({ data: [] }))
  })
  await new Promise<void>(done => catalogue.listen(0, '127.0.0.1', done))
  const base = `http://127.0.0.1:${(catalogue.address() as AddressInfo).port}`
  const startOne = async (extra: NodeJS.ProcessEnv): Promise<number> => {
    hits.length = 0
    const server = spawn(node, [DIST, 'acp'], { cwd: project, stdio: ['pipe', 'pipe', 'inherit'], env: builtEnv({ MERCURY_DEEPSEEK_API_BASE: base, ...extra }) })
    children.push(server)
    const conn = acp.client({ name: 'asks-nothing-proof' }).onNotification('session/update', () => {}).connect(acp.ndJsonStream(Writable.toWeb(server.stdin!) as WritableStream<Uint8Array>, Readable.toWeb(server.stdout!) as ReadableStream<Uint8Array>))
    await conn.agent.request('initialize', { protocolVersion: acp.PROTOCOL_VERSION, clientCapabilities: { fs: { readTextFile: false, writeTextFile: false } } })
    const created = await conn.agent.request('session/new', { cwd: project, mcpServers: [] })
    await sleep(2_000)
    await conn.agent.request('session/close', { sessionId: created.sessionId })
    conn.close()
    server.stdin!.end()
    await until(() => server.exitCode !== null || server.signalCode !== null, 10_000)
    return hits.length
  }
  const open = await startOne({})
  check('the scene stands: with the switch off the runner reads the catalogue from the stand-in', open >= 1, `${open} requests`)
  const off = await startOne({ MERCURY_DISABLE_NONESSENTIAL_TRAFFIC: '1', DO_NOT_TRACK: '1' })
  check('with MERCURY_DISABLE_NONESSENTIAL_TRAFFIC=1 the whole process tree asks it nothing', off === 0, j(hits))
  await new Promise<void>(done => catalogue.close(() => done()))
}

console.log(`\nACP server asks nothing: ${failures} failure(s)`)
clearTimeout(guard)
process.exit(failures ? 1 : 0)
