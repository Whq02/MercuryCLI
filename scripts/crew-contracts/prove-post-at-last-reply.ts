#!/usr/bin/env bun
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { startFixtureApi, type ScriptedTurn } from '../lib/fixtureApi.ts'
import { FIXTURE_API_KEY } from '../lib/firstRunSeed.ts'

assert(process.env.MERCURY_CONFIG_DIR, 'run with a scratch MERCURY_CONFIG_DIR')
const home = mkdtempSync(join(process.env.MERCURY_CONFIG_DIR, 'post-at-last-reply-'))
process.env.MERCURY_CONFIG_DIR = home
process.env.MERCURY_LOCAL_PROBE_TARGETS = 'none'
process.env.MERCURY_CREDENTIAL_STORE = 'file'
;(globalThis as Record<string, unknown>).MACRO = { VERSION: '1.0.0' }

type Scene = 'nobody' | 'named' | 'read'
const SCENES: readonly Scene[] = ['nobody', 'named', 'read']
const BRIEF = (scene: Scene): string => `LAST-REPLY-BRIEF-${scene}`
const WORDS = (scene: Scene): string => `BOARD-WORDS-${scene}`
const REPORT = (scene: Scene): string => `SEAT-REPORT-${scene}`
const ANSWER = (scene: Scene): string => `SEAT-READ-THE-POST-${scene}`
const gates = new Map<Scene, { promise: Promise<void>; open: () => void }>()
for (const kind of SCENES) {
  let open!: () => void
  const promise = new Promise<void>(resolve => { open = resolve })
  gates.set(kind, { promise, open })
}

const script: ScriptedTurn[] = SCENES.flatMap(scene => [
  ...Array.from({ length: 3 }, (): ScriptedTurn => ({ kind: 'text', text: ANSWER(scene), whenBody: WORDS(scene) })),
  { kind: 'paced', deltas: [REPORT(scene).slice(0, 5), REPORT(scene).slice(5)], gapMs: 10, gate: gates.get(scene)!.promise, whenBody: BRIEF(scene) } satisfies ScriptedTurn,
  ...Array.from({ length: 3 }, (): ScriptedTurn => ({ kind: 'text', text: `SEAT-SAID-MORE-${scene}`, whenBody: BRIEF(scene) })),
])
const fixture = await startFixtureApi([...script, ...Array.from({ length: 8 }, (): ScriptedTurn => ({ kind: 'text', text: 'SPARE' }))])
process.env.ANTHROPIC_BASE_URL = fixture.url
process.env.ANTHROPIC_API_KEY = FIXTURE_API_KEY

const root = join(home, 'work')
mkdirSync(root, { recursive: true })
const bootstrap = await import('../../src/boot/process-state/processState.ts')
bootstrap.setOriginalCwd(root)
bootstrap.setCwdState(root)
bootstrap.setProjectRoot(root)
bootstrap.switchSession('00000000-0000-4000-8000-000000001013' as never, root)
bootstrap.setIsInteractive(false)
const { enableConfigs } = await import('../../src/platform/config/globalConfig.ts')
enableConfigs()
const { updateSettingsForSource } = await import('../../src/platform/settings/settings.ts')
updateSettingsForSource('userSettings', { swarm: { enabled: true } })
await import('../../src/engine/tasks/tasks.ts')
const seam = await import('../../src/crew/board/seam.ts')
const { runSwarmCommand } = await import('../../src/commands/swarm/swarm.ts')
const { getDefaultAppState } = await import('../../src/screen/app-state/AppStateStore.ts')
await import('../../src/tools/kit/toolList.ts')
const { CrewmateTool } = await import('../../src/tools/crewmate/CrewmateTool.tsx')
const { getCommandQueue } = await import('../../src/screen/composer/input-core/command-queue.ts')
const { createFileStateCacheWithSizeLimit } = await import('../../src/platform/files/fileStateCache.ts')
const { turnDoor: startTurn } = await import('../../src/engine/turnDoor.ts')
type AppState = ReturnType<typeof getDefaultAppState>

let checks = 0
let failures = 0
function check(label: string, ok: boolean, detail: unknown = ''): void {
  checks++
  if (!ok) failures++
  console.log(`[${ok ? 'PASS' : 'FAIL'}] ${label}${!ok ? ` — ${typeof detail === 'string' ? detail : JSON.stringify(detail)}` : ''}`)
}
const settle = (ms: number): Promise<void> => new Promise(resolve => setTimeout(resolve, ms))
async function until(holds: () => boolean, ms = 30_000): Promise<boolean> {
  const deadline = Date.now() + ms
  while (Date.now() < deadline) {
    if (holds()) return true
    await settle(10)
  }
  return holds()
}

const swarmOn = runSwarmCommand('on')
assert(swarmOn.startsWith('Crew chat messages shown'), `runSwarmCommand('on') failed in src/commands/swarm/swarm.ts: ${swarmOn}`)
const board = seam.swarmStore()!
const { Database } = createRequire(import.meta.url)('bun:sqlite') as { Database: new (path: string, options: { readonly: boolean }) => { query(sql: string): { get(...values: string[]): Record<string, unknown> | null; all(...values: string[]): Record<string, unknown>[] }; close(): void } }
const stored = <T,>(read: (db: InstanceType<typeof Database>) => T): T => {
  const db = new Database(board.view().record!.path, { readonly: true })
  try { return read(db) } finally { db.close() }
}
const dispatchesTo = (agent: string): number => stored(db => Number(db.query('SELECT COUNT(*) AS n FROM wake_dispatches WHERE agent = ?').get(agent)?.n ?? 0))
const deliveryOf = (agent: string, eventId: string): string => stored(db => String(db.query('SELECT state FROM deliveries WHERE recipient = ? AND event = ?').get(agent, eventId)?.state ?? 'none'))

let state = getDefaultAppState() as AppState
const set = (update: (before: AppState) => AppState): void => { state = update(state) }
const seatType = { agentType: 'last-reply', source: 'userSettings', whenToUse: 'a seat of the last-reply scenes', getSystemPrompt: () => 'Answer in one line.' }
let calls = 0
const contextOf = (toolUseId: string) => ({
  abortController: new AbortController(),
  getAppState: () => state,
  setAppState: set,
  setAppStateForTasks: set,
  options: { commands: [], tools: [], engineModel: 'claude-opus-4-8', thinkingConfig: { type: 'disabled' }, mcpClients: [], mcpResources: {}, isNonInteractiveSession: true, debug: false, verbose: false, agentDefinitions: { activeAgents: [seatType], allAgents: [seatType] } },
  messages: [],
  startTurn,
  readFileState: createFileStateCacheWithSizeLimit(100),
  setInProgressToolUseIDs: () => {},
  setResponseLength: () => {},
  updateFileHistoryState: () => {},
  updateAttributionState: () => {},
  toolUseId,
})
const allow = (async (_tool: unknown, input: unknown) => ({ behavior: 'allow', updatedInput: input })) as never
async function launch(scene: Scene): Promise<string> {
  const serial = ++calls
  const result = await CrewmateTool.call({ description: `seat ${scene}`, prompt: BRIEF(scene), crewmate_type: seatType.agentType, name: `seat-${scene}`, run_in_background: true } as never, contextOf(`toolu_launch_${serial}`) as never, allow, { requestId: `req-${serial}`, message: { id: `msg_${serial}` } } as never)
  const agentId = (result.data as { agentId?: string }).agentId
  assert(agentId, `the launch of seat-${scene} returned no agent id: ${JSON.stringify(result.data).slice(0, 300)}`)
  return agentId
}
async function leadPosts(scene: Scene, text: string): Promise<{ ok: boolean; eventId?: string; reach?: { running: string[]; wakes: string[] }; reason?: string }> {
  const tool = seam.swarmTools('main')[0]!
  const input = { op: 'post', kind: 'result', clientOpId: `last-reply-${scene}`, text }
  const result = await tool.call(input as never, contextOf(`toolu_post_${scene}`) as never, allow, {} as never, undefined)
  return result.data as never
}
const requestsOf = (scene: Scene): string[] => fixture.messageRequests().map(request => request.raw).filter(raw => raw.includes(BRIEF(scene)))
const notices = (agent: string): string[] => getCommandQueue().filter(command => command.mode === 'task-notification').map(command => String(command.value)).filter(text => text.includes(`<task-id>${agent}</task-id>`))
const seatOf = (agent: string) => board.seats().find(seat => seat.agent === agent)

const watcher = seam.watchSwarmResumes(() => contextOf('toolu_runner') as never, allow, () => true)
async function drainWatcher(): Promise<void> {
  for (let pass = 0; pass < 2; pass++) {
    watcher.check()
    await new Promise<void>(resolve => setImmediate(resolve))
    await until(() => !watcher.hasPending(), 15_000)
  }
}

const launched = new Map<Scene, string>()

async function scene(kind: Scene): Promise<void> {
  const name = `seat-${kind}`
  const agent = await launch(kind)
  launched.set(kind, agent)
  const asked = await until(() => requestsOf(kind).length >= 1)
  if (kind === 'read') {
    gates.get(kind)!.open()
    await until(() => notices(agent).length > 0)
    const post = await leadPosts(kind, `@${name} ${WORDS(kind)}`)
    const woken = await until(() => requestsOf(kind).some(raw => raw.includes(WORDS(kind))), 15_000)
    check('a post that names a seat already parked wakes it, as before', post.ok && woken && dispatchesTo(agent) === 1, { post, woken, dispatches: dispatchesTo(agent) })
    await until(() => seatOf(agent)?.state === 'parked' && notices(agent).length >= 2, 15_000)
    await drainWatcher()
    check('…and once the seat has read it and ended again, the post starts nothing more', dispatchesTo(agent) === 1 && board.pendingWakes().every(wake => wake.agent !== agent), { dispatches: dispatchesTo(agent), pending: board.pendingWakes() })
    return
  }
  const post = await leadPosts(kind, kind === 'named' ? `@${name} ${WORDS(kind)}` : WORDS(kind))
  const whilePosting = seatOf(agent)?.state
  check(`${kind}: the post lands while the seat writes its last reply`, asked && post.ok && whilePosting === 'running' && requestsOf(kind).length === 1 && notices(agent).length === 0, { asked, post, whilePosting, requests: requestsOf(kind).length, notices: notices(agent).length })
  gates.get(kind)!.open()
  await until(() => notices(agent).length > 0)
  const report = notices(agent)[0] ?? ''
  if (kind === 'nobody') {
    check(`${kind}: the seat ends on its report`, report.includes('<status>completed</status>') && report.includes(REPORT(kind)) && !report.includes(WORDS(kind)), report.slice(0, 500))
    await drainWatcher()
    check('a post that names nobody starts nothing: the seat stays parked and makes no further request', seatOf(agent)?.state === 'parked' && requestsOf(kind).length === 1 && dispatchesTo(agent) === 0 && board.pendingWakes().every(wake => wake.agent !== agent), { state: seatOf(agent)?.state, requests: requestsOf(kind).length, dispatches: dispatchesTo(agent), pending: board.pendingWakes() })
    const waiting = board.boundary(seam.swarmPrincipal(agent)!, new Set())
    check('…and it still waits for the seat\'s next boundary', deliveryOf(agent, post.eventId ?? '') === 'pending' && waiting !== null && waiting.text.includes(WORDS(kind)), { delivery: deliveryOf(agent, post.eventId ?? ''), boundary: waiting?.text.slice(0, 300) })
    return
  }
  const read = requestsOf(kind).find(raw => raw.includes(WORDS(kind))) ?? ''
  check('a post that names the seat is read in the run that wrote its last reply: its next request holds the post and that reply — the turn-end read in src/engine/loop/turn/noToolReply.ts (swarmBoundary in src/crew/board/seam.ts)', read.includes(WORDS(kind)) && read.includes(REPORT(kind)), read.slice(-600))
  check(`${kind}: the seat ends once, on the answer it gave after reading the post`, report.includes('<status>completed</status>') && report.includes(ANSWER(kind)) && notices(agent).length === 1, { notices: notices(agent).length, report: report.slice(0, 500) })
  await until(() => seatOf(agent)?.state === 'parked', 15_000)
  await drainWatcher()
  check('…and nothing wakes it afterwards: no wake is dispatched for a post it has read, and none waits', dispatchesTo(agent) === 0 && deliveryOf(agent, post.eventId ?? '') !== 'pending' && board.pendingWakes().every(wake => wake.agent !== agent) && requestsOf(kind).length === 2 && notices(agent).length === 1, { dispatches: dispatchesTo(agent), delivery: deliveryOf(agent, post.eventId ?? ''), pending: board.pendingWakes(), requests: requestsOf(kind).length, notices: notices(agent).length })
}
for (const kind of SCENES) {
  console.log(`── a post made while a seat writes its last reply: ${kind} ──`)
  try {
    await scene(kind)
  } catch (error) {
    check(`${kind}: the scene ran to its end`, false, error instanceof Error ? error.stack ?? error.message : String(error))
  } finally {
    gates.get(kind)!.open()
  }
}

console.log('── a transfer wider than one post holds still reaches the board ──')
{
  const { observedLeaseHandoffs } = await import('../../src/crew/payloads/observed.ts')
  const { announceObservedPayloads } = await import('../../src/crew/agent-results/announce.ts')
  const giver = launched.get('nobody') ?? ''
  const wide = Array.from({ length: 600 }, (_, index) => `src/wide/part-${String(index).padStart(3, '0')}/`)
  const handoffs = observedLeaseHandoffs({ record: 'lease generation 9', paths: wide, fromAgent: giver, toAgent: 'main', commitSha: null })
  const sent = announceObservedPayloads({ fromAgent: giver, toAgent: 'main', text: 'WIDE-TRANSFER of 600 paths', payloads: handoffs }).board
  const carried = board.read(seam.swarmPrincipal('main')!, { since: 0 }).events.filter(event => event.text.startsWith('WIDE-TRANSFER'))
  const arrived = carried.flatMap(event => (event.payloads ?? []).flatMap(payload => (payload.kind === 'lease_handoff' ? payload.paths : [])))
  check('a lease transfer of 600 paths makes more records than one post holds: the notice goes out in as many posts as it takes and every path arrives once — announceObservedPayloads in src/crew/agent-results/announce.ts, crewPayloadGroups in src/crew/payloads/contracts.ts', handoffs.length > 8 && sent && carried.length >= 2 && carried.every(event => (event.payloads ?? []).length <= 8) && arrived.length === 600 && new Set(arrived).size === 600, { records: handoffs.length, sent, posts: carried.map(event => `${event.text} [${(event.payloads ?? []).length}]`), paths: arrived.length })
}

watcher.stop()
runSwarmCommand('off')
await fixture.close()

console.log('── the store, a seat at a time: what a seat left unread when it parked ──')
{
  const { open } = await import('../../src/crew/board/implementation.ts')
  const session = '00000000-0000-4000-8000-000000001014'
  const store = open(join(home, 'store-rows.sqlite'), session)
  let runs = 0
  const seat = (agentId: string, name: string, team?: string) => ({ author: { sessionId: session, agentId, executionId: `run-${++runs}` }, name, ...(team === undefined ? {} : { team }) })
  const lead = seat('main', 'main')
  store.enroll(lead)
  const wakesFor = (agent: string): string[] => store.pendingWakes().filter(wake => wake.agent === agent).map(wake => wake.eventId)
  const posted = (by: ReturnType<typeof seat>, id: string, kind: 'ask' | 'result', text: string): string => {
    const receipt = store.post(by, { clientOpId: id, kind, text })
    assert(receipt.ok, `the post ${id} was refused by src/crew/board/store/posting.ts: ${receipt.ok ? '' : receipt.reason}`)
    return receipt.eventId
  }
  try {
    const mate = seat('amate001', 'mate', 'deck')
    const captain = seat('acap0001', 'cap', 'deck')
    store.enroll(mate)
    store.enroll(captain)
    const made = store.assignCaptain(lead, 'deck', 'cap')
    assert(made.ok, `assignCaptain refused in src/crew/board/store/enrollment.ts: ${JSON.stringify(made)}`)
    const traffic = posted(mate, 'deck-result', 'result', 'DECK-RESULT for the team')
    store.settle(captain)
    store.complete(captain, 'completed')
    check('a captain\'s standing wait starts where it parks: team traffic that names nobody, unread when it parked, starts nothing, as before', traffic !== '' && wakesFor(captain.author.agentId).length === 0, store.pendingWakes())
    const afterParking = posted(mate, 'deck-later', 'result', 'DECK-RESULT after the captain parked')
    check('…and the next team post wakes it, as before', wakesFor(captain.author.agentId).join() === afterParking, { pending: store.pendingWakes(), afterParking })

    const waiter = seat('await001', 'waiter')
    store.enroll(waiter)
    posted(waiter, 'waiter-wait', 'ask', '@main wake me when kind result')
    const matched = posted(mate, 'mate-result', 'result', 'MATE-RESULT naming nobody')
    store.settle(waiter)
    store.complete(waiter, 'completed')
    check('a declared wait that matched while its seat ran wakes it when it parks, as before', wakesFor(waiter.author.agentId).join() === matched, { pending: store.pendingWakes(), matched })

    const reader = seat('aread001', 'reader')
    store.enroll(reader)
    const seen = posted(mate, 'reader-named', 'result', '@reader READ-AT-A-BOUNDARY')
    const packet = store.boundary(reader, new Set())
    store.presented(reader, packet?.eventIds ?? [], 'request-1', [])
    store.settle(reader)
    store.complete(reader, 'completed')
    check('a post a seat read at a boundary before it parked starts nothing', packet !== null && packet.eventIds.includes(seen) && wakesFor(reader.author.agentId).length === 0, { packet: packet?.eventIds, pending: store.pendingWakes() })

    const crowd = seat('acrowd01', 'crowd')
    store.enroll(crowd)
    posted(mate, 'crowd-all', 'result', '@all EVERYONE-HEARS-THIS')
    store.settle(crowd)
    store.complete(crowd, 'completed')
    check('@all on its own names no seat: unread at parking, it starts nothing', wakesFor(crowd.author.agentId).length === 0, store.pendingWakes())

    const halted = seat('ahalt001', 'halted')
    store.enroll(halted)
    posted(mate, 'halted-named', 'result', '@halted WORDS-FOR-A-STOPPED-SEAT')
    store.settle(halted)
    store.complete(halted, 'stopped')
    check('a seat the operator stopped is not started by a post it left unread', wakesFor(halted.author.agentId).length === 0, store.pendingWakes())

    const broken = seat('afail001', 'broken')
    store.enroll(broken)
    const leftUnread = posted(mate, 'broken-named', 'result', '@broken WORDS-A-FAILED-SEAT-LEFT-UNREAD')
    store.settle(broken)
    store.complete(broken, 'failed')
    const stillWaiting = store.boundary(broken, new Set())
    check('a seat whose run failed does not start itself again on a post it left unread — only a completed run turns its unread posts into a wake (complete in src/crew/board/store/wakes.ts)', wakesFor(broken.author.agentId).length === 0 && stillWaiting !== null && stillWaiting.eventIds.includes(leftUnread), { pending: store.pendingWakes(), waiting: stillWaiting?.eventIds, leftUnread })
    const peerAfterFailure = posted(mate, 'broken-again', 'result', '@broken PEER-WORDS-AFTER-THE-FAILURE')
    check('…a peer post that names the failed seat starts nothing: only the lead or the owner wakes a failed seat (posted in src/crew/board/wakeState.ts)', wakesFor(broken.author.agentId).length === 0, { pending: store.pendingWakes(), peerAfterFailure })
    const afterFailure = posted(lead, 'broken-lead', 'ask', '@broken LEAD-WORDS-AFTER-THE-FAILURE')
    const retry = store.pendingWakes().find(candidate => candidate.agent === broken.author.agentId)
    const retryClaim = retry === undefined ? null : store.claimWake(lead, retry)
    const retryPacket = retryClaim === null ? null : store.wakePacket(lead, retryClaim)
    check('…the posts wait for it: the lead\'s post that names the failed seat wakes it, and that one packet carries the posts it left unread too', retry?.eventId === afterFailure && retryPacket !== null && retryPacket.text.includes('WORDS-A-FAILED-SEAT-LEFT-UNREAD') && retryPacket.text.includes('PEER-WORDS-AFTER-THE-FAILURE') && retryPacket.text.includes('LEAD-WORDS-AFTER-THE-FAILURE'), { retry, afterFailure, packet: retryPacket?.text.slice(0, 400) })

    const early = seat('aearly01', 'early')
    store.enroll(early)
    const named = posted(mate, 'early-named', 'result', '@early WORDS-BEFORE-THE-NOTICE')
    store.settle(early)
    check('a seat whose run has ended but whose completion is not yet told is not resumed early', wakesFor(early.author.agentId).length === 0, store.pendingWakes())
    store.complete(early, 'completed')
    const wake = store.pendingWakes().find(candidate => candidate.agent === early.author.agentId)
    const claim = wake === undefined ? null : store.claimWake(lead, wake)
    const carried = claim === null ? null : store.wakePacket(lead, claim)
    check('…and once it is told, the one wake carries the post', wakesFor(early.author.agentId).length === 0 && claim !== null && claim.eventId === named && carried !== null && carried.text.includes('WORDS-BEFORE-THE-NOTICE'), { wake, claim, carried: carried?.text.slice(0, 200) })

    const twice = seat('atwice01', 'twice')
    store.enroll(twice)
    posted(mate, 'twice-one', 'result', '@twice FIRST-WORDS')
    posted(mate, 'twice-two', 'result', '@twice SECOND-WORDS')
    store.settle(twice)
    store.complete(twice, 'completed')
    const first = store.pendingWakes().find(candidate => candidate.agent === twice.author.agentId)
    const held = first === undefined ? null : store.claimWake(lead, first)
    const both = held === null ? null : store.wakePacket(lead, held)
    const second = store.pendingWakes().find(candidate => candidate.agent === twice.author.agentId)
    check('two posts that name a seat while it wrote are one wake: its packet carries both and no second wake waits behind it', held !== null && both !== null && both.text.includes('FIRST-WORDS') && both.text.includes('SECOND-WORDS') && second === undefined, { held, second, packet: both?.text.slice(0, 300) })
  } finally {
    store.close()
  }
}
console.log(`\n${checks} checks, ${failures} failures`)
process.exit(failures === 0 ? 0 : 1)
