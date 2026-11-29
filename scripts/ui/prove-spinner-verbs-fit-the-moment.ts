#!/usr/bin/env bun
import { createHash } from 'node:crypto'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import * as React from 'react'
import { mountOffscreen, pause, pinScratchHome, releaseScratchHome, waitFor, type Mounted } from '../lib/settingsPopupHarness.ts'

const USER_VERB = 'Zzyzx-surveying'
const home = pinScratchHome('spinner-verbs-fit-the-moment')
process.env.MERCURY_LOCAL_PROBE_TARGETS = 'none'
process.env.MERCURY_DISABLE_NONESSENTIAL_TRAFFIC = '1'
process.env.MERCURY_REDUCED_MOTION = '1'
delete process.env.MERCURY_HOME
delete process.env.MERCURY_HIP
delete process.env.MERCURY_DESERT_VERBS
const SETTINGS_FILE = join(home, 'settings.json')
const APPENDED = { activity: { verbs: { mode: 'append', verbs: [USER_VERB] } } }
writeFileSync(SETTINGS_FILE, JSON.stringify(APPENDED))

type Verbs = typeof import('../../src/screen/spinner/spinnerVerbs.ts')
type Tag = import('../../src/screen/spinner/spinnerVerbs.ts').SpinnerVerbTag
type SpinnerProps = import('../../src/screen/spinner/Spinner.tsx').SpinnerWithVerbProps
const { App } = await import('../../src/boot/App.tsx')
const { getDefaultAppState } = await import('../../src/screen/app-state/AppStateStore.ts')
const { SpinnerWithVerb } = await import('../../src/screen/spinner/Spinner.tsx')
const { SpinnerAnimationRow } = await import('../../src/screen/spinner/SpinnerAnimationRow.tsx')
const { enableConfigs } = await import('../../src/platform/settings/config.ts')
const { setFocusedSessionConnector } = await import('../../src/engine/connector/focusedConnector.ts')
const { noSessionConnector } = await import('../../src/engine/connector/noSessionConnector.ts')
const { stringWidth } = await import('../../src/screen/renderer/stringWidth.ts')
const { resetSettingsCache } = await import('../../src/platform/settings/settingsCache.ts')
const { getAllBaseTools } = await import('../../src/tools/kit/toolList.ts')
const { FOLD_ROW_HEAD } = await import('../../src/engine/compaction/foldStatus.ts')
const verbs: Pick<Verbs, 'getSpinnerVerbs' | 'sampleSpinnerVerb'> & Partial<Verbs> = await import('../../src/screen/spinner/spinnerVerbs.ts')
const toolVerb: Partial<typeof import('../../src/screen/cockpit/toolVerb.ts')> = await import('../../src/screen/cockpit/toolVerb.ts')

enableConfigs()
setFocusedSessionConnector(noSessionConnector())
const h = React.createElement
const DATA = 'src/screen/spinner/spinnerVerbs.txt'
const PICK = 'sampleSpinnerVerb and spinnerVerbTags in src/screen/spinner/spinnerVerbs.ts'
const ROW = 'SpinnerWithVerb in src/screen/spinner/Spinner.tsx'
let failures = 0
let checks = 0
function check(label: string, good: boolean, detail = ''): void {
  checks++
  if (!good) failures++
  console.log(`  [${good ? 'PASS' : 'FAIL'}] ${label}${!good && detail ? ` — ${detail}` : ''}`)
}

const GENERAL = ['desert', 'desert-phrases', 'stock', 'quicksilver', 'quicksilver-code', 'quicksilver-flow'] as const
const TAGS = ['any', 'thinking', 'responding', 'preparing', 'after-reading', 'after-editing', 'after-shell', 'after-web', 'crew', 'long'] as const
const lists: ReadonlyMap<string, readonly string[]> = verbs.spinnerVerbLists?.() ?? new Map()
const listOf = (name: string): readonly string[] => lists.get(name) ?? []
const setOf = (...names: string[]): Set<string> => new Set(names.flatMap(name => listOf(name)))
const some = (items: readonly string[], most = 6): string => `${items.slice(0, most).join(' | ')}${items.length > most ? ` | and ${items.length - most} more` : ''}`

function poolFor(hip: string | undefined, desertOn: string | undefined): string[] {
  if (hip === undefined) delete process.env.MERCURY_HIP
  else process.env.MERCURY_HIP = hip
  if (desertOn === undefined) delete process.env.MERCURY_DESERT_VERBS
  else process.env.MERCURY_DESERT_VERBS = desertOn
  const pool = verbs.getSpinnerVerbs({ tensorfold: false }).filter(verb => verb !== USER_VERB)
  delete process.env.MERCURY_HIP
  delete process.env.MERCURY_DESERT_VERBS
  return pool
}
const desertPool = poolFor('0', undefined)
const stockPool = poolFor('0', '0')
const quicksilverPool = poolFor('1', undefined)
const generalSet = new Set([...desertPool, ...quicksilverPool])
const anySet = setOf('any')

console.log('§1 the words — one data file, read through the product: the 699 of 1.1.1 and ten tagged lists')
{
  const names = [...lists.keys()]
  check(`the file holds the six general lists and the ten tags, in that order, and no other section (${names.length} sections)`, names.join(',') === [...GENERAL, ...TAGS].join(','), `it holds: ${names.join(', ') || 'nothing (the product exports no spinnerVerbLists)'} — a section is a line [name] in ${DATA}`)
  const thin = TAGS.filter(tag => listOf(tag).length < 200)
  check(`every tag holds 200 lines or more (${TAGS.map(tag => `${tag} ${listOf(tag).length}`).join(' · ')})`, thin.length === 0, `under 200: ${thin.join(', ')} — add lines under [${thin[0] ?? ''}] in ${DATA}`)
  const all = [...lists.values()].flat()
  const seen = new Set<string>()
  const twice = [...new Set(all.filter(line => (seen.has(line) ? true : (seen.add(line), false))))]
  check(`no line stands twice in the file (${all.length} lines)`, all.length > 699 && twice.length === 0, `standing twice: ${some(twice)} — keep one of each in ${DATA}`)
  const misfit = all.filter(line => stringWidth(line) < 4 || stringWidth(line) > 30 || /[.…]$/.test(line) || line !== line.trim())
  check('every line is 4 to 30 columns wide and ends in no full stop or ellipsis (the row adds its own)', all.length > 699 && misfit.length === 0, `not so: ${some(misfit)} — mend or strike each in ${DATA}`)
  const firstWord = (text: string): string => (text.split(' ')[0] ?? '').toLowerCase()
  const toolLabels = getAllBaseTools().flatMap(tool => {
    const label = toolVerb.toolVerbFor?.(tool.name, undefined)
    return label === undefined ? [] : [label]
  })
  const stateWords = new Set([...toolLabels, toolVerb.WAITING_VERB ?? '', FOLD_ROW_HEAD, verbs.sampleSpinnerVerb([])].map(firstWord).filter(word => word !== ''))
  const plainForms = (word: string): string[] => {
    if (!word.endsWith('ing') || word.length < 5) return [word]
    const stem = word.slice(0, -3)
    const doubled = stem.length > 2 && stem.at(-1) === stem.at(-2) && !'aeiou'.includes(stem.at(-1) ?? '')
    return [word, stem, `${stem}e`, ...(doubled ? [stem.slice(0, -1)] : [])]
  }
  const stateForms = new Set([...stateWords].flatMap(plainForms))
  const stateLike = TAGS.flatMap(tag => listOf(tag).filter(line => stateForms.has(firstWord(line))).map(line => `[${tag}] ${line}`))
  check(`no line of a tagged list begins with a word the row uses for a state, in any plain form (the product's own: ${[...stateWords].sort().join(', ')}; each also without -ing, with a dropped e restored, with a doubled consonant undone)`, stateWords.size >= 8 && lists.size > 0 && stateLike.length === 0, `${stateLike.length} lines: ${some(stateLike)} — strike each in ${DATA}; the words are the first words of the labels toolVerbFor gives the product's tools (src/screen/cockpit/toolVerb.ts), of WAITING_VERB, of FOLD_ROW_HEAD (src/engine/compaction/foldStatus.ts) and of the pick's fallback verb, matched whole against a line's first word`)
  const stood: ReadonlyArray<readonly [what: string, pool: readonly string[], count: number, digest: string]> = [
    ['the desert verbs and their phrases', desertPool, 458, 'b187b32f0dc07af0ccbaba223ea821095c3baad9360eb6ff49a76417ce70048f'],
    ['the stock verbs', stockPool, 90, '637ff78c5e95ff2b40e91e0c4fdfe89dd452ca5c7b8324d86f9b0e1142fcd09a'],
    ['the quicksilver lines', quicksilverPool, 151, '0ef2a78bcff191c1e123f3a69d1ece5e90c07c56adffb11b75679eeefa01ae07'],
  ]
  for (const [what, pool, count, digest] of stood) {
    const same = pool.length === count && createHash('sha256').update(pool.join('\n')).digest('hex') === digest
    check(`${what} are 1.1.1's ${count}, each one, in their order`, same, `${pool.length} lines now${pool.length === count ? ', the same count with other words or another order' : ''} — a line of the 699 left, changed or moved; git diff ${DATA} shows it, put it back`)
  }
}

console.log('\n§2 the pick — two draws in three from the lists of the moment, the third from the general pool with the any list in it; no verb again within 48 draws')
const DRAWS = 3000
const draw = (count: number, tags: readonly Tag[]): string[] => Array.from({ length: count }, () => verbs.sampleSpinnerVerb(undefined, { tensorfold: false }, tags))
const repeatsWithin = (drawn: readonly string[], window: number): number => drawn.filter((verb, at) => drawn.slice(Math.max(0, at - window), at).includes(verb)).length
{
  const plain = draw(DRAWS, [])
  const tagged = setOf(...TAGS.filter(tag => tag !== 'any'))
  const strays = [...new Set(plain.filter(verb => !generalSet.has(verb) && !anySet.has(verb) && verb !== USER_VERB))]
  check('with no moment known a draw is one of the 699, an any line or the user\'s own verb; the any lines are drawn and no tagged line is', plain.some(verb => anySet.has(verb)) && strays.length === 0 && !plain.some(verb => tagged.has(verb)), `any lines drawn ${plain.filter(verb => anySet.has(verb)).length} of ${DRAWS}; outside: ${some(strays) || 'none'} — ${PICK}`)
  const moments: ReadonlyArray<readonly Tag[]> = [['thinking'], ['responding', 'preparing'], ['thinking', 'after-reading'], ['thinking', 'crew'], ['long', 'thinking', 'after-shell'], ['long']]
  for (const tags of moments) {
    const own = setOf(...tags)
    const drawn = draw(DRAWS, tags)
    const share = drawn.filter(verb => own.has(verb)).length / DRAWS
    const outside = [...new Set(drawn.filter(verb => !own.has(verb) && !generalSet.has(verb) && !anySet.has(verb) && verb !== USER_VERB))]
    check(`the moment [${tags.join(', ')}]: ${(share * 100).toFixed(1)}% of ${DRAWS} draws are its own lines (two in three: 60% to 73%), the rest general, any or the user's`, share >= 0.6 && share <= 0.73 && outside.length === 0, `outside every allowed list: ${some(outside) || 'none'} — ${PICK}`)
    check(`the moment [${tags.join(', ')}]: no verb comes again within 48 draws`, repeatsWithin(drawn, 48) === 0, `${repeatsWithin(drawn, 48)} draws repeat one of the 48 before them — RECENT_WINDOW in src/screen/spinner/spinnerVerbs.ts`)
  }
  const pinned: ReadonlyArray<readonly [what: string, hip: string | undefined, desertOn: string | undefined, allowed: readonly string[]]> = [
    ['quicksilver only (MERCURY_HIP=1)', '1', undefined, quicksilverPool],
    ['quicksilver off (MERCURY_HIP=0)', '0', undefined, desertPool],
    ['desert verbs off (MERCURY_DESERT_VERBS=0)', undefined, '0', [...stockPool, ...quicksilverPool]],
  ]
  for (const [what, hip, desertOn, allowed] of pinned) {
    if (hip !== undefined) process.env.MERCURY_HIP = hip
    if (desertOn !== undefined) process.env.MERCURY_DESERT_VERBS = desertOn
    const drawn = draw(600, ['thinking', 'after-reading'])
    delete process.env.MERCURY_HIP
    delete process.env.MERCURY_DESERT_VERBS
    const outside = [...new Set(drawn.filter(verb => !allowed.includes(verb) && verb !== USER_VERB))]
    check(`${what}: a moment adds nothing, every draw is 1.1.1's for that pin`, outside.length === 0, `${some(outside)} — the tagged lists and the any list join only the default vocabulary: vocabulary in src/screen/spinner/spinnerVerbs.ts`)
  }
  const often = draw(60_000, ['thinking']).filter(verb => verb === USER_VERB).length
  check(`a verb the user added in settings is drawn about as often as on 1.1.1 (${often} of 60,000 draws; 1.1.1 draws it about 98 times, a pick that kept it out of the moment's draws about 20)`, often >= 60, `${often} — the user's verbs stand in both pools: vocabulary in src/screen/spinner/spinnerVerbs.ts`)
}

type Scene = Pick<SpinnerProps, 'mode'> & { elapsedMs?: number; lastTool?: string; hasActiveTools?: boolean; activeToolLabel?: string; waitingOnCrewmates?: boolean; overrideMessage?: string; compact?: boolean }
const ref = <V,>(current: V): { current: V } => ({ current })
const turn = (toolName: string | undefined): unknown[] => [
  { type: 'user', message: { role: 'user', content: 'an earlier prompt' } },
  { type: 'assistant', message: { role: 'assistant', content: [{ type: 'tool_use', id: 'before', name: 'Bash', input: { command: 'ls' } }] } },
  { type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'before', content: 'ok' }] } },
  { type: 'user', message: { role: 'user', content: 'the prompt of this turn' } },
  ...(toolName === undefined ? [] : [
    { type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: 'on it' }, { type: 'tool_use', id: 'now', name: toolName, input: {} }] } },
    { type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'now', content: 'ok' }] } },
    { type: 'assistant', message: { role: 'assistant', content: [{ type: 'thinking', thinking: 'reading that' }] } },
  ]),
]
const kindOf = (toolName: string | undefined): string | undefined => toolVerb.lastToolKind?.(turn(toolName))
const spinner = (scene: Scene, startedRef: { current: number }, key = 0): React.ReactNode =>
  h(App, {
    initialState: getDefaultAppState(),
    getFpsMetrics: () => undefined,
    children: h(SpinnerWithVerb, {
      key, compact: scene.compact === true, mode: scene.mode, loadingStartTimeRef: startedRef, totalPausedMsRef: ref(0), pauseStartTimeRef: ref<number | null>(null),
      responseLengthRef: ref(0), overrideMessage: scene.overrideMessage ?? null, verbose: false,
      hasActiveTools: scene.hasActiveTools === true, activeToolCount: scene.hasActiveTools === true ? 1 : 0, activeToolLabel: scene.activeToolLabel ?? null,
      waitingOnCrewmates: scene.waitingOnCrewmates === true, lastToolKind: toolVerb.lastToolKind?.(turn(scene.lastTool)),
    }),
  })
const started = (scene: Scene): { current: number } => ref(Date.now() - (scene.elapsedMs ?? 2_000))
const rowOf = (screen: Mounted): string => screen.lines().find(line => line.includes('…')) ?? ''
const verbOf = (screen: Mounted): string | null => /^\S+\s+(.+?)…/.exec(rowOf(screen))?.[1] ?? null

console.log('\n§3 the mounted spinner — one verb a quarter minute of the turn, drawn to fit the moment at the draw: its mode, the row\'s own clock, and the kind of the last tool this turn used')
{
  const table: ReadonlyArray<readonly [toolName: string, kind: string | undefined]> = [
    ['Read', 'reading'], ['Grep', 'reading'], ['Glob', 'reading'], ['AstSearch', 'reading'], ['LspRead', 'reading'],
    ['Edit', 'editing'], ['Write', 'editing'], ['ChangeSet', 'editing'], ['AstEdit', 'editing'], ['NotebookEdit', 'editing'], ['LspRename', 'editing'],
    ['Bash', 'shell'], ['PowerShell', 'shell'], ['Test', 'shell'],
    ['WebFetch', 'web'], ['WebSearch', 'web'], ['ProviderSearch', 'web'], ['Browser', 'web'],
    ['Crewmate', 'crew'], ['ResumeCrewmate', 'crew'], ['SendMessage', 'crew'], ['CrewBoard', 'crew'],
    ['Sleep', undefined],
  ]
  const wrong = table.filter(([toolName, kind]) => kindOf(toolName) !== kind).map(([toolName, kind]) => `${toolName} reads ${String(kindOf(toolName))}, wanted ${String(kind)}`)
  check('the last tool this turn used is read off the conversation by its kind (reading, editing, shell, web, crew; none for a tool of no kind), and a turn that has used no tool has none, whatever the turn before it used', toolVerb.lastToolKind !== undefined && wrong.length === 0 && kindOf(undefined) === undefined, `${toolVerb.lastToolKind === undefined ? 'the product exports no lastToolKind' : some(wrong.length > 0 ? wrong : [`a turn with no tool reads ${String(kindOf(undefined))}`])} — lastToolKind and toolKindOf in src/screen/cockpit/toolVerb.ts`)

  const scenes: ReadonlyArray<readonly [target: string, what: string, scene: Scene, shares: readonly string[]]> = [
    ['any', 'a tool that has no label is running', { mode: 'tool-use', hasActiveTools: true }, []],
    ['thinking', 'the model is thinking and has used no tool yet', { mode: 'thinking' }, []],
    ['responding', 'the model is writing', { mode: 'responding' }, ['preparing']],
    ['preparing', 'the model is writing (the row is not told an answer from a tool call, so the two lists share the moment)', { mode: 'responding' }, ['responding']],
    ['after-reading', 'thinking after a Read', { mode: 'thinking', lastTool: 'Read' }, ['thinking']],
    ['after-editing', 'thinking after an Edit', { mode: 'thinking', lastTool: 'Edit' }, ['thinking']],
    ['after-shell', 'thinking after a Bash command', { mode: 'thinking', lastTool: 'Bash' }, ['thinking']],
    ['after-web', 'thinking after a WebFetch', { mode: 'thinking', lastTool: 'WebFetch' }, ['thinking']],
    ['crew', 'thinking after a Crewmate was launched', { mode: 'thinking', lastTool: 'Crewmate' }, ['thinking']],
    ['long', 'thinking six minutes into the turn', { mode: 'thinking', elapsedMs: 6 * 60_000 }, ['thinking']],
  ]
  const CAP = 120
  for (const [target, what, scene, shares] of scenes) {
    const own = setOf(target)
    const allowed = new Set([...generalSet, ...anySet, ...setOf(target, ...shares), USER_VERB])
    const screen = await mountOffscreen(spinner(scene, started(scene)), 120, 8)
    const drawn: string[] = []
    for (let key = 1; key <= CAP && !drawn.some(verb => own.has(verb)); key++) {
      const last = drawn.at(-1) ?? null
      if (!(await waitFor(() => verbOf(screen) !== null && verbOf(screen) !== last, 3000))) break
      drawn.push(verbOf(screen) ?? '')
      screen.resize(spinner(scene, started(scene), key), 120, 8)
    }
    screen.unmount()
    const hit = drawn.find(verb => own.has(verb))
    const outside = [...new Set(drawn.filter(verb => !allowed.has(verb)))]
    check(`${what}: the row draws from [${target}]${hit === undefined ? '' : ` (${hit}…, draw ${drawn.length} of at most ${CAP})`} and from nothing but that moment's lists, any and the 699`, hit !== undefined && outside.length === 0, `${hit === undefined ? `${drawn.length} draws and none from [${target}]: ${some(drawn)}` : `outside: ${some(outside)}`} — the tags ${ROW} hands the pick, and ${PICK}`)
  }

  const unchanged: ReadonlyArray<readonly [what: string, scene: Scene, row: string]> = [
    ['a running tool that has a label', { mode: 'tool-use', hasActiveTools: true, activeToolLabel: 'Reading notes.md', lastTool: 'Read' }, 'Reading notes.md…'],
    ['waiting on crewmates', { mode: 'requesting', waitingOnCrewmates: true, lastTool: 'Crewmate' }, 'Waiting…'],
    ['a message the chat puts in the verb\'s place', { mode: 'thinking', overrideMessage: 'Folding the conversation', lastTool: 'Read' }, 'Folding the conversation…'],
  ]
  for (const [what, scene, row] of unchanged) {
    const screen = await mountOffscreen(spinner(scene, started(scene)), 120, 8)
    const painted = await waitFor(() => rowOf(screen).includes(row), 3000)
    check(`${what} still reads ${row} and no verb`, painted && verbOf(screen) === row.slice(0, -1), `the row: ${rowOf(screen)} — only the verb changes; the label, the waiting word and a message in its place stand as on 1.1.1 in ${ROW}`)
    screen.unmount()
  }

  const clock = started({ mode: 'thinking' })
  const afterRead: Scene = { mode: 'thinking', lastTool: 'Read' }
  const screen = await mountOffscreen(spinner(afterRead, clock), 120, 8)
  await waitFor(() => verbOf(screen) !== null, 3000)
  const first = verbOf(screen)
  await pause(1_200)
  screen.resize(spinner(afterRead, clock), 120, 8)
  await pause(80)
  const held = verbOf(screen)
  clock.current -= 15_000
  screen.resize(spinner(afterRead, clock), 120, 8)
  const turned = await waitFor(() => verbOf(screen) !== null && verbOf(screen) !== first, 3000)
  const next = verbOf(screen)
  check(`the row keeps its verb while fewer than fifteen seconds of its clock have passed since the draw (${String(first)}… then ${String(held)}…)`, first !== null && held === first, `${ROW} keeps one verb a quarter minute from its draw`)
  check(`fifteen seconds of the row's own clock after the draw it draws anew (${String(next)}…)`, turned, `still ${String(next)} — ${ROW} counts the quarter minute from the draw`)

  const late = ref(Date.now() - 14_800)
  const lateScene: Scene = { mode: 'thinking' }
  const lateRow = await mountOffscreen(spinner(lateScene, late), 120, 8)
  await waitFor(() => verbOf(lateRow) !== null, 3000)
  const lateFirst = verbOf(lateRow)
  await pause(900)
  lateRow.resize(spinner(lateScene, late), 120, 8)
  await pause(80)
  const pastTheMark = verbOf(lateRow)
  late.current -= 11_000
  lateRow.resize(spinner(lateScene, late), 120, 8)
  await pause(80)
  const twelveOn = verbOf(lateRow)
  late.current -= 4_000
  lateRow.resize(spinner(lateScene, late), 120, 8)
  const lateTurned = await waitFor(() => verbOf(lateRow) !== null && verbOf(lateRow) !== lateFirst, 3000)
  lateRow.unmount()
  check(`a row mounted 14.8 s into a turn keeps its first verb a quarter minute: it stands past the turn's own 15 s mark and twelve seconds after its draw, and gives way after fifteen (${String(lateFirst)}…)`, lateFirst !== null && pastTheMark === lateFirst && twelveOn === lateFirst && lateTurned, `drawn ${String(lateFirst)}; a second on ${String(pastTheMark)}; twelve seconds on ${String(twelveOn)}; changed after fifteen: ${String(lateTurned)} — ${ROW} counts the quarter minute from the draw, as 1.1.1 does from the row's mount, not from the turn's clock`)

  const TICKS = 240
  const ownOfMoment = setOf('thinking', 'after-reading')
  const ticked: string[] = []
  for (let tick = 0; tick < TICKS; tick++) {
    const last = verbOf(screen)
    clock.current = Date.now() - (tick % 2 === 0 ? 2_000 : 17_000)
    screen.resize(spinner(afterRead, clock), 120, 8)
    if (!(await waitFor(() => verbOf(screen) !== null && verbOf(screen) !== last, 3000))) break
    ticked.push(verbOf(screen) ?? '')
  }
  screen.unmount()
  const share = ticked.filter(verb => ownOfMoment.has(verb)).length / Math.max(1, ticked.length)
  check(`across ${TICKS} quarter-minute ticks of a turn that thinks after a Read, ${(share * 100).toFixed(1)}% of the new verbs come from that moment's lists (two in three: 54% to 79%)`, ticked.length === TICKS && share >= 0.54 && share <= 0.79, `${ticked.length} ticks drew a new verb — at a tick ${ROW} draws with the tags of the moment, and ${PICK}`)

  const rounds: ReadonlyArray<readonly [tool: string, label: string]> = [['Read', 'Reading notes.md'], ['Grep', 'Searching TODO'], ['Bash', 'Running bun test'], ['Edit', 'Editing notes.md'], ['WebFetch', 'Fetching example.com']]
  const labels = new Set(rounds.map(([, label]) => label))
  const turnOfFiveRounds = async (): Promise<string[]> => {
    const at = ref(Date.now() - 2_000)
    const row = await mountOffscreen(spinner({ mode: 'thinking' }, at), 120, 8)
    const seen: string[] = []
    const read = async (scene: Scene): Promise<void> => {
      row.resize(spinner(scene, at), 120, 8)
      await waitFor(() => verbOf(row) !== null && !labels.has(verbOf(row) ?? ''), 3000)
      await pause(100)
      seen.push(verbOf(row) ?? '')
    }
    let before: string | undefined
    for (const [tool, label] of rounds) {
      const after = before === undefined ? {} : { lastTool: before }
      await read({ mode: 'thinking', ...after })
      await read({ mode: 'responding', ...after })
      row.resize(spinner({ mode: 'tool-use', hasActiveTools: true, activeToolLabel: label, lastTool: tool }, at), 120, 8)
      await waitFor(() => rowOf(row).includes(label), 3000)
      before = tool
    }
    await read({ mode: 'thinking', ...(before === undefined ? {} : { lastTool: before }) })
    row.unmount()
    return seen
  }
  const changesIn = (seen: readonly string[]): number => seen.filter((verb, at) => at > 0 && verb !== seen[at - 1]).length
  const vocabularies: ReadonlyArray<readonly [what: string, env: Readonly<Record<string, string>>, settings?: object]> = [
    ['the default vocabulary', {}],
    ['MERCURY_HIP=0', { MERCURY_HIP: '0' }],
    ['MERCURY_HIP=1', { MERCURY_HIP: '1' }],
    ['MERCURY_DESERT_VERBS=0', { MERCURY_DESERT_VERBS: '0' }],
    ['a list of the user\'s own in place of the built-in verbs', {}, { activity: { verbs: { mode: 'replace', verbs: ['Alpha-ing', 'Beta-ing', 'Gamma-ing', 'Delta-ing', 'Epsilon-ing', 'Zeta-ing'] } } }],
  ]
  for (const [what, env, settings] of vocabularies) {
    Object.assign(process.env, env)
    if (settings !== undefined) {
      writeFileSync(SETTINGS_FILE, JSON.stringify(settings))
      resetSettingsCache()
    }
    const seen = await turnOfFiveRounds()
    for (const name of Object.keys(env)) delete process.env[name]
    if (settings !== undefined) {
      writeFileSync(SETTINGS_FILE, JSON.stringify(APPENDED))
      resetSettingsCache()
    }
    check(`${what}: five tool rounds inside one quarter minute, the row's verb read ${seen.length} times between the tools' labels: one verb and no change, as on 1.1.1 (${seen[0] ?? ''}…)`, seen.length === 11 && seen.every(verb => verb !== '') && changesIn(seen) === 0, `${new Set(seen).size} verbs, ${changesIn(seen)} changes: ${seen.join(' → ')} — ${ROW} keeps one verb a quarter minute of the turn; a change of moment inside it draws nothing`)
  }
}

console.log('\n§4 the row at 80 columns — the longest line of every list stands whole, in the full row and in the compact one')
{
  const short: string[] = []
  for (const name of [...GENERAL, ...TAGS]) {
    const longest = [...listOf(name)].sort((a, b) => stringWidth(b) - stringWidth(a))[0]
    if (longest === undefined) {
      short.push(`[${name}] holds no line`)
      continue
    }
    const startedRef = ref(Date.now() - 754_000)
    const rows: ReadonlyArray<readonly [which: string, node: React.ReactNode]> = [
      ['full', h(SpinnerAnimationRow, {
        mode: 'thinking', reducedMotion: true, activeToolCount: 0, responseLengthRef: ref(0), outputTokensRef: ref<number | null>(8_400), message: `${longest}…`, messageColor: 'brand', shimmerColor: 'brandShimmer',
        overrideColor: null, loadingStartTimeRef: startedRef, totalPausedMsRef: ref(0), pauseStartTimeRef: ref<number | null>(null), verbose: true, columns: 80, effortSuffix: ' (max)',
      })],
      ['compact', spinner({ mode: 'thinking', overrideMessage: longest, compact: true }, startedRef)],
    ]
    for (const [which, node] of rows) {
      const screen = await mountOffscreen(node, 80, 8)
      const whole = await waitFor(() => rowOf(screen).includes(`${longest}…`), 3000)
      if (!whole || stringWidth(rowOf(screen)) > 80) short.push(`[${name}] ${which} row: ${rowOf(screen) || screen.lines().join(' / ')}`)
      screen.unmount()
    }
  }
  check('at 80 columns no list\'s longest line is cut or pushed past the row\'s edge, twelve minutes into a turn with its counters beside it', lists.size > 0 && short.length === 0, `${some(short, 4) || 'the product holds no lists'} — shorten the line in ${DATA}`)
}

await releaseScratchHome(home)
console.log(failures === 0 ? `\nPASS the spinner's verbs fit the moment (${checks} checks)` : `\nFAIL ${failures} of ${checks} checks`)
process.exit(failures === 0 ? 0 : 1)
