#!/usr/bin/env bun
import { appendFileSync, existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { builtWorld, withFixtureRunner } from '../lib/builtProduct.ts'
import { bindingDropsFor, type CapturedRequest, type ScriptedTurn } from '../lib/fixtureApi.ts'
import { untilAsync } from '../lib/untilAsync.ts'

const MODEL = 'claude-fable-5-1'
const BILLING = 'x-anthropic-billing-header'
const NOTE = 'The prior session left this note for the next one.'
const NOTE_REWRITTEN = 'The ledger was given this note before the runner was replaced.'
const NOTE_AGAIN = 'The ledger was given this note before the unsettled session was taken.'
const BOUND_MS = 60_000
const HOSTED = { model: MODEL, argv: ['--mode', 'sovereign'], env: { MERCURY_THINKING_BINDING: 'drop_block', MERCURY_DESKTOP_DRIVER: 'none' } }
const WAKE_CAUSE = "the billing tag in system block 0 is not part of the prefix the API caches or binds, so a wake turn's cc_workload=cron in it is no rewrite of sent history: compareRecords in src/models/roads/anthropic/prefixLedger.ts passes over that block"
const RESUME_CAUSE = 'a runner that takes a session after a restart must rebuild its system prompt from the recorded bound_prefix sections, and that record hangs off the conversation chain when a reply made several calls: notesUnderOf in src/sessions/transcripts/rowGraph.ts carries the persisted attachments that hang off the chain'

let checks = 0
let failures = 0
function check(label: string, cond: boolean, detail = ''): void {
  checks++
  if (!cond) failures++
  console.log(`  [${cond ? 'PASS' : 'FAIL'}] ${label}${!cond && detail ? ` — ${detail.slice(0, 600)}` : ''}`)
}
function section(title: string): void {
  console.log('\n' + '─'.repeat(76) + '\n' + title)
}

const guard = setTimeout(() => {
  console.log('\nTIMEOUT — the runner-keeps-its-prefix drive exceeded 300s')
  process.exit(1)
}, 300_000)
guard.unref?.()

type Body = { system?: unknown; tools?: unknown; messages?: unknown[] }
const bodyOf = (request: CapturedRequest | undefined): Body => (typeof request?.body === 'object' && request.body !== null ? (request.body as Body) : {})
const withoutCacheMarks = (value: unknown): string => JSON.stringify(value, (key, inner: unknown) => (key === 'cache_control' ? undefined : inner))
const systemBlocks = (request: CapturedRequest | undefined): string[] => {
  const system = bodyOf(request).system
  return Array.isArray(system) ? system.map(block => String((block as { text?: unknown } | null)?.text ?? '')) : [String(system ?? '')]
}

const systemText = (request: CapturedRequest | undefined): string => JSON.stringify(bodyOf(request).system ?? '')
const noteTagOf = (request: CapturedRequest | undefined): string => /\[handoff note · [^\]]*\]/.exec(systemText(request))?.[0] ?? '(no handoff note in the system prompt)'

type Row = { recordId?: string; parentId?: string | null; payload?: { kind?: string; attachmentType?: string } }
const transcriptOf = (sessionId: string | undefined): Row[] => {
  const projects = join(world.home, '.mercury', 'projects')
  const file = readdirSync(projects).map(key => join(projects, key, `${sessionId}.jsonl`)).find(existsSync)
  return file === undefined ? [] : readFileSync(file, 'utf8').trim().split('\n').map(line => JSON.parse(line) as Row)
}
const boundRecordsOf = (rows: Row[]): Row[] => rows.filter(row => row.payload?.kind === 'attachment' && row.payload.attachmentType === 'bound_prefix')
const chainOf = (rows: Row[]): Set<string> => {
  const byId = new Map(rows.map(row => [row.recordId, row]))
  const chain = new Set<string>()
  let at = rows.findLast(row => row.payload?.kind === 'input' || row.payload?.kind === 'output')
  while (at?.recordId !== undefined && !chain.has(at.recordId)) {
    chain.add(at.recordId)
    at = at.parentId ? byId.get(at.parentId) : undefined
  }
  return chain
}

const woken = builtWorld()
const wakeKept = join(woken.home, '.mercury', 'preserved-thinking.json')
const world = builtWorld()

async function runnerTurn(prompt: string, turns: ScriptedTurn[], opts: { claim?: string; settle?: boolean } = {}): Promise<{ requests: CapturedRequest[]; sessionId: string | undefined; settled: boolean }> {
  return withFixtureRunner(
    turns,
    async (host, api) => {
      const asked = (): CapturedRequest[] => api.messageRequests().filter(request => JSON.stringify(request.body).includes(prompt))
      if (opts.claim !== undefined) await host.request('session/claim', { session_id: opts.claim, resume: true }, 60_000)
      await host.prompt(prompt)
      if (opts.settle === false) await untilAsync(() => asked().length > 0, BOUND_MS, 50)
      else await untilAsync(() => host.rows.some(row => row.type === 'outcome'), BOUND_MS, 50)
      const settled = host.rows.some(row => row.type === 'outcome')
      const sessionId = (host.rows.find(row => row.type === 'session') as { session_id?: string } | undefined)?.session_id
      return { requests: asked(), sessionId, settled }
    },
    { ...HOSTED, world, api: { bindingCheck: true }, env: { ...HOSTED.env, ...(opts.claim !== undefined ? { MERCURY_CONCOURSE_WORKER: '1' } : {}) } },
  )
}

try {
  {
    section('§ Code mode changes the system prompt between turns, not the history already sent')
    const switched = builtWorld()
    const kept = join(switched.home, '.mercury', 'preserved-thinking.json')
    const last = () => existsSync(kept) ? (JSON.parse(readFileSync(kept, 'utf8')) as { last?: { kind?: string; lawful?: string; detail?: string } }).last : undefined
    await withFixtureRunner(
      [
        { kind: 'text', text: 'Ordinary answer.', thinking: 'before the switch', model: MODEL },
        { kind: 'text', text: 'Grouped answer.', thinking: 'after switching on', model: MODEL },
        { kind: 'text', text: 'Ordinary again.', model: MODEL, inputTransformations: [{ type: 'thinking_dropped', reason: 'prefix_binding_mismatch', path: 'messages.1.content.0' }] },
      ],
      async (host, api) => {
        const turn = async (words: string) => {
          const count = host.rows.filter(row => row.type === 'outcome').length
          await host.prompt(words)
          if (!(await untilAsync(() => host.rows.filter(row => row.type === 'outcome').length > count, BOUND_MS, 50))) throw new Error(`No outcome for ${words}`)
        }
        await turn('Give one ordinary answer.')
        await turn('/codemode on')
        await turn('Group the work.')
        check('when the provider keeps the earlier thinking, switching on is not a rewrite', last()?.kind !== 'rewrite', JSON.stringify(last()))
        await turn('/codemode off')
        await turn('Answer without grouping.')
        const modes = api.messageRequests().filter(request => !request.path.includes('count_tokens')).map(request => systemText(request).includes('This session is in code mode.'))
        check('the three requests on one chat went out with Code mode off, on and off', JSON.stringify(modes) === '[false,true,false]', JSON.stringify(modes))
      },
      { ...HOSTED, world: switched },
    )
    const change = last()
    check('a reported drop on switching off names the deliberate change, not a Mercury defect',
      change?.kind === 'lawful' && change.lawful === 'operator-setting' && change.detail === 'Code mode (on → off)', JSON.stringify(change))
  }

  {
    section('§ A conversation begun by hand, then a wake turn: the billing tag in block 0 says cc_workload=cron, and Mercury reports no rewrite of sent history')
    writeFileSync(
      join(woken.home, '.mercury', '.credentials.json'),
      JSON.stringify({ claudeAiOauth: { accessToken: 'proof-subscriber-not-a-real-token', refreshToken: null, expiresAt: Date.now() + 3_600_000, scopes: ['user:profile', 'user:inference'], subscriptionType: 'max', rateLimitTier: 'default_claude_max_5x' } }),
    )
    const [byHand, wake, sessionId] = await withFixtureRunner(
      [
        { kind: 'text', text: 'Begun by hand.', thinking: 'the person asked by hand', model: MODEL },
        { kind: 'text', text: 'Woken and answered.', thinking: 'a wake turn answers', model: MODEL },
      ],
      async (host, api) => {
        await host.prompt('Say one thing by hand.')
        if (!(await untilAsync(() => host.rows.filter(row => row.type === 'outcome').length >= 1, BOUND_MS, 50))) throw new Error('the turn begun by hand did not settle')
        await host.prompt('The wake fired; say one more thing.', { origin: { kind: 'saturn', fire: 'wake', firedAt: new Date().toISOString() } })
        if (!(await untilAsync(() => host.rows.filter(row => row.type === 'outcome').length >= 2, BOUND_MS, 50))) throw new Error('the wake turn did not settle')
        const asked = (words: string): CapturedRequest | undefined => api.messageRequests().find(request => JSON.stringify(request.body).includes(words))
        return [asked('Say one thing by hand.'), asked('The wake fired; say one more thing.'), (host.rows.find(row => row.type === 'session') as { session_id?: string } | undefined)?.session_id] as const
      },
      { ...HOSTED, world: woken, env: { ...HOSTED.env, ANTHROPIC_API_KEY: undefined, MERCURY_DISABLE_NONESSENTIAL_TRAFFIC: '1' } },
    )
    const handBlocks = systemBlocks(byHand)
    const wakeBlocks = systemBlocks(wake)
    const projects = join(woken.home, '.mercury', 'projects')
    const transcript = readdirSync(projects).map(key => join(projects, key, `${sessionId}.jsonl`)).find(existsSync)
    const told = transcript === undefined ? '' : readFileSync(transcript, 'utf8')

    check(
      'the request begun by hand carries the billing tag in block 0 without a workload, and the wake turn carries cc_workload=cron there',
      handBlocks[0]?.startsWith(BILLING) === true && !handBlocks[0].includes('cc_workload') && wakeBlocks[0]?.startsWith(BILLING) === true && wakeBlocks[0].includes('cc_workload=cron;'),
      `by hand: ${handBlocks[0] ?? '(none)'} · wake: ${wakeBlocks[0] ?? '(none)'}`,
    )
    check(
      'everything after block 0 is the same bytes: the rest of the system prompt, the tools and every message the first request carried',
      wake !== undefined &&
        withoutCacheMarks(wakeBlocks.slice(1)) === withoutCacheMarks(handBlocks.slice(1)) &&
        withoutCacheMarks(bodyOf(wake).tools) === withoutCacheMarks(bodyOf(byHand).tools) &&
        withoutCacheMarks(bodyOf(wake).messages?.slice(0, bodyOf(byHand).messages?.length ?? 0)) === withoutCacheMarks(bodyOf(byHand).messages),
      'the wake turn changed more than the billing tag',
    )
    const recorded = existsSync(wakeKept) ? (JSON.parse(readFileSync(wakeKept, 'utf8')) as { last?: { kind?: string; part?: string; path?: string } }).last : undefined
    check('Mercury records no rewrite of sent history for the wake turn', recorded?.kind !== 'rewrite', `${WAKE_CAUSE}. preserved-thinking.json last: ${JSON.stringify(recorded)}`)
    check('the session is told nothing about a rewrite of sent history', transcript !== undefined && !told.includes('Mercury rewrote already-sent history'), `${WAKE_CAUSE}. transcript ${transcript === undefined ? 'not found' : 'carries the notice'}`)

    section("§ The ledger is not blinded: a wake request whose billing tag moved and whose next system block differs by one character is named by that block, not block 0")
    const { judgeAndRecordPrefix } = await import('../../src/models/roads/anthropic/prefixLedger.ts')
    const tag = (workload: string): string => `${BILLING}: cc_version=2.1.346.c3e;cc_entrypoint=headless;${workload}`
    const after = 'You are Mercury, a terminal coding agent.\n\n# Environment\nThe prompt that follows the tag.'
    const history = [
      { role: 'user', content: 'Say one thing by hand.' },
      { role: 'assistant', content: [{ type: 'thinking', thinking: 'the person asked by hand', signature: 'signed' }, { type: 'text', text: 'Begun by hand.' }] },
      { role: 'user', content: 'The wake fired; say one more thing.' },
    ]
    const request = (workload: string, body: string, messages: unknown[]) => ({ system: [{ type: 'text', text: tag(workload) }, { type: 'text', text: body, cache_control: { type: 'ephemeral' } }], tools: [], messages })
    const judged = (label: string, body: string) => {
      judgeAndRecordPrefix(label, 'one conversation', request('', after, history.slice(0, 1)), [null])
      return judgeAndRecordPrefix(label, 'one conversation', request(' cc_workload=cron;', body, history), [null, 'msg_by_hand', null]).mismatch
    }
    const tagOnly = judged('the tag alone', after)
    const both = judged('the tag and one character', after.replace('follows', 'fellows'))
    check('the billing tag moving alone is no rewrite', tagOnly === null, `${WAKE_CAUSE}. The ledger named ${JSON.stringify(tagOnly)}`)
    check(
      'the tag moving with one character in the next block is a rewrite named by that block',
      both !== null && both.path.startsWith('system[1]') && !both.part.includes('block 0'),
      `the ledger named ${JSON.stringify(both)}`,
    )
  }
  {
    section('§ A session whose first reply made two calls; its runner is replaced as a restarted daemon replaces it, and the next request keeps the prefix and its thinking')
    const prior = await runnerTurn('The prior session asks one thing.', [{ kind: 'text', text: 'The prior session answered.', thinking: 'the prior session thinks', model: MODEL }])
    const ledger = readdirSync(join(world.home, '.mercury', 'projects'))
      .map(key => join(world.home, '.mercury', 'projects', key, 'lineage', 'ledger.jsonl'))
      .find(existsSync)
    if (ledger === undefined || prior.sessionId === undefined) throw new Error('the prior session left no lineage ledger')
    const entry = readFileSync(ledger, 'utf8').trim().split('\n').map(line => JSON.parse(line) as { sessionId?: string }).filter(row => row.sessionId === prior.sessionId).at(-1)
    const now = new Date().toISOString()
    const leaveNote = (text: string): void => appendFileSync(ledger, `${JSON.stringify({ ...entry, endedAt: now, outcome: 'closed', handoff: { text, at: now } })}\n`)
    const noteIn = (request: CapturedRequest | undefined): string => [NOTE, NOTE_REWRITTEN, NOTE_AGAIN].find(note => systemText(request).includes(note)) ?? '(none of the three notes)'
    leaveNote(NOTE)

    writeFileSync(join(world.cwd, 'notes.txt'), 'the first note\n')
    writeFileSync(join(world.cwd, 'more.txt'), 'the second note\n')
    const before = await runnerTurn('Read both notes.', [
      { kind: 'stream', blocks: [{ type: 'thinking', deltas: ['read both notes at once'] }], gapMs: 5, model: MODEL, tools: [{ name: 'Read', input: { file_path: join(world.cwd, 'notes.txt') } }, { name: 'Read', input: { file_path: join(world.cwd, 'more.txt') } }] },
      { kind: 'text', text: 'Both notes are read.', thinking: 'both notes are read', model: MODEL },
    ])
    const written = transcriptOf(before.sessionId)
    const records = boundRecordsOf(written)
    const chain = chainOf(written)
    leaveNote(NOTE_REWRITTEN)
    const after = before.sessionId === undefined ? null : await runnerTurn('Now say what the notes held.', [{ kind: 'text', text: 'They held two lines.', thinking: 'recall the two notes', model: MODEL }], { claim: before.sessionId })

    const last = before.requests.at(-1)
    const next = after?.requests[0]
    check('the first runner ran the turn: two calls in one reply, then its answer', before.settled && before.requests.length === 2, `settled ${before.settled}, requests ${before.requests.length}`)
    check(`the system prompt carries the prior session's note in its Lineage section`, systemText(last).includes('# Lineage') && systemText(last).includes(NOTE), noteTagOf(last))
    check(
      'the transcript the first runner left holds its bound_prefix record off the conversation chain, the shape a transcript written before this change has',
      records.length === 1 && !chain.has(records[0]!.recordId ?? ''),
      `bound_prefix records ${records.length}, on the chain ${records.filter(row => chain.has(row.recordId ?? '')).length}`,
    )
    check('the runner that took the session after the restart claimed it and ran its turn', after !== null && after.settled && after.sessionId === before.sessionId && next !== undefined, `settled ${after?.settled}, session ${after?.sessionId} against ${before.sessionId}`)
    check(
      'its first request carries the system prompt with the same bytes as the last request before the restart, though the ledger holds another note by then',
      withoutCacheMarks(bodyOf(next).system) === withoutCacheMarks(bodyOf(last).system) && noteIn(next) === NOTE,
      `${RESUME_CAUSE}. The note before the restart: ${noteIn(last)} · after: ${noteIn(next)}`,
    )
    check(
      'its tools and every message the last request carried come again with the same bytes, so the whole prefix can be read from cache',
      withoutCacheMarks(bodyOf(next).tools) === withoutCacheMarks(bodyOf(last).tools) &&
        withoutCacheMarks(bodyOf(next).messages?.slice(0, bodyOf(last).messages?.length ?? 0)) === withoutCacheMarks(bodyOf(last).messages),
      RESUME_CAUSE,
    )
    check('the API drops no thinking block of that request (no prefix_binding_mismatch)', next !== undefined && bindingDropsFor(next.body).length === 0, `${RESUME_CAUSE}. Dropped: ${JSON.stringify(next === undefined ? null : bindingDropsFor(next.body))}`)
    const kept = join(world.home, '.mercury', 'preserved-thinking.json')
    const keptFor = (sessionId: string | undefined): string | null => {
      if (!existsSync(kept)) return null
      const text = readFileSync(kept, 'utf8')
      return (JSON.parse(text) as { session?: { id?: string } }).session?.id === sessionId ? text.slice(0, 400) : null
    }
    check('Mercury records no dropped thinking for the session', keptFor(before.sessionId) === null, `${RESUME_CAUSE}. preserved-thinking.json: ${keptFor(before.sessionId)}`)

    section('§ A session whose runner went before any reply settled: no bound_prefix record exists, so the next runner composes the system prompt afresh, and nothing was bound')
    const unsettled = await runnerTurn('Start a long answer.', [{ kind: 'hang', deltas: ['Starting'] }], { settle: false })
    const unbound = boundRecordsOf(transcriptOf(unsettled.sessionId))
    leaveNote(NOTE_AGAIN)
    const taken = unsettled.sessionId === undefined ? null : await runnerTurn('Answer it now.', [{ kind: 'text', text: 'Here it is.', thinking: 'answer now', model: MODEL }], { claim: unsettled.sessionId })
    const first = unsettled.requests[0]
    const resumed = taken?.requests[0]
    check('the first runner sent its request and went before the reply settled, leaving no bound_prefix record', first !== undefined && !unsettled.settled && unbound.length === 0, `request sent ${first !== undefined}, records ${unbound.length}`)
    check('the runner that took the session claimed it and ran its turn', taken !== null && taken.settled && resumed !== undefined, `settled ${taken?.settled}`)
    check(
      'with no record to restore, it composed the system prompt afresh: it carries the note the ledger holds at its own request',
      noteIn(first) === NOTE_REWRITTEN && noteIn(resumed) === NOTE_AGAIN,
      `before: ${noteIn(first)} · after: ${noteIn(resumed)}`,
    )
    check('no thinking was bound before the restart, so the API drops none and Mercury records no drop for the session', resumed !== undefined && bindingDropsFor(resumed.body).length === 0 && keptFor(unsettled.sessionId) === null, `dropped: ${JSON.stringify(resumed === undefined ? null : bindingDropsFor(resumed.body))} · preserved-thinking.json: ${keptFor(unsettled.sessionId)}`)
  }
} catch (error) {
  check('the drive ran to completion', false, error instanceof Error ? `${error.name}: ${error.message}` : String(error))
}

console.log(`\n${checks - failures}/${checks} checks passed`)
console.log(failures === 0 ? 'runner-keeps-its-prefix: GREEN' : `runner-keeps-its-prefix: ${failures} FAIL`)
process.exit(failures === 0 ? 0 : 1)
