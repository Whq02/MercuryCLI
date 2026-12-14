#!/usr/bin/env bun
import { randomUUID } from 'node:crypto'
import { appendFileSync, existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { builtWorld, withLiveRunner } from '../lib/builtProduct.ts'
import { seedFirstRun } from '../lib/firstRunSeed.ts'
import { bodyOf, closeStandInProviders, events, json, sse, standInProvider } from '../lib/standInProvider.ts'
import { untilAsync } from '../lib/untilAsync.ts'

const WHERE = 'the record a replaced runner restores is written by boundPrefixRecordToEmit in src/models/roads/anthropic/boundPrefixRecord.ts under the roster key of the model as the session names it; a road plans under that same name through rosterSeatOf in src/models/roads/toolEconomy.ts, which reads the name dispatchRoute in src/models/roads/callModelRouter.ts stamped before the road could spell it another way; planRoster there keeps a roster only for the wire model it was decided for'
const MARK = 'RESTART-PROOF'
const CALL = 'call_restart_proof'
const NOTE_SENT = 'The prior session left this note for the next one.'
const NOTE_LATER = 'The ledger was given this note before the runner was replaced.'
const ROWS_AT_ONCE = 4
const TURN_MS = 90_000
const QUIET = { MERCURY_BOOT_PREFLIGHT: '0', MERCURY_TURN_RECEIPT: '0', MERCURY_VERIFY_EVIDENCE: '0', MERCURY_AUTO_COMPACT: '0', MERCURY_CONCOURSE_WORKER: '1' }

type Env = Record<string, string>
type Body = Record<string, unknown>
type Sent = { phase: string; path: string; headers: Headers; body: Body; raw: string }
type Row = { road: string; named: string; respelled: boolean; env: (base: string) => Env }

const key = (road: string): string => `proof-key-${road}-not-real`
const ROWS: Row[] = [
  { road: 'cohere', named: 'cohere', respelled: true, env: base => ({ COHERE_API_KEY: key('cohere'), MERCURY_COHERE_API_BASE: base }) },
  { road: 'minimax', named: 'minimax', respelled: true, env: base => ({ MINIMAX_API_KEY: key('minimax'), MERCURY_MINIMAX_API_BASE: `${base}/v1` }) },
  { road: 'qwen', named: 'qwen', respelled: true, env: base => ({ DASHSCOPE_API_KEY: key('qwen'), MERCURY_QWEN_API_BASE: base }) },
  { road: 'gemini', named: 'gemini-2.5-flash', respelled: true, env: base => ({ GEMINI_API_KEY: 'AIza-proof-key-gemini-not-real-0000', MERCURY_GEMINI_API_BASE: `${base}/v1beta` }) },
  { road: 'zai', named: 'glm-5.4[1m]', respelled: true, env: base => ({ ZAI_API_KEY: key('zai'), MERCURY_ZAI_API_BASE: `${base}/api/paas/v4`, MERCURY_ZAI_CODING_API_BASE: `${base}/api/coding/paas/v4` }) },
  { road: 'openai-compat', named: 'compat/fixture-model[1m]', respelled: true, env: base => ({ MERCURY_COMPAT_BASE_URL: `${base}/v1`, MERCURY_COMPAT_MODELS: 'fixture-model' }) },
  { road: 'cohere', named: 'command-r-plus-08-2024', respelled: false, env: base => ({ COHERE_API_KEY: key('cohere'), MERCURY_COHERE_API_BASE: base }) },
  { road: 'gemini', named: 'gemini-3.8-flash', respelled: false, env: base => ({ GEMINI_API_KEY: 'AIza-proof-key-gemini-not-real-0000', MERCURY_GEMINI_API_BASE: `${base}/v1beta` }) },
  { road: 'zai', named: 'glm-5.4', respelled: false, env: base => ({ ZAI_API_KEY: key('zai'), MERCURY_ZAI_API_BASE: `${base}/api/paas/v4`, MERCURY_ZAI_CODING_API_BASE: `${base}/api/coding/paas/v4` }) },
  { road: 'openai-compat', named: 'compat/fixture-model', respelled: false, env: base => ({ MERCURY_COMPAT_BASE_URL: `${base}/v1`, MERCURY_COMPAT_MODELS: 'fixture-model' }) },
]

let failures = 0
function check(label: string, ok: boolean, detail = ''): void {
  if (!ok) failures++
  console.log(`[${ok ? 'PASS' : 'FAIL'}] ${label}${ok ? '' : ` — ${detail.slice(0, 700)} — ${WHERE}`}`)
}

const guard = setTimeout(() => {
  console.log('TIMEOUT — the restart-keeps-prefix drive exceeded 420s')
  process.exit(1)
}, 420_000)
guard.unref?.()

const GEMINI_PATH = /\/models\/([^/:]+):streamGenerateContent$/

function answered(path: string, body: Body, raw: string) {
  const calls = raw.includes(`${MARK} turn two`) && !raw.includes(CALL)
  const said = `answered ${raw.length} bytes`
  if (GEMINI_PATH.test(path)) {
    const parts = calls ? [{ functionCall: { id: CALL, name: 'Glob', args: { pattern: '*.md' } } }] : [{ text: said }]
    return events(sse({ candidates: [{ index: 0, content: { role: 'model', parts }, finishReason: 'STOP' }], usageMetadata: { promptTokenCount: 8, candidatesTokenCount: 4 } }))
  }
  const chunk = (delta: unknown, finish: string | null, usage?: unknown): string => sse({ id: 'restart-proof', object: 'chat.completion.chunk', created: 0, model: body.model, choices: [{ index: 0, delta, finish_reason: finish }], ...(usage === undefined ? {} : { usage }) })
  const first = calls
    ? chunk({ role: 'assistant', tool_calls: [{ index: 0, id: CALL, type: 'function', function: { name: 'Glob', arguments: JSON.stringify({ pattern: '*.md' }) } }] }, null)
    : chunk({ role: 'assistant', content: said }, null)
  return events(first, chunk({}, calls ? 'tool_calls' : 'stop', { prompt_tokens: 8, completion_tokens: 4, total_tokens: 12 }), 'data: [DONE]\n\n')
}

const withoutCacheMarks = (value: unknown): string => JSON.stringify(value ?? null, (name, inner: unknown) => (name === 'cache_control' ? undefined : inner))

function inPromptOrder(body: Body): Array<{ label: string; bytes: string }> {
  const items = (Array.isArray(body.messages) ? body.messages : Array.isArray(body.contents) ? body.contents : []) as Array<{ role?: unknown }>
  return [
    { label: 'tools', bytes: withoutCacheMarks(body.tools) },
    { label: 'system', bytes: withoutCacheMarks(body.systemInstruction) },
    ...items.map((item, at) => ({ label: `item ${at} (${String(item.role)})`, bytes: withoutCacheMarks(item) })),
  ]
}

function kept(before: Sent, after: Sent): { held: boolean; words: string } {
  const sent = inPromptOrder(before.body)
  const next = inPromptOrder(after.body)
  const total = sent.reduce((sum, part) => sum + part.bytes.length, 0)
  let same = 0
  for (const [at, part] of sent.entries()) {
    const again = next[at]?.bytes ?? ''
    if (again === part.bytes) {
      same += part.bytes.length
      continue
    }
    let common = 0
    while (common < part.bytes.length && common < again.length && part.bytes.charCodeAt(common) === again.charCodeAt(common)) common++
    return { held: false, words: `${same + common} of ${total} bytes come again; the first new byte is at ${common} of ${part.label}: sent ${JSON.stringify(part.bytes.slice(Math.max(0, common - 40), common + 90))} · then ${JSON.stringify(again.slice(Math.max(0, common - 40), common + 90))}` }
  }
  return { held: next.length > sent.length, words: `${same} of ${total} bytes come again and ${next.length - sent.length} items follow them` }
}

const AFFINITY = /^(?:prompt_cache_key|session_id|user|x-session-affinity|x-hf-session-id|x-opencode-session|x-orcarouter-session-id)$/
function affinityOf(sent: Sent): string {
  const fields = Object.entries(sent.body).filter(([name]) => AFFINITY.test(name))
  const headers = [...sent.headers].filter(([name]) => AFFINITY.test(name))
  return JSON.stringify([...fields, ...headers])
}

function wireModelOf(sent: Sent | undefined): string {
  if (sent === undefined) return ''
  return typeof sent.body.model === 'string' ? sent.body.model : decodeURIComponent(GEMINI_PATH.exec(sent.path)?.[1] ?? '')
}

type Recorded = { key: string; decidedFor: string }

function recorded(home: string, sessionId: string): Recorded[] {
  const projects = join(home, '.mercury', 'projects')
  const file = existsSync(projects) ? readdirSync(projects).map(name => join(projects, name, `${sessionId}.jsonl`)).find(existsSync) : undefined
  if (file === undefined) return []
  return readFileSync(file, 'utf8').trim().split('\n').flatMap(line => {
    const payload = (JSON.parse(line) as { payload?: { kind?: string; attachmentType?: string; fields?: { boundKey?: unknown; rosterModel?: unknown } } }).payload
    return payload?.kind === 'attachment' && payload.attachmentType === 'bound_prefix' && typeof payload.fields?.boundKey === 'string' ? [{ key: payload.fields.boundKey, decidedFor: String(payload.fields.rosterModel ?? '') }] : []
  })
}

async function drive(row: Row): Promise<{ sent: Sent[]; statuses: string[]; records: Recorded[] }> {
  const sent: Sent[] = []
  const statuses: string[] = []
  let phase = 'prior'
  const base = await standInProvider((request, raw, path) => {
    if (request.method !== 'POST') return json({}, 404)
    const body = bodyOf(raw)
    if (raw.includes(MARK)) sent.push({ phase, path, headers: request.headers, body, raw })
    return answered(path, body, raw)
  })
  const world = builtWorld()
  seedFirstRun(world.env.MERCURY_CONFIG_DIR!, [world.cwd])
  const prior = randomUUID()
  const session = randomUUID()
  const leaveNote = (text: string): void => {
    const projects = join(world.home, '.mercury', 'projects')
    const ledger = readdirSync(projects).map(name => join(projects, name, 'lineage', 'ledger.jsonl')).find(existsSync)
    if (ledger === undefined) throw new Error('the prior session left no lineage ledger')
    const entry = readFileSync(ledger, 'utf8').trim().split('\n').map(line => JSON.parse(line) as { sessionId?: string }).filter(line => line.sessionId === prior).at(-1)
    if (entry === undefined) throw new Error('the lineage ledger holds no entry of the prior session')
    const now = new Date().toISOString()
    appendFileSync(ledger, `${JSON.stringify({ ...entry, endedAt: now, outcome: 'closed', handoff: { text, at: now } })}\n`)
  }
  const runner = async (named: string, claim: { session_id: string; resume?: boolean }, prompts: string[]): Promise<void> => {
    phase = named
    await withLiveRunner(async host => {
      host.onAsk(() => ({ outcome: 'allow' }))
      await host.request('session/claim', claim, 60_000)
      for (const words of prompts) {
        const settled = host.rows.filter(line => line.type === 'outcome').length
        await host.prompt(words)
        await untilAsync(() => host.rows.filter(line => line.type === 'outcome').length > settled, TURN_MS, 25)
        statuses.push(String(host.rows.filter(line => line.type === 'outcome').at(settled)?.status ?? 'no outcome'))
      }
    }, { argv: ['--model', row.named, '--mode', 'sovereign'], env: { ...QUIET, ...row.env(base) }, world })
  }
  await runner('prior', { session_id: prior }, [`${MARK} the prior session asks one thing.`])
  leaveNote(NOTE_SENT)
  await runner('first', { session_id: session }, [`${MARK} turn one: say done.`, `${MARK} turn two: list the notes, then say done.`])
  leaveNote(NOTE_LATER)
  await runner('replaced', { session_id: session, resume: true }, [`${MARK} turn three: say done.`, `${MARK} turn four: say done.`])
  return { sent, statuses, records: recorded(world.home, session) }
}

async function prove(row: Row): Promise<void> {
  const name = `${row.road} as ${row.named}`
  let ran: Awaited<ReturnType<typeof drive>>
  try {
    ran = await drive(row)
  } catch (error) {
    check(`${name}: the drive ran to completion`, false, error instanceof Error ? `${error.name}: ${error.message}` : String(error))
    return
  }
  const first = ran.sent.filter(request => request.phase === 'first')
  const replaced = ran.sent.filter(request => request.phase === 'replaced')
  const last = first.at(-1)
  const next = replaced[0]
  check(`${name}: every turn ends completed, three requests before the runner is replaced and two after`, ran.statuses.length === 5 && ran.statuses.every(status => status === 'completed') && first.length === 3 && replaced.length === 2, `outcomes ${JSON.stringify(ran.statuses)}; ${first.length} requests before, ${replaced.length} after`)
  if (row.respelled) check(`${name}: the road names the model its own way on the wire`, wireModelOf(last) !== '' && wireModelOf(last) !== row.named, `the wire named ${JSON.stringify(wireModelOf(last))}`)
  check(`${name}: the transcript records the first exchange under the model as the session names it`, ran.records.length > 0 && ran.records.every(record => record.key.endsWith(`|${row.named}`)), `recorded keys: ${JSON.stringify(ran.records.map(record => record.key.split('|').at(-1)))}`)
  if (row.respelled) check(`${name}: the record names the model the road decided its roster for, which is the one on the wire`, ran.records.length > 0 && ran.records.every(record => record.decidedFor !== row.named && record.decidedFor.endsWith(wireModelOf(last))), `decided for ${JSON.stringify(ran.records.map(record => record.decidedFor))}, the wire named ${JSON.stringify(wireModelOf(last))}`)
  if (last === undefined || next === undefined) return
  const across = kept(last, next)
  check(`${name}: the first request of the new runner carries the tools, the system text and every earlier item byte for byte`, across.held, across.words)
  check(`${name}: it carries the note the session was started with, though the ledger holds a later one by then`, last.raw.includes(NOTE_SENT) && next.raw.includes(NOTE_SENT) && !next.raw.includes(NOTE_LATER), `before: ${last.raw.includes(NOTE_SENT) ? 'the first note' : 'no note'} · after: ${next.raw.includes(NOTE_LATER) ? 'the later note' : next.raw.includes(NOTE_SENT) ? 'the first note' : 'no note'}`)
  check(`${name}: its cache key and affinity fields are the ones sent before`, affinityOf(next) === affinityOf(last), `before ${affinityOf(last)} · after ${affinityOf(next)}`)
  const onward = replaced[1] === undefined ? { held: false, words: 'no second request' } : kept(next, replaced[1])
  check(`${name}: the turn after it extends those same bytes`, onward.held, onward.words)
}

const ROUTED = { named: 'gemini-2.5-flash', to: 'gemini-3.5-flash-lite', before: Date.parse('2026-11-30T12:00:00Z'), after: Date.parse('2026-12-02T12:00:00Z') }
const clockAt = (source: string): string => `--import=data:text/javascript,${encodeURIComponent(source)}`
const fixedClock = (at: number): string => clockAt(`Date.now = () => ${at} + Math.floor(performance.now())`)
const flaggedClock = (flag: string): string => clockAt(`import { existsSync } from 'node:fs'; let read = -100; let late = false; Date.now = () => { const now = performance.now(); if (now - read > 20) { read = now; late = existsSync(${JSON.stringify(flag)}) } return (late ? ${ROUTED.after} : ${ROUTED.before}) + Math.floor(now) }`)
const declaredOn = (sent: Sent | undefined): string[] => ((sent?.body.tools as Array<{ functionDeclarations?: Array<{ name: string }> }> | undefined) ?? []).flatMap(block => (block.functionDeclarations ?? []).map(tool => tool.name))

async function moved(way: 'unmoved' | 'replaced' | 'running'): Promise<void> {
  const name = `gemini as ${ROUTED.named}, wire model ${way === 'unmoved' ? 'unmoved across a replaced runner' : way === 'replaced' ? 'moved while the runner is replaced' : 'moved under a running chat'}`
  const sent: Sent[] = []
  const statuses: string[] = []
  const base = await standInProvider((request, raw, path) => {
    if (request.method !== 'POST') return json({}, 404)
    const body = bodyOf(raw)
    if (raw.includes(MARK)) sent.push({ phase: way, path, headers: request.headers, body, raw })
    return answered(path, body, raw)
  })
  const world = builtWorld()
  seedFirstRun(world.env.MERCURY_CONFIG_DIR!, [world.cwd])
  const session = randomUUID()
  const flag = join(world.home, 'the-route-took-effect')
  const gemini = { GEMINI_API_KEY: 'AIza-proof-key-gemini-not-real-0000', MERCURY_GEMINI_API_BASE: `${base}/v1beta` }
  const runner = (claim: { session_id: string; resume?: boolean }, env: Env, turns: Array<() => string>): Promise<void> =>
    withLiveRunner(async host => {
      host.onAsk(() => ({ outcome: 'allow' }))
      await host.request('session/claim', claim, 60_000)
      for (const words of turns) {
        const settled = host.rows.filter(line => line.type === 'outcome').length
        await host.prompt(words())
        await untilAsync(() => host.rows.filter(line => line.type === 'outcome').length > settled, TURN_MS, 25)
        statuses.push(String(host.rows.filter(line => line.type === 'outcome').at(settled)?.status ?? 'no outcome'))
      }
    }, { argv: ['--model', ROUTED.named, '--mode', 'sovereign'], env: { ...QUIET, ...gemini, ...env }, world })
  try {
    if (way === 'running') {
      await runner({ session_id: session }, { NODE_OPTIONS: flaggedClock(flag), MERCURY_TOOL_DEFER: '0' }, [
        () => `${MARK} turn one: say done.`,
        () => {
          writeFileSync(flag, '')
          return `${MARK} turn three: say done.`
        },
      ])
    } else {
      await runner({ session_id: session }, { NODE_OPTIONS: fixedClock(ROUTED.before), MERCURY_TOOL_DEFER: '0' }, [() => `${MARK} turn one: say done.`])
      await runner({ session_id: session, resume: true }, { NODE_OPTIONS: fixedClock(way === 'replaced' ? ROUTED.after : ROUTED.before) }, [() => `${MARK} turn three: say done.`])
    }
  } catch (error) {
    check(`${name}: the drive ran to completion`, false, error instanceof Error ? `${error.name}: ${error.message}` : String(error))
    return
  }
  const [first, second] = sent
  const records = recorded(world.home, session)
  const wires = sent.map(wireModelOf)
  const then = way === 'unmoved' ? ROUTED.named : ROUTED.to
  check(`${name}: both turns end completed, the first sent to ${ROUTED.named} and the second to ${then}`, statuses.length === 2 && statuses.every(status => status === 'completed') && JSON.stringify(wires) === JSON.stringify([ROUTED.named, then]), `outcomes ${JSON.stringify(statuses)}; the wire named ${JSON.stringify(wires)}`)
  if (first === undefined || second === undefined) return
  const sameTools = withoutCacheMarks(first.body.tools) === withoutCacheMarks(second.body.tools)
  const offered = `${declaredOn(first).length} tools before, ${declaredOn(second).length} after; ToolSearch offered before: ${declaredOn(first).includes('ToolSearch')}, after: ${declaredOn(second).includes('ToolSearch')}`
  if (way === 'unmoved') check(`${name}: the new runner sends the recorded tool list again, though its own settings would hold tools back for ToolSearch`, sameTools && !declaredOn(second).includes('ToolSearch'), offered)
  if (way === 'replaced') check(`${name}: the tool list is decided again for ${ROUTED.to} under the new runner's settings, not replayed from the record made for ${ROUTED.named}`, !sameTools && !declaredOn(first).includes('ToolSearch') && declaredOn(second).includes('ToolSearch'), offered)
  const decided = records.map(record => record.decidedFor)
  check(`${name}: the transcript records each roster under the one session name with the wire model it was decided for`, records.every(record => record.key.endsWith(`|${ROUTED.named}`)) && JSON.stringify(decided) === JSON.stringify(way === 'unmoved' ? [ROUTED.named] : [ROUTED.named, ROUTED.to]), `keys end in ${JSON.stringify(records.map(record => record.key.split('|').at(-1)))}; decided for ${JSON.stringify(decided)}`)
}

try {
  const drives: Array<() => Promise<void>> = [...ROWS.map(row => () => prove(row)), () => moved('unmoved'), () => moved('replaced'), () => moved('running')]
  let at = 0
  await Promise.all(Array.from({ length: ROWS_AT_ONCE }, async () => {
    while (at < drives.length) await drives[at++]!()
  }))
} finally {
  closeStandInProviders()
}
console.log(`restart keeps prefix: ${failures} failed`)
process.exit(failures ? 1 : 0)
