#!/usr/bin/env bun
;(globalThis as Record<string, unknown>).MACRO = { VERSION: '1.0.0' }

import { type ChildProcess } from 'node:child_process'
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { Readable, Writable } from 'node:stream'
import { endProcessGroup, spawnInOwnGroup } from '../lib/processGroup.ts'

const ROOT = resolve(import.meta.dir, '..', '..')
const DIST = join(ROOT, 'dist', 'mercury.mjs')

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
const until = async (cond: () => boolean, ms: number): Promise<boolean> => {
  const deadline = Date.now() + ms
  while (Date.now() < deadline) {
    if (cond()) return true
    await new Promise(r => setTimeout(r, 20))
  }
  return cond()
}
const errorOf = async (work: Promise<unknown>): Promise<{ code?: number; message?: string; data?: unknown } | null> => {
  try {
    await work
    return null
  } catch (error) {
    const e = error as { code?: number; message?: string; data?: unknown }
    return { code: e.code, message: e.message, data: e.data }
  }
}

if (!existsSync(DIST)) {
  console.log(`❌ ${DIST} absent — build first`)
  process.exit(1)
}
const guard = setTimeout(() => {
  console.log('\n❌ TIMEOUT — the proof exceeded 240s: a request to `node dist/mercury.mjs acp` did not answer (src/integrations/acp/server/sessionRequests.ts)')
  process.exit(1)
}, 240_000)
guard.unref?.()

const home = mkdtempSync(join(tmpdir(), 'acp-model-home-'))
const projDir = mkdtempSync(join(tmpdir(), 'acp-model-proj-'))
const configHome = join(home, '.mercury')
const servers: ChildProcess[] = []
process.on('exit', () => {
  for (const server of servers) endProcessGroup(server)
  for (const dir of [home, projDir]) rmSync(dir, { recursive: true, force: true })
})

const { startFixtureApi, handoffTurn } = await import('../lib/fixtureApi.ts')
const { ALL_PROVIDER_CREDENTIAL_ENV_VARS } = await import('../../src/models/sign-in/credentials/credentialEnvSpellings.ts')
const api = await startFixtureApi([
  handoffTurn(),
  handoffTurn(),
  handoffTurn(),
  { kind: 'text', text: 'first leg', whenBody: 'MODEL-LEG-ONE' },
  { kind: 'text', text: 'second leg', whenBody: 'MODEL-LEG-TWO' },
  { kind: 'text', text: 'third leg', whenBody: 'MODEL-LEG-THREE' },
  { kind: 'text', text: 'fourth leg', whenBody: 'MODEL-LEG-FOUR' },
  { kind: 'text', text: 'fifth leg', whenBody: 'MODEL-LEG-FIVE' },
  { kind: 'text', text: 'slack 1' },
  { kind: 'text', text: 'slack 2' },
  { kind: 'text', text: 'slack 3' },
])
const modelAskedFor = (marker: string): string | undefined => {
  const request = api.messageRequests().find(r => r.raw.includes(marker))
  return (request?.body as { model?: string } | undefined)?.model
}

const acp = await import('@agentclientprotocol/sdk')
type ConfigOption = { id: string; category?: string; type?: string; currentValue?: unknown; options?: Array<{ value: string; name: string }> }
type Harness = {
  agent: InstanceType<typeof acp.ClientContext>
  optionUpdates: Array<{ sessionId: string; configOptions: ConfigOption[] }>
  said: string[]
  close: () => Promise<void>
}

function harness(): Harness {
  const env: NodeJS.ProcessEnv = { ...process.env }
  for (const name of [...ALL_PROVIDER_CREDENTIAL_ENV_VARS, 'MERCURY_MODEL']) delete env[name]
  const server = spawnInOwnGroup(process.execPath.includes('bun') ? 'node' : process.execPath, [DIST, 'acp'], {
    cwd: projDir,
    stdio: ['pipe', 'pipe', 'inherit'],
    env: {
      ...env,
      HOME: home,
      MERCURY_CONFIG_DIR: configHome,
      MERCURY_CREDENTIAL_STORE: 'file',
      MERCURY_LOCAL_PROBE_TARGETS: 'none',
      MERCURY_CACHE_CLOCK: '0',
      ANTHROPIC_API_KEY: 'fixture-key',
      ANTHROPIC_BASE_URL: api.url,
      TERM: 'dumb',
    },
  })
  servers.push(server)
  const optionUpdates: Harness['optionUpdates'] = []
  const said: string[] = []
  const conn = acp
    .client({ name: 'headless-harness' })
    .onNotification('session/update', ctx => {
      const update = ctx.params.update
      if (update.sessionUpdate === 'config_option_update') optionUpdates.push({ sessionId: String(ctx.params.sessionId), configOptions: update.configOptions as ConfigOption[] })
      if (update.sessionUpdate === 'agent_message_chunk' && update.content.type === 'text') said.push(update.content.text)
    })
    .onRequest('session/request_permission', ctx => {
      const allow = ctx.params.options.find(option => option.kind === 'allow_once' || option.kind === 'allow_always')
      return allow ? { outcome: { outcome: 'selected' as const, optionId: allow.optionId } } : { outcome: { outcome: 'cancelled' as const } }
    })
    .connect(acp.ndJsonStream(Writable.toWeb(server.stdin!) as WritableStream<Uint8Array>, Readable.toWeb(server.stdout!) as ReadableStream<Uint8Array>))
  return {
    agent: conn.agent,
    optionUpdates,
    said,
    close: async () => {
      conn.close()
      server.stdin!.end()
      await until(() => server.exitCode !== null || server.signalCode !== null, 10_000)
    },
  }
}

const modelOptionOf = (options: readonly ConfigOption[] | null | undefined): ConfigOption | undefined =>
  (options ?? []).find(option => option.category === 'model' || ['model', 'model_id', 'modelid'].includes(option.id.toLowerCase()))
const harnessCandidates = (requested: string, option: ConfigOption): string[] => {
  const values = (option.options ?? []).map(row => row.value)
  const variants = [requested, ...(requested.includes('/') ? [requested.slice(requested.indexOf('/') + 1)] : [])]
  const tail = (id: string): string => id.slice(id.indexOf('/') + 1)
  const out: string[] = []
  for (const variant of variants) {
    if (values.includes(variant) && !out.includes(variant)) out.push(variant)
    const sameTail = values.filter(value => tail(value) === tail(variant))
    if (sameTail.length === 1 && !out.includes(sameTail[0]!)) out.push(sameTail[0]!)
  }
  return out
}
const prompt = (h: Harness, sessionId: string, text: string): Promise<{ stopReason: string }> =>
  h.agent.request('session/prompt', { sessionId, prompt: [{ type: 'text', text }] })

const h = harness()
const init = await h.agent.request('initialize', {
  protocolVersion: acp.PROTOCOL_VERSION,
  clientCapabilities: { auth: { terminal: false }, fs: { readTextFile: false, writeTextFile: false }, terminal: false },
})

section(
  '§1 a headless client (no terminal sign-in, no elicitation), a home never opened before, a key only in the environment: session/new opens without authenticate and offers the model as a config option',
  'configOptionsFor in src/integrations/acp/server/modes.ts, settleModelOffer in src/integrations/acp/server/sessionRequests.ts, and the runner\'s initialize answer in src/daemon/runner/boot/openWireDoor.ts',
)
const created = await h.agent.request('session/new', { cwd: projDir, mcpServers: [] })
const sessionId = created.sessionId
const firstOptions = (created.configOptions ?? []) as ConfigOption[]
const offered = modelOptionOf(firstOptions)
const values = (offered?.options ?? []).map(row => row.value)
check('initialize lists a sign-in method and session/new answers a session id with no authenticate call', (init.authMethods ?? []).length > 0 && typeof sessionId === 'string' && sessionId.length >= 8, j(init.authMethods))
check('session/new carries a config option of category "model"', offered !== undefined && offered.id === 'model' && offered.category === 'model' && offered.type === 'select', j(firstOptions.map(option => `${option.id}(${option.category})`)))
check('its values are models: at least one, each once, each with a name, none of them a sign-in row', values.length > 0 && new Set(values).size === values.length && (offered?.options ?? []).every(row => row.name !== '' && !row.value.startsWith('__')), j(values))
check('currentValue is one of the values', typeof offered?.currentValue === 'string' && values.includes(offered.currentValue), j(offered?.currentValue))
const permission = firstOptions.find(option => option.id === 'permission-mode')
check('the permission-mode option stands as before, first in the list', firstOptions[0] === permission && permission?.category === 'mode' && permission.currentValue === 'default' && created.modes?.currentModeId === 'default', j(firstOptions.map(option => option.id)))

section(
  '§2 currentValue is the session\'s own model: the first prompt asks the provider for exactly that model',
  'the model the runner says on its initialize answer in src/daemon/runner/boot/openWireDoor.ts',
)
{
  const turn = await prompt(h, sessionId, 'MODEL-LEG-ONE say hi')
  check('the turn ends', turn.stopReason === 'end_turn', turn.stopReason)
  check('the model request names currentValue', offered !== undefined && modelAskedFor('MODEL-LEG-ONE') === offered.currentValue, `${modelAskedFor('MODEL-LEG-ONE')} against ${j(offered?.currentValue)}`)
}

section(
  '§3 the harness\'s model step: a requested "<provider>/<model>" resolves to one of the values, session/set_config_option sets it, and the next prompt runs on it',
  'the session/set_config_option handler in src/integrations/acp/server/sessionRequests.ts, setSessionModel in src/integrations/acp/server/modes.ts, and the command_output row in onRowOf in src/integrations/acp/childSession.ts',
)
const chosen = values.find(value => value !== offered?.currentValue) ?? ''
{
  const candidates = offered !== undefined ? harnessCandidates(`anthropic/${chosen}`, offered) : []
  check('the requested model resolves to exactly one value', chosen !== '' && j(candidates) === j([chosen]), `${j(candidates)} for anthropic/${chosen}`)
  let answered: ConfigOption | undefined
  const set = await errorOf(h.agent.request('session/set_config_option', { sessionId, configId: 'model', value: chosen }).then((result: { configOptions?: ConfigOption[] | null }) => {
    answered = modelOptionOf(result.configOptions)
  }))
  check('session/set_config_option answers with the model option at the new value', set === null && answered?.currentValue === chosen, j(set ?? answered?.currentValue))
  check('a config_option_update carries the new value', await until(() => h.optionUpdates.some(update => update.sessionId === sessionId && modelOptionOf(update.configOptions)?.currentValue === chosen), 15_000), j(h.optionUpdates.length))
  const turn = await prompt(h, sessionId, 'MODEL-LEG-TWO say hi')
  check('the next prompt asks the provider for the chosen model', turn.stopReason === 'end_turn' && modelAskedFor('MODEL-LEG-TWO') === chosen, `${modelAskedFor('MODEL-LEG-TWO')} against ${chosen}`)
  check('the change reached the client as the option alone: the agent said its two replies and nothing between them', j(h.said) === j(['first leg', 'second leg']), j(h.said))
}

section(
  '§4 a value the option does not list is refused in the protocol\'s way (-32602) and changes nothing; an unknown option names both options',
  'the session/set_config_option handler in src/integrations/acp/server/sessionRequests.ts',
)
{
  const refused = await errorOf(h.agent.request('session/set_config_option', { sessionId, configId: 'model', value: 'no-such-model-anywhere' }))
  check('an unlisted model answers -32602 and names the value', refused?.code === -32602 && (refused.message ?? '').includes('no-such-model-anywhere'), j(refused))
  const unknown = await errorOf(h.agent.request('session/set_config_option', { sessionId, configId: 'frobnicate', value: 'x' }))
  check('an unknown option is refused and the refusal names permission-mode and model', unknown !== null && j(unknown).includes('options: permission-mode, model'), j(unknown))
  const turn = await prompt(h, sessionId, 'MODEL-LEG-THREE say hi')
  check('the session still runs the model chosen before the refusal', turn.stopReason === 'end_turn' && modelAskedFor('MODEL-LEG-THREE') === chosen, `${modelAskedFor('MODEL-LEG-THREE')} against ${chosen}`)
}
await h.agent.request('session/close', { sessionId })
await h.close()

section(
  '§5 the session loaded again by another connection: the answer carries the model the session ran last, and the next prompt runs on it',
  'the session/load handler in src/integrations/acp/server/sessionRequests.ts (a server\'s first session waits for its runner, whose initialize answer names the model it resumed on)',
)
{
  const again = harness()
  await again.agent.request('initialize', { protocolVersion: acp.PROTOCOL_VERSION, clientCapabilities: { auth: { terminal: false }, fs: { readTextFile: false, writeTextFile: false }, terminal: false } })
  const loaded = await again.agent.request('session/load', { sessionId, cwd: projDir, mcpServers: [] })
  const answered = modelOptionOf(loaded.configOptions as ConfigOption[] | null | undefined)
  check('session/load carries the model option at the session\'s own model', answered?.currentValue === chosen, `${j(answered?.currentValue)} against ${chosen}`)
  const turn = await prompt(again, sessionId, 'MODEL-LEG-FOUR say hi')
  check('the loaded session\'s prompt asks the provider for that model', turn.stopReason === 'end_turn' && modelAskedFor('MODEL-LEG-FOUR') === chosen, `${modelAskedFor('MODEL-LEG-FOUR')} against ${chosen}`)
  check('no config_option_update had to correct it', again.optionUpdates.length === 0, j(again.optionUpdates.map(update => modelOptionOf(update.configOptions)?.currentValue)))
  await again.agent.request('session/close', { sessionId })
  await again.close()
}

section(
  '§6 the saved model changes while the server stands (a /model pick in a terminal session writes it): the next session answers at once from what the last runner said, and its own runner\'s model reaches the client as a config_option_update',
  'adoptRunnerStart in src/integrations/acp/server/modes.ts and settleModelOffer in src/integrations/acp/server/sessionRequests.ts',
)
{
  const other = values.find(value => value !== offered?.currentValue && value !== chosen) ?? ''
  const standing = harness()
  await standing.agent.request('initialize', { protocolVersion: acp.PROTOCOL_VERSION, clientCapabilities: { auth: { terminal: false }, fs: { readTextFile: false, writeTextFile: false }, terminal: false } })
  const before = await standing.agent.request('session/new', { cwd: projDir, mcpServers: [] })
  await standing.agent.request('session/close', { sessionId: before.sessionId })
  writeFileSync(join(configHome, 'settings.json'), JSON.stringify({ engine: { model: other } }))
  const fresh = await standing.agent.request('session/new', { cwd: projDir, mcpServers: [] })
  const first = modelOptionOf(fresh.configOptions as ConfigOption[] | null | undefined)
  console.log(`  (session/new answered ${j(first?.currentValue)}; the saved model is ${other})`)
  const turn = await prompt(standing, fresh.sessionId, 'MODEL-LEG-FIVE say hi')
  check('the turn ran on the saved model', other !== '' && turn.stopReason === 'end_turn' && modelAskedFor('MODEL-LEG-FIVE') === other, `${modelAskedFor('MODEL-LEG-FIVE')} against ${other}`)
  check('a config_option_update told the client that model', standing.optionUpdates.some(update => update.sessionId === fresh.sessionId && modelOptionOf(update.configOptions)?.currentValue === other), `answer ${j(first?.currentValue)}, updates ${j(standing.optionUpdates.map(update => modelOptionOf(update.configOptions)?.currentValue))}`)
  await standing.agent.request('session/close', { sessionId: fresh.sessionId })
  await standing.close()
}

await api.close()
console.log(`\nACP model option: ${failures} failure(s)`)
clearTimeout(guard)
process.exit(failures ? 1 : 0)
