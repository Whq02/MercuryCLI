#!/usr/bin/env bun
// gate-watch: src/commands/memory/** src/screen/memory/** src/screen/settings/config/** src/tools/memory/** src/tools/journal/** src/tools/kit/toolList.ts
// gate-watch: src/engine/system-prompt/defaultSystemPrompt.ts src/engine/system-prompt/systemPromptSections.ts src/platform/settings/settings.ts src/platform/settings/settingsCache.ts scripts/lib/settingsPopupHarness.ts
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdirSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { KEY, mountOffscreen, pinScratchHome, releaseScratchHome, settle, waitFor, type Mounted } from '../lib/settingsPopupHarness.ts'

const AS_SCREEN = '--as-screen'
const AT_HOME = '--in-the-home-folder'
const SELF = realpathSync(process.argv[1]!)
const asScreen = process.argv.includes(AS_SCREEN)
const chatHome = process.env.MERCURY_CONFIG_DIR ?? ''
const pinned = pinScratchHome('memory-switch')
const HOME = asScreen ? chatHome : realpathSync(pinned)
process.env.MERCURY_CONFIG_DIR = HOME
process.env.MERCURY_CREDENTIAL_STORE = 'file'
process.env.MERCURY_EMBED_ENGINE = 'off'
process.env.MERCURY_LOCAL_PROBE_TARGETS = 'none'
process.env.ANTHROPIC_BASE_URL = 'http://127.0.0.1:9'
process.env.ANTHROPIC_API_KEY = 'proof-key-ci-gate-not-a-real-key'
for (const key of ['MERCURY_HOME', 'MERCURY_BARE', 'MERCURY_PROMPT_LAYERS', 'MERCURY_PROMPT_REPLACE_FILE', 'MERCURY_LOCAL_PROMPT_PROFILE']) delete process.env[key]
;(globalThis as Record<string, unknown>).MACRO = { VERSION: '1.0.0' }
const PROJECT = join(HOME, 'project')
const USER_FILE = join(HOME, 'settings.json')
const PROJECT_FILE = join(PROJECT, '.mercury', 'settings.json')
const LOCAL_FILE = join(PROJECT, '.mercury', 'settings.local.json')

const state = await import('../../src/boot/process-state/processState.ts')
const { enableConfigs } = await import('../../src/platform/config/globalConfig.ts')
const command = await import('../../src/commands/memory/memory.tsx')
const popupStore = await import('../../src/screen/cockpit/settingsPopup.ts')

async function say(word: string): Promise<{ receipt: string | undefined; popup: boolean }> {
  let receipt: string | undefined
  await command.call(((text?: string) => { receipt = text }) as never, { readFileState: new Map(), messages: [] } as never, word)
  const popup = popupStore.isSettingsPopupOpen()
  if (popup) popupStore.closeSettingsPopup()
  return { receipt, popup }
}

if (asScreen) {
  const folder = process.argv.includes(AT_HOME) ? realpathSync(dirname(HOME)) : PROJECT
  state.setOriginalCwd(folder)
  state.setCwdState(folder)
  state.setProjectRoot(folder)
  state.setIsInteractive(true)
  enableConfigs()
  const said = await say(process.argv[process.argv.indexOf(AS_SCREEN) + 1] ?? '')
  process.stdout.write(`${said.receipt ?? (said.popup ? '(no receipt: the Memory Centre opened)' : '(no receipt)')}\n`)
  await releaseScratchHome(pinned)
  process.exit(0)
}

let failures = 0
let checks = 0
function check(label: string, ok: boolean, detail = '', fix = ''): void {
  checks++
  if (!ok) failures++
  console.log(`  [${ok ? 'PASS' : 'FAIL'}] ${label}${!ok && detail ? ` — ${detail.slice(0, 900)}` : ''}${!ok && fix ? ` — to fix: ${fix}` : ''}`)
}
const section = (title: string): void => console.log(`\n${'─'.repeat(76)}\n${title}\n${'─'.repeat(76)}`)
const j = (value: unknown): string => JSON.stringify(value)
setTimeout(() => {
  console.log('  [FAIL] the proof ended within its four minutes — look at the last section printed above')
  process.exit(1)
}, 240_000).unref()

const FIX_WORDS = '/memory off|on are answered in src/commands/memory/memory.tsx (call) through setMemory and memorySwitchReceipt in src/sessions/mneme/memorySwitch.ts'
const FIX_OUTRANKED = 'setMemory in src/sessions/mneme/memorySwitch.ts writes only where your own setting decides: when memoryInForce() is not yours it answers overruled with no write, and the /config row (src/screen/settings/config/configRowsMemory.tsx) asks memoryInForce() before writeSource'
const FIX_PROMPT = 'the memory, memory_at_start, project_estate and local_estate sections of src/engine/system-prompt/defaultSystemPrompt.ts are keyed on mnemeEnabled() the way entry_page is'
const FIX_TOOLS = 'the four memory tools refuse in validateInput (src/tools/memory/MemoryTools.ts) with memoryOffRefusal of src/sessions/mneme/memorySwitch.ts; Journal refuses through journalStageRefusal in src/sessions/mneme/journal.ts'
const FIX_SEAM = 'runTurn in src/daemon/runner/runnerTurn.ts calls resetSettingsCache() beside applyLiveBootMenuEnv() so the turn reads the settings files again'
const FIX_CENTRE = 'the off row is factsRow in src/screen/memory/memoryCentreLayout.ts; its next step is memoryOffStep of src/sessions/mneme/memorySwitch.ts, handed in by src/screen/memory/centre/rows.ts'
const FIX_ROSTER = 'runTurn in src/daemon/runner/runnerTurn.ts calls declareMemorySwitchMove() of src/sessions/mneme/memorySwitchTurn.ts, which releases the conversation\'s latched roster through declareRosterChange when the switch moved since the last turn'
const FIX_ROW = 'the Memory row is the first of configMemoryRows in src/screen/settings/config/configRowsMemory.tsx: id memory.enabled, its value memoryInForce().on, its write writeSource'

const GIT_ENV = { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' }
const git = (...args: string[]): void => {
  const run = spawnSync('git', ['-c', 'user.name=proof', '-c', 'user.email=proof@example.invalid', '-c', 'commit.gpgsign=false', ...args], { cwd: PROJECT, env: GIT_ENV, encoding: 'utf8' })
  if (run.status !== 0) throw new Error(`git ${args.join(' ')} failed: ${run.stderr}`)
}
mkdirSync(join(PROJECT, 'src'), { recursive: true })
writeFileSync(join(PROJECT, 'src', 'ledgerView.ts'), 'export const view = 1\n')
git('init', '-q', '-b', 'lane/garnet-ledger')
git('add', '.')
git('commit', '-q', '-m', 'first')
process.chdir(PROJECT)
state.setOriginalCwd(PROJECT)
state.setCwdState(PROJECT)
state.setProjectRoot(PROJECT)
state.setIsInteractive(true)
enableConfigs()
writeFileSync(USER_FILE, `${JSON.stringify({ memory: { journal: true } }, null, 2)}\n`)

const { resetSettingsCache } = await import('../../src/platform/settings/settingsCache.ts')
const { isMnemeEnabled, mnemeProjectKey, getMemoryBaseDir } = await import('../../src/sessions/mneme/paths.ts')
const { mnemeLibraryDir } = await import('../../src/sessions/mneme/mnemeGates.ts')
const { retainItems, _resetMemoryVerbSessionStateForTesting } = await import('../../src/sessions/mneme/memoryVerbs.ts')
const { maybeConsolidate } = await import('../../src/sessions/mneme/mnemeConsolidate.ts')
const { listArchiveDocs, listTopicDocs } = await import('../../src/sessions/mneme/mnemeLibrary.ts')
const { pinFact } = await import('../../src/sessions/mneme/mnemeUsage.ts')
const { pendingRows } = await import('../../src/sessions/mneme/mnemeBuffer.ts')
const { lookupFacts } = await import('../../src/sessions/mneme/mnemeLookup.ts')
const ledger = await import('../../src/sessions/mneme/ledger.ts')
const { closeLineageSession } = await import('../../src/sessions/mneme/lineageSession.ts')
const { MEMORY_AT_START_HEADING } = await import('../../src/sessions/mneme/entryKnapsack.ts')
const { ENTRY_PAGE_HEADING } = await import('../../src/sessions/mneme/entryPage.ts')
const { getSystemPrompt } = await import('../../src/engine/system-prompt/defaultSystemPrompt.ts')
const { clearSystemPromptSections } = await import('../../src/engine/system-prompt/systemPromptSections.ts')
const { getAllBaseTools, getTools } = await import('../../src/tools/kit/toolList.ts')
const { getEmptyToolPermissionContext } = await import('../../src/tools/kit/tool.ts')
const { RetainTool, RecallTool, ReflectTool, CorrectTool } = await import('../../src/tools/memory/MemoryTools.ts')
const { JournalTool } = await import('../../src/tools/journal/JournalTool.ts')
const turn = await import('../../src/daemon/runner/runnerTurn.ts')
const { buildCentreRows } = await import('../../src/screen/memory/centre/rows.ts')
const { createRunnerState } = await import('../../src/daemon/runner/runnerPorts.ts')

const MODEL = 'claude-fable-5-1'
const LOCAL_MODEL = 'local/Qwen/Qwen3-32B'
const FACT = 'the garnet ledger view is rendered by src/ledgerView.ts'
const RULE = 'every lane branch is cut from the fold tip'
const NOTE = 'The work: the garnet ledger view.'
const TASK = { prompt: 'what renders the garnet ledger view?' }
const MEMORY_TOOLS = ['Retain', 'Recall', 'Reflect', 'Correct', 'Journal']
const CENTRE_OFF_SENTENCE = 'memory is disabled in settings (memory.enabled) — nothing is loaded, saved or looked up'
const dir = mnemeLibraryDir()
const PK = mnemeProjectKey()

const seqOf = (text: string): number => {
  for (const doc of [...listTopicDocs(dir), ...listArchiveDocs(dir)]) for (const part of doc.sections) for (const entry of part.entries) if (entry.text === text) return entry.seq
  throw new Error(`no fact reads ${text}`)
}
mkdirSync(dir, { recursive: true })
for (const [content, topic] of [[FACT, 'garnet'], [RULE, 'lanes']] as const) {
  _resetMemoryVerbSessionStateForTesting()
  const [outcome] = retainItems([{ content, topic }], { session: 'switch-proof-seed' }, dir)
  if (outcome?.status !== 'stored') throw new Error(`the seed was refused: ${j(outcome)}`)
}
maybeConsolidate({ force: true, dir })
pinFact(seqOf(RULE), dir, new Date(), { asked: true })
maybeConsolidate({ force: true, dir })
ledger.openEntry(PK, { sessionId: 'earlier-session', model: MODEL })
ledger.recordFile(PK, 'earlier-session', join(PROJECT, 'src', 'ledgerView.ts'))
ledger.closeEntry(PK, 'earlier-session', { outcome: 'closed', handoff: NOTE })

const rawUser = (): { memory?: { enabled?: boolean; journal?: boolean } } => JSON.parse(readFileSync(USER_FILE, 'utf8'))
const walk = (root: string): string[] => {
  let names: string[]
  try {
    names = readdirSync(root).sort()
  } catch {
    return []
  }
  return names.flatMap(name => {
    const path = join(root, name)
    return statSync(path).isDirectory() ? walk(path) : [path]
  })
}
type Snapshot = Map<string, string>
const libraryBytes = (): Snapshot => new Map(walk(join(getMemoryBaseDir(), 'projects')).map(path => [path, createHash('sha256').update(readFileSync(path)).digest('hex')]))
const libraryAtRest = async (): Promise<Snapshot> => {
  let held = libraryBytes()
  for (let i = 0; i < 40; i++) {
    await settle(250)
    const now = libraryBytes()
    if ([...new Set([...held.keys(), ...now.keys()])].every(path => held.get(path) === now.get(path))) return now
    held = now
  }
  return held
}
const movedSince = (before: Snapshot): string[] => {
  const after = libraryBytes()
  return [...new Set([...before.keys(), ...after.keys()])].filter(path => before.get(path) !== after.get(path)).map(path => path.slice(HOME.length + 1))
}

type Chat = { baseToolNames: Set<string>; sessionTools: unknown[]; deny: string[] }
function startChat(deny: string[] = []): Chat {
  clearSystemPromptSections()
  const context = { ...getEmptyToolPermissionContext(), alwaysDenyRules: deny.length > 0 ? { session: deny } : {} }
  return { baseToolNames: new Set(getAllBaseTools().map(tool => tool.name)), sessionTools: [...getTools(context as never)], deny }
}
const appStateOf = (chat: Chat): unknown => ({ mcp: { clients: [], commands: [], tools: [] }, toolPermissionContext: { ...getEmptyToolPermissionContext(), alwaysDenyRules: chat.deny.length > 0 ? { session: chat.deny } : {} } })
const turnTools = (chat: Chat): Array<{ name: string }> => turn.assembleTurnTools(appStateOf(chat) as never, undefined, { answerSchemaOf: () => undefined, baseToolNames: chat.baseToolNames, sessionTools: chat.sessionTools } as never)
const namesOf = (chat: Chat): string[] => turnTools(chat).map(tool => tool.name)
const memoryToolsIn = (names: readonly string[]): string[] => MEMORY_TOOLS.filter(name => names.includes(name))
const promptOf = async (chat: Chat, model: string = MODEL): Promise<string> => (await getSystemPrompt(turnTools(chat) as never, model, [], undefined, TASK)).join('\n\n')
const sectionValue = (name: string): string | null => state.getSystemPromptSectionCache().get(name)?.value ?? null
const sectionList = (): string => [...state.getSystemPromptSectionCache().entries()].map(([name, saved]) => `${name} ${saved.value === null ? '—' : saved.value.length}`).join(' · ')
const carries = (prompt: string): { page: boolean; rule: boolean; atStart: boolean; entry: boolean; pin: boolean } => ({
  page: prompt.includes('\n# Memory\n') || prompt.startsWith('# Memory\n'),
  rule: prompt.includes(RULE),
  atStart: prompt.includes(MEMORY_AT_START_HEADING),
  entry: prompt.includes(ENTRY_PAGE_HEADING),
  pin: prompt.includes('(Retain with pin)'),
})

let n = 0
const user = (text: string): unknown => ({ type: 'user', uuid: `u-${++n}`, timestamp: new Date().toISOString(), message: { role: 'user', content: text } })
const contextOf = (messages: unknown[]): never => {
  const held = { toolPermissionContext: { ...getEmptyToolPermissionContext(), mode: 'default' }, tasks: {}, sessionHooks: new Map() }
  return {
    options: { tools: [], commands: [], verbose: false, mcpClients: [], isNonInteractiveSession: true, agentDefinitions: { activeAgents: [], allAgents: [] } },
    abortController: new AbortController(),
    messages,
    readFileState: new Map(),
    toolUseId: `toolu_switch_${n}`,
    getAppState: () => held,
    setAppState: () => undefined,
  } as never
}
const door = (async () => ({ behavior: 'allow', updatedInput: {} })) as never
const parent = { type: 'assistant', uuid: 'switch-proof', message: { id: 'msg_switch_proof', role: 'assistant', content: [] } } as never
type AnyTool = { name: string; validateInput?: (input: never, context: never) => unknown; call: (input: never, context: never, door: never, parent: never) => Promise<{ data: unknown }> }
const gateOf = async (tool: AnyTool, input: unknown): Promise<string | null> => {
  const verdict = (await tool.validateInput?.(input as never, contextOf([]))) as { result?: boolean; message?: string } | undefined
  return verdict?.result === false ? (verdict.message ?? '') : null
}
const invoke = async (tool: AnyTool, input: unknown, messages: unknown[]): Promise<{ refused: string | null; data?: unknown }> => {
  const refused = await gateOf(tool, input)
  if (refused !== null) return { refused }
  return { refused: null, data: (await tool.call(input as never, contextOf(messages), door, parent)).data }
}
const retain = (content: string) => {
  _resetMemoryVerbSessionStateForTesting()
  return invoke(RetainTool as never, { items: [{ content, topic: 'heron' }] }, [user(`remember: ${content}`)])
}
const storedCount = (result: { data?: unknown }): number => (result.data as { stored?: number } | undefined)?.stored ?? 0
const recall = () => invoke(RecallTool as never, { query: 'garnet ledger view' }, [])
const pointerCount = (result: { data?: unknown }): number => ((result.data as { pointers?: unknown[] } | undefined)?.pointers ?? []).length
const saysOffAndOn = (words: string | null | undefined): boolean => typeof words === 'string' && /memory is off/i.test(words) && words.includes('/memory on') && !/\n/.test(words.trim())
const shown = (receipt: string | undefined): string => (receipt ?? '(no receipt)').split('\n').map(line => `    │ ${line}`).join('\n')
const twoLines = (words: string): boolean => words.split('\n').length === 2 && words.split('\n').every(line => line.trim() !== '')
const lookup = (): string[] => lookupFacts('garnet ledger view rendered').map(hit => hit.text)

try {
  section('row 2 · a chat started with memory on: the prompt, the turn\'s tool list, an automatic lookup, a retain')
  check('memory is on at the start', isMnemeEnabled())
  const chatA = startChat()
  const onA = await promptOf(chatA)
  const onASections = { memory: sectionValue('memory'), atStart: sectionValue('memory_at_start'), entry: sectionValue('entry_page'), estate: sectionValue('project_estate') }
  console.log(`    started on  · ${onA.length} characters · ${sectionList()}`)
  check('the prompt carries the memory page with the pinned rule, Memory at start, the entry page, and the estate names Retain', j(carries(onA)) === j({ page: true, rule: true, atStart: true, entry: true, pin: true }) && onASections.atStart?.includes(FACT) === true && onASections.entry?.includes(NOTE) === true, j(carries(onA)))
  const onANames = namesOf(chatA)
  check('the turn\'s tool list, as the runner assembles it, carries Retain, Recall, Reflect, Correct and Journal', j(memoryToolsIn(onANames)) === j(MEMORY_TOOLS), j(memoryToolsIn(onANames)))
  check('an automatic lookup finds the fact', lookup().includes(FACT), j(lookup()))
  const stored = await retain('the heron staging box sits in rack four')
  check('a retain stores', stored.refused === null && storedCount(stored) === 1 && pendingRows(dir).some(row => row.text === 'the heron staging box sits in rack four'), j(stored))
  check('a recall reads the library', pointerCount(await recall()) > 0)

  section('row 1 · /memory off through the command\'s own call')
  const off = await say('off')
  console.log(shown(off.receipt))
  check('/memory off writes memory.enabled false to the user settings and opens nothing', rawUser().memory?.enabled === false && !off.popup, `${j(rawUser().memory)} · popup ${off.popup}`, FIX_WORDS)
  check('the receipt says memory is off, from the next message, nothing recalled or saved, the tools not offered, what the chat holds stays, and /memory on, on two lines so the screen paints it whole in the chat', typeof off.receipt === 'string' && off.receipt.startsWith('Memory is off.') && /next message/.test(off.receipt) && /nothing is recalled or saved/.test(off.receipt) && /memory tools are not offered/.test(off.receipt) && /What this chat already holds stays/.test(off.receipt) && off.receipt.includes('/memory on') && twoLines(off.receipt), String(off.receipt), FIX_WORDS)
  const offFile = readFileSync(USER_FILE, 'utf8')
  const offAgain = await say('off')
  check('a second /memory off says it is already off and writes nothing', offAgain.receipt === 'Memory is already off.' && readFileSync(USER_FILE, 'utf8') === offFile && !offAgain.popup, String(offAgain.receipt), FIX_WORDS)

  section('row 3 · after off: the prompt, the tool list, the lookup, the tools, the library')
  const before = await libraryAtRest()
  const offA = await promptOf(chatA)
  console.log(`    after off   · ${offA.length} characters · ${sectionList()}`)
  check('the prompt carries no memory page, no pinned rule, no Memory at start, no entry page, and the estate reads as it does without Retain', j(carries(offA)) === j({ page: false, rule: false, atStart: false, entry: false, pin: false }), j(carries(offA)), FIX_PROMPT)
  const offANames = namesOf(chatA)
  check('the turn\'s tool list carries none of the five memory tools', memoryToolsIn(offANames).length === 0, j(memoryToolsIn(offANames)))
  check('an automatic lookup finds nothing', lookup().length === 0, j(lookup()))
  const refusedRetain = await retain('the osprey box sits in rack nine')
  check('a retain refuses in one sentence that says memory is off and /memory on turns it on', saysOffAndOn(refusedRetain.refused), j(refusedRetain), FIX_TOOLS)
  const refusedRecall = await recall()
  check('a recall refuses in the same sentence and reads nothing', saysOffAndOn(refusedRecall.refused) && refusedRecall.refused === refusedRetain.refused, j({ refused: refusedRecall.refused, pointers: pointerCount(refusedRecall) }), FIX_TOOLS)
  const reflectGate = await gateOf(ReflectTool as never, { query: 'what renders the ledger view?' })
  const correctGate = await gateOf(CorrectTool as never, { op: 'retract', id: `seq:${seqOf(FACT)}`, reason: 'the proof asks' })
  check('Reflect and Correct refuse in the same sentence', reflectGate === refusedRetain.refused && correctGate === refusedRetain.refused && saysOffAndOn(reflectGate), j({ reflectGate, correctGate }), FIX_TOOLS)
  const journal = (await JournalTool.call({ entry: 'The operator switched memory off.' } as never)).data as { staged: boolean; reason?: string }
  check('Journal refuses and its refusal says memory is off and /memory on turns it on', journal.staged === false && saysOffAndOn(journal.reason), j(journal), FIX_TOOLS)
  const centreOff = (await buildCentreRows('overview', ''))[0]?.overview
  check('the Memory Centre\'s off row keeps its place and its sentence and opens on the next step, /memory on', centreOff?.id === 'facts' && centreOff.state === 'off' && centreOff.detail === `/memory on turns it on · ${CENTRE_OFF_SENTENCE}`, j(centreOff), FIX_CENTRE)
  await settle(600)
  check('the library\'s bytes are unchanged by all of it', movedSince(before).length === 0, `moved: ${movedSince(before).join(', ')}`)

  section('row 1 · /memory on through the command\'s own call')
  const on = await say('on')
  console.log(shown(on.receipt))
  check('/memory on writes memory.enabled true and its receipt names the memory page, the pinned rules and the tools from the next message', rawUser().memory?.enabled === true && typeof on.receipt === 'string' && on.receipt.startsWith('Memory is on.') && /next message/.test(on.receipt) && /memory page/.test(on.receipt) && /pinned rules/.test(on.receipt) && /memory tools/.test(on.receipt) && on.receipt.includes('/memory off') && twoLines(on.receipt), `${j(rawUser().memory)} · ${String(on.receipt)}`, FIX_WORDS)
  const onAgain = await say('on')
  check('a second /memory on says it is already on', onAgain.receipt === 'Memory is already on.' && !onAgain.popup, String(onAgain.receipt), FIX_WORDS)

  section('row 4 · after on: all restored, the sections byte for byte those of row 2')
  const onA2 = await promptOf(chatA)
  console.log(`    after on    · ${onA2.length} characters · ${sectionList()}`)
  check('the memory page, Memory at start and the entry page are byte for byte those the chat started with', sectionValue('memory') === onASections.memory && sectionValue('memory_at_start') === onASections.atStart && sectionValue('entry_page') === onASections.entry && onASections.memory !== null, '', FIX_PROMPT)
  check('the whole prompt is byte for byte the one the chat started with', onA2 === onA, `${onA.length} vs ${onA2.length}`, FIX_PROMPT)
  check('the tool list is the one the chat started with', j(namesOf(chatA)) === j(onANames))
  check('the lookup finds the fact again and a retain stores again', lookup().includes(FACT) && storedCount(await retain('the osprey box sits in rack nine')) === 1)

  section('row 3 · the switched-off chat equals a chat started with memory off · row 5 · started off, then on, then off')
  await say('off')
  const offA2 = await promptOf(chatA)
  check('switching off a second time serves the earlier off prompt byte for byte', offA2 === offA && j(carries(offA2)) === j(carries(offA)), `${offA.length} vs ${offA2.length}`, FIX_PROMPT)
  const chatB = startChat()
  const offB = await promptOf(chatB)
  const offBNames = namesOf(chatB)
  console.log(`    started off · ${offB.length} characters · ${sectionList()}`)
  check('a chat started with memory off carries none of the sections and none of the tools', j(carries(offB)) === j({ page: false, rule: false, atStart: false, entry: false, pin: false }) && memoryToolsIn(offBNames).length === 0, j([carries(offB), memoryToolsIn(offBNames)]))
  check('the prompt and the tool list of the chat that was switched off equal those of the chat started off', offA === offB && j(offANames) === j(offBNames), `${offA.length} vs ${offB.length} · ${j(offANames.filter(name => !offBNames.includes(name)))}`, FIX_PROMPT)
  await say('on')
  const onB = await promptOf(chatB)
  const onBNames = namesOf(chatB)
  console.log(`    then on     · ${onB.length} characters · ${sectionList()}`)
  check('switched on, the chat that started off gains the memory page with the pinned rule, Memory at start, the entry page and the estate\'s Retain', j(carries(onB)) === j({ page: true, rule: true, atStart: true, entry: true, pin: true }), j(carries(onB)), FIX_PROMPT)
  check('…and the five tools, and the lookup finds the fact', j(memoryToolsIn(onBNames)) === j(MEMORY_TOOLS) && lookup().includes(FACT), j(memoryToolsIn(onBNames)))
  const chatC = startChat()
  const onC = await promptOf(chatC)
  check('its prompt and tool list equal those of a chat started with memory on', onB === onC && j(onBNames) === j(namesOf(chatC)), `${onB.length} vs ${onC.length}`, FIX_PROMPT)
  const chatB2 = startChat()
  await say('off')
  const offB1 = await promptOf(chatB2)
  await say('on')
  const onB1 = await promptOf(chatB2)
  await say('off')
  const offB2 = await promptOf(chatB2)
  check('started off, on, off again: the second off is byte for byte the first, with no memory tool', offB2 === offB1 && onB1 !== offB1 && memoryToolsIn(namesOf(chatB2)).length === 0 && lookup().length === 0, `${offB1.length} vs ${offB2.length}`, FIX_PROMPT)
  await say('on')

  section('the estate with Retain withheld by a deny rule · the local prompt profile')
  const chatD = startChat(['Retain'])
  const deniedNames = namesOf(chatD)
  await promptOf(chatD)
  const estateOn = sectionValue('project_estate')
  await say('off')
  await promptOf(chatD)
  const estateOff = sectionValue('project_estate')
  await say('on')
  await promptOf(chatD)
  const estateBack = sectionValue('project_estate')
  check('a chat started on with Retain denied by a rule reads the same estate text before the switch, after off and after on', !deniedNames.includes('Retain') && deniedNames.includes('Recall') && estateOn !== null && !estateOn.includes('(Retain with pin)') && estateOn === estateOff && estateOn === estateBack, j({ denied: !deniedNames.includes('Retain'), same: estateOn === estateOff && estateOn === estateBack }), FIX_PROMPT)
  const chatL = startChat()
  const localOn = await promptOf(chatL, LOCAL_MODEL)
  const localEstateOn = sectionValue('local_estate')
  check('the local prompt profile composes for the local model and carries the memory page, the pinned rule and the estate\'s Retain', localEstateOn !== null && carries(localOn).page && carries(localOn).rule && carries(localOn).pin, j([localEstateOn !== null, carries(localOn)]))
  await say('off')
  const localOff = await promptOf(chatL, LOCAL_MODEL)
  check('after off the local prompt carries no memory page, no pinned rule, no Memory at start, no entry page, and its estate reads without Retain', j(carries(localOff)) === j({ page: false, rule: false, atStart: false, entry: false, pin: false }), j(carries(localOff)), FIX_PROMPT)
  const localStartedOff = await promptOf(startChat(), LOCAL_MODEL)
  check('…and equals the local prompt of a chat started off', localOff === localStartedOff, `${localOff.length} vs ${localStartedOff.length}`, FIX_PROMPT)
  clearSystemPromptSections()
  await say('on')
  const chatL2 = startChat()
  const localOn2 = await promptOf(chatL2, LOCAL_MODEL)
  await say('off')
  await promptOf(chatL2, LOCAL_MODEL)
  await say('on')
  check('after on the local prompt is byte for byte the one before the switch', (await promptOf(chatL2, LOCAL_MODEL)) === localOn2 && carries(localOn2).page, '', FIX_PROMPT)

  section('row 1 · an overruling source is named and memory is left as it was · a failed write says the settings error')
  mkdirSync(join(PROJECT, '.mercury'), { recursive: true })
  writeFileSync(PROJECT_FILE, `${JSON.stringify({ memory: { enabled: true } })}\n`)
  resetSettingsCache()
  const ownSettings = readFileSync(USER_FILE, 'utf8')
  const ownUntouched = (): boolean => readFileSync(USER_FILE, 'utf8') === ownSettings
  const overruled = await say('off')
  console.log(shown(overruled.receipt))
  check('with the project\'s settings setting memory.enabled true, /memory off writes nothing: your settings file is byte for byte what it was, memory stays on, and the two-line receipt names the project\'s settings', ownUntouched() && isMnemeEnabled() && overruled.receipt === 'Memory stays on.\nThe project\'s settings (.mercury/settings.json) set memory.enabled to true, and they outrank yours.', `${j(rawUser().memory)} · ${String(overruled.receipt)}`, FIX_OUTRANKED)
  const undone = await say('on')
  check('…and /memory on after it says memory is already on, your settings file still byte for byte as before both', undone.receipt === 'Memory is already on.' && ownUntouched() && isMnemeEnabled(), `${j(rawUser().memory)} · ${String(undone.receipt)}`, FIX_OUTRANKED)
  rmSync(PROJECT_FILE)
  writeFileSync(LOCAL_FILE, `${JSON.stringify({ memory: { enabled: false } })}\n`)
  resetSettingsCache()
  const localOverruled = await say('on')
  console.log(shown(localOverruled.receipt))
  check('with the project\'s local settings setting it false, /memory on writes nothing, memory stays off, and the two-line receipt names them', ownUntouched() && !isMnemeEnabled() && localOverruled.receipt === 'Memory stays off.\nThe project\'s local settings (.mercury/settings.local.json) set memory.enabled to false, and they outrank yours.', `${j(rawUser().memory)} · ${String(localOverruled.receipt)}`, FIX_OUTRANKED)
  const localUndone = await say('off')
  check('…and /memory off after it says memory is already off, your settings file as before both', localUndone.receipt === 'Memory is already off.' && ownUntouched(), `${j(rawUser().memory)} · ${String(localUndone.receipt)}`, FIX_OUTRANKED)
  const overruledRetain = await retain('the kestrel box sits in rack two')
  check('a memory tool called while a project setting keeps memory off names what decides and offers no /memory on', typeof overruledRetain.refused === 'string' && /memory is off/i.test(overruledRetain.refused) && overruledRetain.refused.includes('the project\'s local settings') && !overruledRetain.refused.includes('/memory on'), j(overruledRetain), FIX_TOOLS)
  const centreOverruled = (await buildCentreRows('overview', ''))[0]?.overview
  check('the Memory Centre\'s off row then names what decides and offers no /memory on', centreOverruled?.detail === `the project's local settings decide · ${CENTRE_OFF_SENTENCE}`, j(centreOverruled), FIX_CENTRE)
  rmSync(LOCAL_FILE)
  resetSettingsCache()
  process.env.MERCURY_BARE = '1'
  const lean = await say('on')
  console.log(shown(lean.receipt))
  check('in a session started with --lean, /memory on writes nothing, says memory stays off and names --lean, never the environment variable', ownUntouched() && !isMnemeEnabled() && lean.receipt === 'Memory stays off.\nThis session was started with --lean, which runs without memory.', String(lean.receipt), FIX_OUTRANKED)
  const leanOff = await say('off')
  check('…and /memory off there says it is already off, your settings file as it was', leanOff.receipt === 'Memory is already off.' && ownUntouched(), String(leanOff.receipt), FIX_OUTRANKED)
  delete process.env.MERCURY_BARE
  resetSettingsCache()
  const kept = readFileSync(USER_FILE, 'utf8')
  writeFileSync(USER_FILE, '{ "memory": ')
  resetSettingsCache()
  const failed = await say('off')
  console.log(shown(failed.receipt))
  check('a settings file that cannot be written answers with the settings error\'s own words and claims nothing', typeof failed.receipt === 'string' && failed.receipt.includes(USER_FILE) && /refusing to overwrite/.test(failed.receipt) && !/^Memory is (on|off)\./.test(failed.receipt) && readFileSync(USER_FILE, 'utf8') === '{ "memory": ', String(failed.receipt), FIX_WORDS)
  writeFileSync(USER_FILE, kept)
  resetSettingsCache()

  section('row 6 · the runner seam: a turn started straight after the write runs with the switch applied (two processes, no watcher)')
  await say('on')
  check('this process, the runner of the chat, reads memory on', isMnemeEnabled())
  const STOP = new Error('the proof ends the turn once its tool list is assembled')
  const { planToolPayload, toolsOnTheWire } = await import('../../src/models/roads/toolEconomy.ts')
  const { processMainOwner, processOwnerForLane } = await import('../../src/engine/run-owner/resolveOwner.ts')
  const WIRE_MODELS = [MODEL, 'gpt-6-astra']
  type Wire = Record<string, string[]>
  const wireOf = async (owner: string, conversation: never, pool: unknown[]): Promise<Wire> => {
    const wire: Wire = {}
    for (const model of WIRE_MODELS) {
      const plan = await planToolPayload({ model, tools: pool as never, messages: conversation, getToolPermissionContext: async () => getEmptyToolPermissionContext(), agents: [], latchKey: owner })
      wire[model] = memoryToolsIn([...toolsOnTheWire(plan).map(tool => tool.name), ...plan.deferredNames])
    }
    return wire
  }
  const says = (wire: Wire, expected: readonly string[]): boolean => WIRE_MODELS.every(model => j(wire[model]) === j(expected))
  const runnerTurn = async (chat: Chat, conversation: never): Promise<{ names: string[]; wire: Wire }> => {
    const recorder = (): unknown => new Proxy(function () {}, { apply: () => undefined, get: (_target, key) => (typeof key === 'symbol' || key === 'then' ? undefined : recorder()) })
    const held: Record<string, unknown> = {
      live: createRunnerState(),
      messages: [],
      options: {},
      inputPrompt: '',
      maxTime: undefined,
      peer: null,
      getAppState: () => appStateOf(chat),
      serializeMcpChange: (operation: () => Promise<unknown>) => operation(),
      localCommandInput: () => false,
      takeModeNotice: () => null,
      answerSchemaOf: () => undefined,
      baseToolNames: chat.baseToolNames,
      sessionTools: chat.sessionTools,
      asks: { pendingControlRequestCount: () => 0, parkedAsks: () => [], denyPendingPermissionRequests: () => 0 },
    }
    const made = new Map<string, unknown>()
    const ports = new Proxy(held, {
      get: (target, key) => {
        if (typeof key !== 'string') return undefined
        if (key in target) return target[key]
        if (!made.has(key)) made.set(key, recorder())
        return made.get(key)
      },
    }) as never
    let pool: Array<{ name: string }> = []
    held.assembleTools = (appState: never, schema: never): never => {
      pool = turn.assembleTurnTools(appState, schema, ports)
      throw STOP
    }
    try {
      await turn.runTurn({ value: 'the next message', mode: 'prompt', uuid: `turn-${++n}` } as never, [], (() => undefined) as never, undefined, ports)
    } catch (error) {
      if (error !== STOP) throw error
    }
    return { names: pool.map(tool => tool.name), wire: await wireOf(String(processMainOwner()), conversation, pool) }
  }
  const screen = (word: string): string => {
    const ran = spawnSync(process.execPath, [SELF, AS_SCREEN, word], { cwd: PROJECT, env: process.env, encoding: 'utf8' })
    return `${ran.stdout}`.trim()
  }
  const chatR = startChat()
  const conversationR = [user('the first message of the chat')] as never
  const crewOwner = String(processOwnerForLane('a-crewmate-of-the-chat'))
  const first = await runnerTurn(chatR, conversationR)
  const crewBefore = await wireOf(crewOwner, conversationR, turnTools(chatR))
  check('a turn before the switch assembles the five memory tools, and the request planned from them offers the five, sent or deferred, on a Claude id and a GPT id', j(memoryToolsIn(first.names)) === j(MEMORY_TOOLS) && says(first.wire, MEMORY_TOOLS) && says(crewBefore, MEMORY_TOOLS), j([memoryToolsIn(first.names), first.wire]))
  const screenOff = screen('off')
  console.log(shown(screenOff))
  check('the screen, another process, answers /memory off with its receipt and the user settings read false', screenOff.startsWith('Memory is off.') && rawUser().memory?.enabled === false, screenOff, FIX_WORDS)
  check('no watcher runs here: the runner\'s own cached reading is still on', isMnemeEnabled())
  const next = await runnerTurn(chatR, conversationR)
  check('the very next turn assembles none of the five memory tools', memoryToolsIn(next.names).length === 0, j(memoryToolsIn(next.names)), FIX_SEAM)
  check('…because the turn\'s head read the settings again', !isMnemeEnabled(), '', FIX_SEAM)
  check('the request planned for that turn offers none of the five either, sent or deferred: the conversation\'s latched roster was released', says(next.wire, []), j(next.wire), FIX_ROSTER)
  const crewAfter = await wireOf(crewOwner, conversationR, turnTools(chatR))
  check('only the main owner\'s latch was released: a crewmate that was running keeps the roster its own owner latched', says(crewAfter, MEMORY_TOOLS), j(crewAfter), FIX_ROSTER)
  const screenOn = screen('on')
  const back = await runnerTurn(chatR, conversationR)
  check('/memory on from the screen: the very next turn assembles the five again', screenOn.startsWith('Memory is on.') && j(memoryToolsIn(back.names)) === j(MEMORY_TOOLS), `${screenOn} · ${j(memoryToolsIn(back.names))}`, FIX_SEAM)
  check('…and the request planned for it offers the five again on both ids', says(back.wire, MEMORY_TOOLS), j(back.wire), FIX_ROSTER)
  screen('off')
  const chatS = startChat()
  const conversationS = [user('the first message of a chat started with memory off')] as never
  const startedOff = await runnerTurn(chatS, conversationS)
  check('the mirror, a chat started with memory off: its first turn assembles and plans none of the five', memoryToolsIn(startedOff.names).length === 0 && says(startedOff.wire, []), j([memoryToolsIn(startedOff.names), startedOff.wire]))
  screen('on')
  const gained = await runnerTurn(chatS, conversationS)
  check('…/memory on from the screen: the very next turn assembles the five and its request offers all five on both ids', j(memoryToolsIn(gained.names)) === j(MEMORY_TOOLS) && says(gained.wire, MEMORY_TOOLS), j([memoryToolsIn(gained.names), gained.wire]), FIX_ROSTER)
  screen('off')
  const lost = await runnerTurn(chatS, conversationS)
  check('…and off again: none assembled, none on the wire', memoryToolsIn(lost.names).length === 0 && says(lost.wire, []), j([memoryToolsIn(lost.names), lost.wire]), FIX_ROSTER)
  screen('on')
  await runnerTurn(chatS, conversationS)

  section('row 7 · the /config row: it writes, it shows what is in force, escape undoes it')
  const React = await import('react')
  const { Box } = await import('../../src/screen/themedRenderer.ts')
  const { AppStateProvider, useAppStateStore } = await import('../../src/screen/app-state/AppState.tsx')
  const { ThemeProvider } = await import('../../src/screen/theme/ThemeProvider.tsx')
  const { SettingsPopupSlot } = await import('../../src/screen/overlays/SettingsPopupSlot.tsx')
  const { configPopupRequest } = await import('../../src/commands/config/config.tsx')
  const { CONFIG_POPUP_HINT, CONFIG_ROW_MARK } = await import('../../src/screen/settings/Config.tsx')
  const COLS = 178
  const ROWS = 51
  let notices: string[] = []
  function NoticeTap(): null {
    const appState = useAppStateStore()
    React.useLayoutEffect(() => {
      const read = (): void => {
        const held = appState.getState().notifications as { current?: { text: string } | null; queue?: Array<{ text: string }> } | undefined
        for (const notice of [...(held?.current ? [held.current] : []), ...(held?.queue ?? [])]) if (!notices.includes(notice.text)) notices.push(notice.text)
      }
      read()
      return appState.subscribe(read)
    }, [appState])
    return null
  }
  const openConfig = async (): Promise<Mounted> => {
    notices = []
    const element = React.createElement(AppStateProvider as never, {}, React.createElement(NoticeTap), React.createElement(ThemeProvider as never, {}, React.createElement(Box, { flexDirection: 'column', width: COLS, height: ROWS }, React.createElement(SettingsPopupSlot, { overlay: true }))))
    const mounted = await mountOffscreen(element, COLS, ROWS)
    popupStore.openSettingsPopup(configPopupRequest({ messages: [], options: {} } as never))
    await waitFor(() => mounted.screen().includes(CONFIG_POPUP_HINT), 4000)
    await settle(120)
    mounted.push('memory.enabled')
    await settle(160)
    mounted.push(KEY.down)
    await settle(120)
    return mounted
  }
  const rowOf = (mounted: Mounted): string => (mounted.lines().find(line => line.includes(`${CONFIG_ROW_MARK} Memory`)) ?? '').replace(/[│┃|]/g, ' ').trim()
  const closeConfig = async (mounted: Mounted): Promise<void> => {
    for (let i = 0; i < 3 && popupStore.isSettingsPopupOpen(); i++) {
      mounted.push(KEY.esc)
      await settle(160)
    }
    popupStore.closeSettingsPopup()
    mounted.unmount()
    await settle(40)
  }
  {
    const mounted = await openConfig()
    const start = rawUser().memory?.enabled
    check('searching memory.enabled selects one row labelled Memory that reads on', rowOf(mounted).startsWith(`${CONFIG_ROW_MARK} Memory  `) && rowOf(mounted).endsWith(' on'), rowOf(mounted), FIX_ROW)
    check('its line says in plain words what off does and that the library on disk is kept', /nothing is recalled or saved/.test(mounted.screen().replace(/\s+/g, ' ')) && /on disk is kept/.test(mounted.screen().replace(/\s+/g, ' ')), '', FIX_ROW)
    mounted.push(KEY.right)
    await settle(200)
    check('→ writes memory.enabled false to the user settings at once, memory is off, and the row reads off', rawUser().memory?.enabled === false && !isMnemeEnabled() && rowOf(mounted).endsWith(' off'), `${j(rawUser().memory)} · ${rowOf(mounted)}`, FIX_ROW)
    mounted.push(KEY.esc)
    await settle(200)
    check('escape undoes it: the user settings are back to what they were, memory is on, the row reads on and the popup stays', rawUser().memory?.enabled === start && isMnemeEnabled() && rowOf(mounted).endsWith(' on') && popupStore.isSettingsPopupOpen(), `${j(rawUser().memory)} · ${rowOf(mounted)}`, FIX_ROW)
    await closeConfig(mounted)
  }
  {
    writeFileSync(PROJECT_FILE, `${JSON.stringify({ memory: { enabled: true } })}\n`)
    resetSettingsCache()
    const own = readFileSync(USER_FILE, 'utf8')
    const untouched = (): boolean => readFileSync(USER_FILE, 'utf8') === own
    const mounted = await openConfig()
    mounted.push(KEY.right)
    await settle(200)
    check('with the project\'s settings setting it true, → writes nothing: your settings file is byte for byte what it was, the row still reads on and names what decides', untouched() && isMnemeEnabled() && rowOf(mounted).endsWith(' on') && /the project's settings/.test(mounted.screen().replace(/\s+/g, ' ')), `${j(rawUser().memory)} · ${rowOf(mounted)}`, FIX_OUTRANKED)
    mounted.push(KEY.esc)
    await settle(200)
    check('escape then has nothing to undo: your settings file is as it was', untouched(), j(rawUser().memory), FIX_OUTRANKED)
    await closeConfig(mounted)
    const saved = await openConfig()
    saved.push(KEY.right)
    await settle(200)
    saved.push(KEY.enter)
    await waitFor(() => !popupStore.isSettingsPopupOpen(), 4000)
    await settle(200)
    check('saving closes on the overruled receipt, its two lines, with your settings file still as it was', notices.includes('Memory stays on.\nThe project\'s settings (.mercury/settings.json) set memory.enabled to true, and they outrank yours.') && untouched(), j(notices), FIX_OUTRANKED)
    await closeConfig(saved)

    const { InstructionFileSelector } = await import('../../src/screen/memory/InstructionFileSelector.tsx')
    const { KeybindingSetup } = await import('../../src/screen/keys/KeybindingProviderSetup.tsx')
    const { Text } = await import('../../src/screen/themedRenderer.ts')
    const picker = await mountOffscreen(
      React.createElement(AppStateProvider as never, {}, React.createElement(ThemeProvider as never, {}, React.createElement(KeybindingSetup as never, {}, React.createElement(Box, { flexDirection: 'column', width: 100, height: 32 }, React.createElement(React.Suspense, { fallback: React.createElement(Text, {}, 'loading') }, React.createElement(InstructionFileSelector, { onSelect: () => {}, onCancel: () => {} })))))),
      100,
      32,
    )
    const painted = await waitFor(() => picker.screen().includes('Memory: on'), 4000)
    await settle(200)
    picker.push(KEY.up)
    const focused = await waitFor(() => {
      const y = picker.lines().findIndex(line => line.includes('Memory: '))
      const x = y < 0 ? -1 : picker.lines()[y]!.indexOf('Memory: ')
      return x >= 0 && picker.styleAt(x, y)?.inverse === true
    }, 3000)
    picker.push(KEY.enter)
    await settle(400)
    check('the /memory files row under the same project setting: it paints on, takes focus, and Enter writes nothing; your settings file is as it was and the row keeps what is in force', painted && focused && untouched() && isMnemeEnabled() && picker.screen().includes('Memory: on'), `${j({ painted, focused })} · ${j(rawUser().memory)}`, FIX_OUTRANKED)
    picker.unmount()
    await settle(40)
    rmSync(PROJECT_FILE)
    resetSettingsCache()
  }

  section('the home folder · started where the config home lives, your settings file is also that folder\'s project file')
  const homeFolder = join(HOME, 'home-folder')
  const homeConfig = join(homeFolder, '.mercury')
  mkdirSync(homeConfig, { recursive: true })
  const startedIn = (folder: string, config: string) => (word: string): string => `${spawnSync(process.execPath, [SELF, AS_SCREEN, word, AT_HOME], { cwd: folder, env: { ...process.env, MERCURY_CONFIG_DIR: config }, encoding: 'utf8' }).stdout}`.trim()
  const atHome = startedIn(homeFolder, homeConfig)
  const homeOff = atHome('off')
  const homeOn = atHome('on')
  const homeFile = JSON.parse(readFileSync(join(homeConfig, 'settings.json'), 'utf8')) as { memory?: { enabled?: boolean } }
  check('/memory off and then /memory on both switch there: the file is yours, and no receipt calls it the project\'s', homeOff.startsWith('Memory is off.') && homeOn.startsWith('Memory is on.') && homeFile.memory?.enabled === true, `${homeOff} · ${homeOn} · ${j(homeFile.memory)}`, 'memoryInForce in src/sessions/mneme/memorySwitch.ts takes a source whose settings file is your own settings file as yours')
  const linkedFolder = join(HOME, 'home-folder-linked')
  const linkedSpelling = join(HOME, 'home-link')
  mkdirSync(join(linkedFolder, '.mercury'), { recursive: true })
  symlinkSync(linkedFolder, linkedSpelling, process.platform === 'win32' ? 'junction' : 'dir')
  const throughLink = startedIn(linkedFolder, join(linkedSpelling, '.mercury'))
  const linkOff = throughLink('off')
  const linkOn = throughLink('on')
  const linkFile = JSON.parse(readFileSync(join(linkedFolder, '.mercury', 'settings.json'), 'utf8')) as { memory?: { enabled?: boolean } }
  check('…and the same where the config home is spelled through a link to that folder: the two paths differ, the file is one', linkOff.startsWith('Memory is off.') && linkOn.startsWith('Memory is on.') && linkFile.memory?.enabled === true, `${linkOff} · ${linkOn} · ${j(linkFile.memory)}`, 'memoryInForce in src/sessions/mneme/memorySwitch.ts compares the two settings files by what they are on disk, not by how their paths are spelled')

  section('step 8 · the close of a chat that was switched off')
  await say('on')
  clearSystemPromptSections()
  await promptOf(startChat())
  const opened = ledger.readLedger(PK).find(entry => entry.sessionId === String(state.getSessionId()))
  await say('off')
  const beforeClose = await libraryAtRest()
  const closed = await closeLineageSession('quit')
  const after = ledger.readLedger(PK).find(entry => entry.sessionId === String(state.getSessionId()))
  check('the chat opened its lineage entry while memory was on', opened !== undefined && opened.endedAt === null, j(opened))
  check('closed while off, it writes nothing: the entry it opened stays open and no byte under the project\'s records moves', closed !== null && movedSince(beforeClose).length === 0 && j(after) === j(opened), `moved: ${movedSince(beforeClose).join(', ')} · ${j(after)}`)
} finally {
  await releaseScratchHome(pinned)
}

console.log(`\n${failures === 0 ? '✅' : '❌'} memory switch: ${checks - failures}/${checks} checks pass`)
process.exit(failures === 0 ? 0 : 1)
