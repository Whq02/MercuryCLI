#!/usr/bin/env bun
import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { HANDOFF_ASK_MARK, bindingDropsFor, handoffTurn, isHandoffRequest, startFixtureApi, type CapturedRequest } from '../lib/fixtureApi.ts'
import { seedFirstRun } from '../lib/firstRunSeed.ts'
import { vendoredNodeIn } from '../lib/vendoredNode.ts'
import { searchPath } from '../lib/platformPath.ts'

const root = resolve(import.meta.dir, '../..')
const arg = (name: string): string | undefined => {
  const at = process.argv.indexOf(name)
  return at < 0 ? undefined : process.argv[at + 1]
}
const dist = resolve(arg('--dist') ?? join(root, 'dist/mercury.mjs'))
const keep = process.argv.includes('--keep')
const scratch = realpathSync(mkdtempSync(join(tmpdir(), 'resume-changed-tool-schema-')))
const TOOL = 'Grep'
const RETIRED = 'ranked'
const EARLIER = { MERCURY_GREP_RANKED: '1' }
const PATTERN = 'harbour lantern'
const SEEDED = 'harbour-notes.md'
const MODEL = 'claude-opus-4-8'
const GPT = 'gpt-6-astra'
let failures = 0
let checks = 0
const check = (name: string, good: boolean, detail = '', repairHint = ''): void => {
  checks++
  if (!good) failures++
  console.log(`  [${good ? 'PASS' : 'FAIL'}] ${name}${good || !detail ? '' : ` — ${detail.slice(0, 700)}`}${good || !repairHint ? '' : ` — change: ${repairHint}`}`)
}
const section = (title: string): void => console.log(`\n${'─'.repeat(76)}\n${title}\n${'─'.repeat(76)}`)
const j = (value: unknown): string => JSON.stringify(value)
const nodeFor = (bundle: string): string => {
  const vendored = vendoredNodeIn(dirname(bundle))
  return existsSync(vendored) ? vendored : (Bun.which('node') ?? 'node')
}
const manifest = ((): { version?: string; buildTree?: string | null } => {
  try {
    return JSON.parse(readFileSync(join(dirname(dist), 'manifest.json'), 'utf8')) as { version?: string; buildTree?: string | null }
  } catch {
    return {}
  }
})()
const withoutCacheControl = (value: unknown): unknown => {
  if (Array.isArray(value)) return value.map(withoutCacheControl)
  if (value === null || typeof value !== 'object') return value
  return Object.fromEntries(Object.entries(value as Record<string, unknown>).filter(([key]) => key !== 'cache_control').map(([key, inner]) => [key, withoutCacheControl(inner)]))
}
type ToolRow = Record<string, unknown> & { name?: string }
const toolsOf = (body: unknown): ToolRow[] => ((body as { tools?: ToolRow[] } | null)?.tools ?? [])
const toolOf = (body: unknown): ToolRow | undefined => toolsOf(body).find(tool => tool.name === TOOL)
const modesOf = (schema: unknown): string[] => {
  const mode = (schema as { properties?: { output_mode?: { enum?: unknown[]; anyOf?: Array<{ enum?: unknown[] }> } } } | null)?.properties?.output_mode
  const values = mode?.enum ?? mode?.anyOf?.flatMap(option => option.enum ?? []) ?? []
  return values.filter((value): value is string => typeof value === 'string')
}

type World = { home: string; cwd: string; config: string }
function world(name: string): World {
  const home = join(scratch, name)
  const cwd = join(home, 'work')
  mkdirSync(cwd, { recursive: true })
  mkdirSync(join(home, 'tmp'), { recursive: true })
  writeFileSync(join(cwd, SEEDED), `The ${PATTERN} hangs over the quay.\nA second ${PATTERN} marks the harbour mouth.\n`)
  seedFirstRun(join(home, 'config'), [cwd])
  return { home, cwd, config: join(home, 'config') }
}
const envOf = (w: World, wire: Record<string, string>): Record<string, string> => ({
  HOME: w.home, PATH: searchPath('/usr/bin', '/bin', dirname(nodeFor(dist))), TERM: 'dumb', TMPDIR: join(w.home, 'tmp'),
  MERCURY_CONFIG_DIR: w.config, MERCURY_CREDENTIAL_STORE: 'file', MERCURY_LOCAL_PROBE_TARGETS: 'none',
  MERCURY_DAEMON_DIR: join(w.home, 'daemon'), MERCURY_BOOT_PREFLIGHT: '0', BROWSER: '/usr/bin/true',
  MERCURY_THINKING_BINDING: 'drop_block', ...wire,
})
function run(w: World, wire: Record<string, string>, args: string[]): Promise<{ code: number | null; stdout: string; stderr: string }> {
  return new Promise(done => {
    const child = spawn(nodeFor(dist), [dist, 'run', ...args, '--format', 'rows', '--mode', 'sovereign'], { cwd: w.cwd, env: envOf(w, wire) })
    let stdout = ''
    let stderr = ''
    child.stdout.on('data', data => { stdout += data })
    child.stderr.on('data', data => { stderr += data })
    const timer = setTimeout(() => child.kill('SIGKILL'), 180_000)
    child.on('error', error => { clearTimeout(timer); done({ code: -1, stdout, stderr: `${stderr}\n${String(error)}` }) })
    child.on('close', code => { clearTimeout(timer); done({ code, stdout, stderr }) })
  })
}
function transcriptOf(w: World, sid: string): string {
  const found: string[] = []
  const walk = (dir: string): void => {
    if (!existsSync(dir)) return
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name)
      if (entry.isDirectory()) walk(path)
      else if (entry.name === `${sid}.jsonl`) found.push(path)
    }
  }
  walk(join(w.config, 'projects'))
  return found.map(path => readFileSync(path, 'utf8')).join('\n')
}
const sidecarOf = (w: World, sid: string): string => join(w.config, 'sessions', sid, 'prefix-ledger.json')
const said = (request: CapturedRequest, words: string): boolean => request.raw.includes(words)

type ResponsesTurn = { text: string } | { call: Record<string, unknown>; id: string }
async function startResponses(script: ResponsesTurn[]): Promise<{ wire: Record<string, string>; bodies: Array<{ body: Record<string, unknown>; raw: string }>; close: () => void }> {
  const sse = (event: unknown): string => `data: ${j(event)}\n\n`
  const completed = (id: string): string => sse({ type: 'response.completed', response: { id, usage: { input_tokens: 2400, output_tokens: 40, input_tokens_details: { cached_tokens: 0 } } } })
  const text = (id: string, words: string): string => [sse({ type: 'response.created', response: { id } }), sse({ type: 'response.output_text.delta', delta: words }), sse({ type: 'response.output_item.done', item: { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: words }] } }), completed(id)].join('')
  const call = (id: string, turn: { call: Record<string, unknown>; id: string }): string => {
    const args = j(turn.call)
    const item = { type: 'function_call', id: `fc_${turn.id}`, call_id: `call_${turn.id}`, name: TOOL, arguments: args }
    return [
      sse({ type: 'response.created', response: { id } }),
      sse({ type: 'response.output_item.added', item: { type: 'reasoning', id: `rs_${turn.id}`, summary: [] } }),
      sse({ type: 'response.reasoning_summary_text.delta', item_id: `rs_${turn.id}`, delta: 'Search the notes.' }),
      sse({ type: 'response.output_item.done', item: { type: 'reasoning', id: `rs_${turn.id}`, summary: [{ type: 'summary_text', text: 'Search the notes.' }], encrypted_content: `fixture-reasoning-${turn.id}` } }),
      sse({ type: 'response.output_item.added', item: { ...item, arguments: '' } }),
      sse({ type: 'response.function_call_arguments.delta', item_id: item.id, delta: args }),
      sse({ type: 'response.output_item.done', item }),
      completed(id),
    ].join('')
  }
  const models = { models: [{ slug: GPT, display_name: 'GPT-6 Astra', supported_reasoning_levels: [{ effort: 'low', description: 'low' }, { effort: 'high', description: 'high' }], default_reasoning_level: 'high', visibility: 'list', priority: 1, context_window: 1_050_000, input_modalities: ['text', 'image'], supported_in_api: true }] }
  const queue = [...script]
  const bodies: Array<{ body: Record<string, unknown>; raw: string }> = []
  let seq = 0
  const server = createServer((req, res) => {
    const chunks: Buffer[] = []
    req.on('data', chunk => chunks.push(chunk as Buffer))
    req.on('end', () => {
      const path = (req.url ?? '').split('?')[0] ?? ''
      if (req.method === 'GET' && path.endsWith('/models')) {
        res.writeHead(200, { 'content-type': 'application/json' })
        res.end(j(path.startsWith('/openai/') ? models : { data: [], has_more: false }))
        return
      }
      if (!(req.method === 'POST' && path.endsWith('/responses'))) {
        res.writeHead(200, { 'content-type': 'application/json' })
        res.end('{}')
        return
      }
      const raw = Buffer.concat(chunks).toString('utf8')
      const id = `resp_${++seq}`
      res.writeHead(200, { 'content-type': 'text/event-stream' })
      if (raw.includes(HANDOFF_ASK_MARK)) {
        res.end(text(id, 'The note.'))
        return
      }
      bodies.push({ body: JSON.parse(raw) as Record<string, unknown>, raw })
      const turn = queue.shift() ?? { text: 'script exhausted' }
      res.end('call' in turn ? call(id, turn) : text(id, turn.text))
    })
  })
  await new Promise<void>(listening => server.listen(0, '127.0.0.1', listening))
  const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`
  return {
    wire: { OPENAI_API_KEY: 'fixture-openai-key', MERCURY_OPENAI_API_BASE: `${base}/openai/v1`, MERCURY_OPENAI_CHATGPT_BASE: `${base}/openai/chatgpt`, MERCURY_OPENAI_AUTH_BASE: `${base}/openai/auth`, ANTHROPIC_BASE_URL: `${base}/anthropic` },
    bodies,
    close: () => {
      server.closeAllConnections()
      server.close()
    },
  }
}
const anthropicWire = (url: string): Record<string, string> => ({ ANTHROPIC_BASE_URL: url, ANTHROPIC_API_KEY: 'proof-key-ci-gate-not-a-real-key' })
const SCHEMA_DELTA_HEAD = 'take different input now than the definition in your tool list shows'
const schemaDeltaRowOf = (raw: string): string | null => {
  const texts = raw.match(/"text":"((?:[^"\\]|\\.)*)"/g) ?? []
  for (const field of texts) {
    const text = JSON.parse(field.slice('"text":'.length)) as string
    if (text.includes(SCHEMA_DELTA_HEAD)) return text
  }
  return null
}
const toolLineOf = (row: string | null): string | null => row?.split('\n').find(line => line.startsWith(`${TOOL}: `)) ?? null
const messageRequests = (fixture: { messageRequests(): CapturedRequest[] }): CapturedRequest[] => fixture.messageRequests().filter(request => !isHandoffRequest(request))
const handoffs = () => [handoffTurn('The note.'), handoffTurn('The note.'), handoffTurn('The note.'), handoffTurn('The note.')]
const rankedCall = { pattern: PATTERN, output_mode: RETIRED }
const retiredOnWire = `"output_mode":"${RETIRED}"`

try {
  section(`§0 one build, two tool rosters: ${dist}`)
  console.log(`  A session is recorded with MERCURY_GREP_RANKED=1, where ${TOOL} offers output_mode "${RETIRED}", and resumed without it, where ${TOOL} does not: the roster changes between record and resume as it does when a redeployed build changes a tool.`)
  console.log(`  build v${manifest.version ?? '?'}, tree ${manifest.buildTree ?? 'none'}`)
  check('the build names its version and its source tree in manifest.json', typeof manifest.version === 'string' && typeof manifest.buildTree === 'string' && manifest.buildTree !== '', j(manifest), 'rebuild dist with bun run build.ts so dist/manifest.json carries version and buildTree')
  const tree = String(manifest.buildTree ?? '').slice(0, 12)

  section(`§1 the two rosters' ${TOOL} definitions, from a fresh session each`)
  let earlierAnthropic: ToolRow | undefined
  let liveAnthropic: ToolRow | undefined
  for (const [name, extra] of [['earlier', EARLIER], ['live', {}]] as const) {
    const w = world(`anthropic-fresh-${name}`)
    const fixture = await startFixtureApi([{ kind: 'text', text: 'FRESH-ANSWER', model: MODEL }, ...handoffs()], { bindingCheck: true })
    try {
      const fresh = await run(w, { ...anthropicWire(fixture.url), ...extra }, ['a fresh session', '--session-id', randomUUID(), '--model', MODEL])
      const offered = toolOf(messageRequests(fixture)[0]?.body)
      if (name === 'earlier') earlierAnthropic = offered
      else liveAnthropic = offered
      check(`a fresh session ${name === 'earlier' ? 'with' : 'without'} MERCURY_GREP_RANKED offers ${TOOL} ${name === 'earlier' ? 'with' : 'without'} output_mode "${RETIRED}" on the Anthropic road`, fresh.code === 0 && offered !== undefined && modesOf(offered.input_schema).length > 0 && modesOf(offered.input_schema).includes(RETIRED) === (name === 'earlier'), `exit ${fresh.code}; modes ${j(modesOf(offered?.input_schema))}; ${fresh.stderr.slice(-300)}`, 'the Grep input schema follows MERCURY_GREP_RANKED; see rankedModeEnabled in src/tools/grep/prompt.ts')
    } finally {
      await fixture.close()
    }
  }
  check(`the two rosters differ in ${TOOL}'s definition`, earlierAnthropic !== undefined && liveAnthropic !== undefined && j(withoutCacheControl(earlierAnthropic)) !== j(withoutCacheControl(liveAnthropic)))
  let liveOpenai: ToolRow | undefined
  {
    const w = world('openai-fresh')
    const fixture = await startResponses([{ text: 'FRESH-ANSWER' }])
    try {
      const fresh = await run(w, fixture.wire, ['a fresh session', '--session-id', randomUUID(), '--model', GPT])
      liveOpenai = toolOf(fixture.bodies[0]?.body)
      check(`a fresh session without MERCURY_GREP_RANKED offers ${TOOL} without output_mode "${RETIRED}" on the OpenAI Responses road`, fresh.code === 0 && liveOpenai !== undefined && modesOf(liveOpenai.parameters).length > 0 && !modesOf(liveOpenai.parameters).includes(RETIRED), `exit ${fresh.code}; modes ${j(modesOf(liveOpenai?.parameters))}; ${fresh.stderr.slice(-300)}`, 'the Grep input schema follows MERCURY_GREP_RANKED; see rankedModeEnabled in src/tools/grep/prompt.ts')
    } finally {
      fixture.close()
    }
  }

  section('§2 Anthropic road, the sidecar kept: the session recorded under the earlier roster resumes under the live one')
  {
    const w = world('anthropic-kept')
    const sid = randomUUID()
    const fixture = await startFixtureApi([
      { kind: 'tool_use', name: TOOL, id: 'toolu_recorded', input: rankedCall, thinking: 'Recorded thinking.', model: MODEL },
      { kind: 'text', text: 'RECORDED-ANSWER', thinking: 'Recorded answer.', model: MODEL },
      { kind: 'tool_use', name: TOOL, id: 'toolu_retired', input: rankedCall, thinking: 'Resumed thinking.', model: MODEL },
      { kind: 'text', text: 'RESUMED-ANSWER', model: MODEL },
      { kind: 'text', text: 'RESPAWNED-ANSWER', model: MODEL },
      ...handoffs(),
    ], { bindingCheck: true })
    try {
      const recorded = await run(w, { ...anthropicWire(fixture.url), ...EARLIER }, ['record this work', '--session-id', sid, '--model', MODEL])
      const recordedRequest = messageRequests(fixture)[0]
      const recordedResult = j((messageRequests(fixture)[1]?.body as { messages?: unknown[] } | undefined)?.messages?.at(-1) ?? null)
      check(`the earlier roster recorded a session whose ${TOOL} call asks for output_mode "${RETIRED}", beside its sidecar`, recorded.code === 0 && recordedRequest !== undefined && modesOf(toolOf(recordedRequest.body)?.input_schema).includes(RETIRED) && transcriptOf(w, sid).includes(retiredOnWire) && existsSync(sidecarOf(w, sid)), `exit ${recorded.code}: ${recorded.stderr.slice(-300)}`, 'the session must record the ranked call and write prefix-ledger.json; see the ledger writer in src/models/roads/anthropic/prefixLedger.ts')
      check(`the recorded ranked call ran and named ${SEEDED}`, recordedResult.includes('toolu_recorded') && recordedResult.includes(SEEDED) && !recordedResult.includes('"is_error":true'), recordedResult.slice(0, 500), 'output_mode "ranked" ranks the files that hold the words; see src/tools/grep/rankedSearch.ts')
      const resumedAt = messageRequests(fixture).length
      const resumed = await run(w, anthropicWire(fixture.url), ['resume this work', '--resume', sid, '--model', MODEL])
      const after = messageRequests(fixture).slice(resumedAt)
      const first = after.find(request => said(request, 'resume this work') && !said(request, 'toolu_retired'))
      const next = after.find(request => said(request, 'toolu_retired'))
      const offered = toolOf(first?.body)
      check(`the resumed request offers ${TOOL} as it was recorded, byte for byte, "${RETIRED}" included: the definition the thinking is bound to`, resumed.code === 0 && offered !== undefined && recordedRequest !== undefined && j(withoutCacheControl(offered)) === j(withoutCacheControl(toolOf(recordedRequest.body))) && modesOf(offered.input_schema).includes(RETIRED), `exit ${resumed.code}; modes ${j(modesOf(offered?.input_schema))}; ${resumed.stderr.slice(-300)}`, 'a resumed session must replay the tool definitions it recorded; see the prefix ledger in src/models/roads/anthropic/prefixRecordStore.ts')
      const deltaLine = toolLineOf(first === undefined ? null : schemaDeltaRowOf(first.raw))
      check(`the resumed request tells the model the new input on a new row: the schema delta names ${TOOL} with the live roster's schema, "${RETIRED}" gone`, deltaLine !== null && liveAnthropic !== undefined && deltaLine === `${TOOL}: ${j(liveAnthropic.input_schema)}` && !modesOf(JSON.parse(deltaLine.slice(`${TOOL}: `.length))).includes(RETIRED), deltaLine ?? 'no schema delta row', `the schema delta row is built by getToolSchemaDeltaAttachment in src/engine/attachments/toolSchemaDelta.ts and must list the current ${TOOL} schema`)
      const result = j((next?.body as { messages?: unknown[] } | undefined)?.messages?.at(-1) ?? null)
      check(`a call that still asks for "${RETIRED}" is refused against the live schema before it runs: an error naming output_mode, and ${SEEDED} is never ranked`, next !== undefined && result.includes('toolu_retired') && result.includes('"is_error":true') && result.includes('output_mode') && !result.includes(SEEDED), result.slice(0, 500), 'a call must be validated against the live input schema, not the replayed definition; the message is built in src/tools/kit/toolErrors.ts')
      check('the history replays as sent: the recorded call keeps its input verbatim on the wire', first !== undefined && j((first.body as { messages?: unknown }).messages).includes(retiredOnWire))
      check('the system prompt replays byte-equal from the record', first !== undefined && recordedRequest !== undefined && j(withoutCacheControl((first.body as { system?: unknown }).system)) === j(withoutCacheControl((recordedRequest.body as { system?: unknown }).system)))
      const transcript = transcriptOf(w, sid)
      check('the thinking minted under the earlier roster replays whole: the binding check drops nothing at the resumed request and no drop receipt is written', first !== undefined && bindingDropsFor(first.body).length === 0 && !transcript.includes('Preserved thinking: the API dropped') && !transcript.includes('Mercury rewrote'), `drops ${j(first ? bindingDropsFor(first.body) : null)}; ${transcript.match(/Preserved thinking:[^"]*/)?.[0] ?? ''}`, 'the resumed request must send the recorded tool definitions so the thinking stays bound; see src/models/roads/anthropic/prefixRecordStore.ts')
      const sidecar = existsSync(sidecarOf(w, sid)) ? (JSON.parse(readFileSync(sidecarOf(w, sid), 'utf8')) as { build?: string; buildTree?: string }) : null
      check('the sidecar the resumed session wrote names the build and its source tree', sidecar !== null && sidecar.build === manifest.version && sidecar.buildTree === tree, j(sidecar === null ? null : { build: sidecar.build, buildTree: sidecar.buildTree }), 'the session must write build and buildTree into prefix-ledger.json; see src/models/roads/anthropic/prefixLedger.ts')
      section('§3 Anthropic road, respawned under the live roster: the record it wrote replays as first sent')
      const respawnedAt = messageRequests(fixture).length
      const respawned = await run(w, anthropicWire(fixture.url), ['continue this work', '--resume', sid, '--model', MODEL])
      const again = messageRequests(fixture).slice(respawnedAt).find(request => said(request, 'continue this work'))
      check('a respawn under the same roster re-sends the resumed request\'s tools byte for byte and drops no reasoning', respawned.code === 0 && again !== undefined && first !== undefined && j(withoutCacheControl(toolsOf(again.body))) === j(withoutCacheControl(toolsOf(first.body))) && bindingDropsFor(again.body).length === 0, `exit ${respawned.code}; drops ${j(again ? bindingDropsFor(again.body) : null)}`, 'a respawn must re-send the same tool list as the resumed request; see src/models/roads/anthropic/prefixRecordStore.ts')
    } finally {
      await fixture.close()
    }
  }

  section('§4 Anthropic road, the record alone (no sidecar beside it): every recorded definition replays')
  {
    const w = world('anthropic-record-only')
    const sid = randomUUID()
    const fixture = await startFixtureApi([
      { kind: 'tool_use', name: TOOL, id: 'toolu_recorded', input: rankedCall, thinking: 'Recorded thinking.', model: MODEL },
      { kind: 'text', text: 'RECORDED-ANSWER', thinking: 'Recorded answer.', model: MODEL },
      { kind: 'text', text: 'RESUMED-ANSWER', model: MODEL },
      ...handoffs(),
    ], { bindingCheck: true })
    try {
      const recorded = await run(w, { ...anthropicWire(fixture.url), ...EARLIER }, ['record this work', '--session-id', sid, '--model', MODEL])
      const recordedRequest = messageRequests(fixture)[0]
      rmSync(sidecarOf(w, sid), { force: true })
      const resumedAt = messageRequests(fixture).length
      const resumed = await run(w, anthropicWire(fixture.url), ['resume this work', '--resume', sid, '--model', MODEL])
      const first = messageRequests(fixture).slice(resumedAt).find(request => said(request, 'resume this work'))
      const offered = toolOf(first?.body)
      check(`the resumed request offers ${TOOL} as recorded although no sidecar is left: the record alone carries every definition`, recorded.code === 0 && resumed.code === 0 && offered !== undefined && recordedRequest !== undefined && j(withoutCacheControl(offered)) === j(withoutCacheControl(toolOf(recordedRequest.body))), `exit ${recorded.code}/${resumed.code}; modes ${j(modesOf(offered?.input_schema))}`, 'a record with no sidecar must still carry every tool definition on resume; see src/models/roads/anthropic/prefixRecordStore.ts')
      check(`every recorded definition replays byte for byte, ${TOOL} included`, first !== undefined && recordedRequest !== undefined && j(withoutCacheControl(toolsOf(first.body))) === j(withoutCacheControl(toolsOf(recordedRequest.body))))
      const transcript = transcriptOf(w, sid)
      check('nothing drops: the binding check reports no dropped block and no receipt is written', first !== undefined && bindingDropsFor(first.body).length === 0 && !transcript.includes('Preserved thinking: the API dropped'), `drops ${j(first ? bindingDropsFor(first.body) : null)}; ${transcript.match(/Preserved thinking:[^"]*/)?.[0] ?? ''}`)
    } finally {
      await fixture.close()
    }
  }

  section('§5 OpenAI Responses road: the session recorded under the earlier roster resumes under the live one')
  {
    const w = world('openai-kept')
    const sid = randomUUID()
    const fixture = await startResponses([
      { call: rankedCall, id: 'recorded' },
      { text: 'RECORDED-ANSWER' },
      { call: rankedCall, id: 'retired' },
      { text: 'RESUMED-ANSWER' },
    ])
    try {
      const recorded = await run(w, { ...fixture.wire, ...EARLIER }, ['record this work', '--session-id', sid, '--model', GPT])
      check(`the earlier roster recorded a Responses session whose ${TOOL} call asks for output_mode "${RETIRED}"`, recorded.code === 0 && modesOf(toolOf(fixture.bodies[0]?.body)?.parameters).includes(RETIRED) && transcriptOf(w, sid).includes(retiredOnWire), `exit ${recorded.code}: ${recorded.stderr.slice(-300)}`, 'the session must declare and record the ranked Grep call on the Responses road')
      const resumedAt = fixture.bodies.length
      const resumed = await run(w, fixture.wire, ['resume this work', '--resume', sid, '--model', GPT])
      const after = fixture.bodies.slice(resumedAt)
      const first = after.find(request => request.raw.includes('resume this work') && !request.raw.includes('call_retired'))
      const next = after.find(request => request.raw.includes('call_retired'))
      const offered = toolOf(first?.body)
      check(`the resumed request offers ${TOOL} as it was recorded, "${RETIRED}" included: the roster a conversation was sent holds on every road`, resumed.code === 0 && offered !== undefined && j(offered.parameters) === j(toolOf(fixture.bodies[0]?.body)?.parameters) && modesOf(offered.parameters).includes(RETIRED), `exit ${resumed.code}; modes ${j(modesOf(offered?.parameters))}; ${resumed.stderr.slice(-300)}`, 'a resumed Responses session must replay the Grep definition it recorded')
      const deltaLine = toolLineOf(first === undefined ? null : schemaDeltaRowOf(first.raw))
      const deltaModes = deltaLine === null ? [] : modesOf(JSON.parse(deltaLine.slice(`${TOOL}: `.length)))
      check(`the resumed request carries the schema delta row naming ${TOOL} with the live roster's output modes, "${RETIRED}" gone`, deltaLine !== null && liveOpenai !== undefined && deltaModes.length > 0 && !deltaModes.includes(RETIRED) && deltaModes.sort().join(',') === modesOf(liveOpenai.parameters).sort().join(','), deltaLine ?? 'no schema delta row', `the schema delta row is built by getToolSchemaDeltaAttachment in src/engine/attachments/toolSchemaDelta.ts and must list the current ${TOOL} schema`)
      const results = ((next?.body as { input?: Array<{ type?: string; call_id?: string; output?: unknown }> } | undefined)?.input ?? []).filter(item => item.type === 'function_call_output' && item.call_id === 'call_retired')
      const output = String(results[0]?.output)
      check(`the gate answers the call that asks for "${RETIRED}" with one paired error result naming output_mode, and ${SEEDED} is never ranked`, results.length === 1 && output.includes('<tool_use_error>') && output.includes('The call did not run.') && output.includes('output_mode') && !output.includes(SEEDED), j(results), 'the call must get one paired error result and not run; see src/models/roads/toolCallGate.ts')
      check('the history replays as sent: the recorded function call keeps its arguments verbatim on the wire', first !== undefined && first.raw.includes(`\\"output_mode\\":\\"${RETIRED}\\"`))
    } finally {
      fixture.close()
    }
  }
} finally {
  if (keep || failures > 0) console.log(`\nkept: ${scratch}`)
  else rmSync(scratch, { recursive: true, force: true })
}
console.log(`\n${checks} checks, ${failures} failures`)
if (failures > 0) {
  console.log('RESUME CHANGED TOOL SCHEMA RED')
  process.exit(1)
}
console.log('RESUME CHANGED TOOL SCHEMA GREEN')
