#!/usr/bin/env bun
import { mountOffscreen, painted, pause, pinScratchHome, pinSourceRef, releaseScratchHome, waitFor } from '../lib/settingsPopupHarness.ts'
import type { Message as WireMessage, RenderableMessage } from '../../src/engine/message-shapes/message.ts'
import type { Tools } from '../../src/tools/kit/tool.ts'

pinSourceRef()
const home = pinScratchHome('thinking-run')
process.env.TZ = 'UTC'
process.env.MERCURY_FULLSCREEN = '1'
process.env.MERCURY_DISABLE_NONESSENTIAL_TRAFFIC = '1'
process.env.MERCURY_LOCAL_PROBE_TARGETS = 'none'
process.env.MERCURY_DESKTOP_DRIVER = 'none'
process.env.MERCURY_OPERATOR = 'you'
delete process.env.MERCURY_HOME

const React = (await import('react')).default
const stripAnsi = (await import('strip-ansi')).default
const { enableConfigs } = await import('../../src/platform/config/globalConfig.ts')
enableConfigs()
const { setIsInteractive } = await import('../../src/boot/process-state/processState.ts')
setIsInteractive(true)
const { Box } = await import('../../src/screen/themedRenderer.ts')
const { default: ScrollBox } = await import('../../src/screen/renderer/elements/ScrollBox.tsx')
const { renderToAnsiString } = await import('../../src/screen/renderer/staticRender.tsx')
const { useSearchHighlight } = await import('../../src/screen/renderer/bindings/use-search-highlight.ts')
const { AppStateProvider } = await import('../../src/screen/app-state/AppState.tsx')
const { getDefaultAppState } = await import('../../src/screen/app-state/AppStateStore.ts')
const { KeybindingSetup } = await import('../../src/screen/keys/KeybindingProviderSetup.tsx')
const { Messages, isAssistantContinuationRow, composeTranscript } = await import('../../src/screen/messages/Messages.tsx')
const { MessageRow } = await import('../../src/screen/messages/MessageRow.tsx')
const { NameplateContinuationContext } = await import('../../src/screen/messages/TranscriptNameplate.tsx')
const { expandedRowsOf } = await import('../../src/screen/messages/transcriptMemory.ts')
const { getMessageCursor, setMessageCursor } = await import('../../src/screen/messages/messageCursorStore.ts')
const { deriveTranscriptRows } = await import('../../src/screen/concourse/workerTranscriptFold.ts')
const { renderMessagesToPlainText } = await import('../../src/screen/chat/exportRenderer.tsx')
const { normalizeMessages } = await import('../../src/engine/message-shapes/normalize.ts')
const { createAssistantMessage, createUserMessage } = await import('../../src/engine/message-shapes/factories.ts')
const { createSystemMessage } = await import('../../src/engine/message-shapes/systemMessages.ts')
const { ReadTool } = await import('../../src/tools/read/ReadTool.ts')
const { GrepTool } = await import('../../src/tools/grep/GrepTool.ts')
const { BashTool } = await import('../../src/tools/shell/BashTool.tsx')
const { EditTool } = await import('../../src/tools/edit/EditTool.ts')
const { ToolSearchTool } = await import('../../src/tools/tool-search/ToolSearchTool.ts')
const runModule = (await import('../../src/screen/messages/thinkingRun.ts').catch(() => null)) as null | {
  thinkingRunRows: (rows: RenderableMessage[], hides: { opened: boolean; lastThinkingBlockId: string | null; withheld: { hidden: ReadonlySet<string>; byRow: ReadonlyMap<string, unknown> } }) => RenderableMessage[]
}

type Jump = import('../../src/screen/virtual-message-list/VirtualMessageList.tsx').JumpHandle
type Nav = import('../../src/screen/messages/messageActions.tsx').MessageActionsNav
type Scroll = import('../../src/screen/renderer/elements/ScrollBox.tsx').ScrollBoxHandle

const h = React.createElement as (...args: unknown[]) => React.ReactElement
const TOOLS = [EditTool, BashTool, ReadTool, GrepTool, ToolSearchTool] as unknown as Tools
const WHERE = 'thinkingRunRows in src/screen/messages/thinkingRun.ts forms the run (called from src/screen/messages-list/useVisibleRows.ts and src/screen/concourse/workerTranscriptFold.ts); AssistantThinkingRun in src/screen/messages/AssistantThinkingMessage.tsx draws it'
let checks = 0
let failures = 0
const check = (label: string, ok: boolean, detail = ''): void => {
  checks++
  if (!ok) failures++
  console.log(`  [${ok ? 'PASS' : 'FAIL'}] ${label}${ok ? '' : ` — ${detail === '' ? '' : `${detail} · `}${WHERE}`}`)
}
const section = (title: string): void => console.log(`\n${'─'.repeat(76)}\n${title}\n${'─'.repeat(76)}`)
const show = (title: string, lines: string[]): void => console.log(`  ┌ ${title}\n${lines.map(line => `  │ ${line}`).join('\n')}\n  └`)

let clock = 0
let serial = 0
const stamp = (): string => new Date(Date.UTC(2026, 11, 5, 9, 0, clock++)).toISOString()
const uuid = (): string => `00000000-0000-4000-8000-${String(++serial).padStart(12, '0')}`
const stamped = <T extends WireMessage>(message: T): T => ({ ...message, uuid: uuid(), timestamp: stamp() })
const ask = (text: string): WireMessage => stamped(createUserMessage({ content: text }))
const thought = (text: string): WireMessage => stamped(createAssistantMessage({ content: [{ type: 'thinking', thinking: text, signature: 'sig' }] as never }))
const withheld = (): WireMessage => stamped(createAssistantMessage({ content: [{ type: 'thinking', thinking: '', signature: 'c2lnbmVkLW9ubHk=' }] as never }))
const redacted = (): WireMessage => stamped(createAssistantMessage({ content: [{ type: 'redacted_thinking', data: 'b3BhcXVl' }] as never }))
const reply = (text: string): WireMessage => stamped(createAssistantMessage({ content: [{ type: 'text', text }] as never }))
const notice = (text: string): WireMessage => stamped(createSystemMessage(text, 'warning') as never)
const step = (text: string, id: string, name: string, input: unknown): WireMessage =>
  stamped(createAssistantMessage({ content: [{ type: 'thinking', thinking: text, signature: 'sig' }, { type: 'tool_use', id, name, input }] as never }))
const done = (id: string, content = 'ok'): WireMessage => stamped(createUserMessage({ content: [{ type: 'tool_result', tool_use_id: id, content }] as never }))
const thoughts = (count: number, word: string): WireMessage[] => Array.from({ length: count }, (_, i) => thought(`${word} thought ${i + 1}`))

const LABEL = '✻ thinking…'
const closedRow = (count: number): string => (count === 1 ? `${LABEL} ⌄` : `${LABEL} ×${count} ⌄`)
const hintRow = (count: number): string => (count === 1 ? `${LABEL} (ctrl+o to expand)` : `${LABEL} ×${count} (ctrl+o to expand)`)
const drawn = (lines: string[]): string[] => lines.map(line => line.trimEnd()).filter(line => line.trim() !== '')
const thinkingRows = (lines: string[]): string[] => drawn(lines).map(line => line.trim()).filter(line => line.startsWith(LABEL))
const twoTogether = (lines: string[]): boolean => {
  const rows = drawn(lines).map(line => line.trim())
  return rows.some((line, i) => i > 0 && line.startsWith(LABEL) && rows[i - 1]!.startsWith(LABEL))
}

type Scene = { messages: WireMessage[]; view: string; verbose?: boolean; isLoading?: boolean; hidePastReasoning?: boolean; screen?: 'prompt' | 'transcript' }
const COMMON = { tools: TOOLS, commands: [], toolJSX: null, toolUseConfirmQueue: [], inProgressToolUseIDs: new Set<string>(), isRewindPickerVisible: false, streamingToolUses: [], showAllInTranscript: false, streamingTail: null, suppressLogo: true, suppressNotices: true }
const props = (scene: Scene): Record<string, unknown> => ({ ...COMMON, messages: scene.messages, verbose: scene.verbose ?? false, isLoading: scene.isLoading ?? false, conversationId: scene.view, screen: scene.screen ?? 'prompt', hidePastReasoning: scene.hidePastReasoning ?? false })
const wrapped = (node: unknown): React.ReactElement => h(AppStateProvider, { initialState: { ...getDefaultAppState(), expandedView: 'none' } }, h(KeybindingSetup, null, node))

async function mountList(first: Scene, columns: number, rows: number) {
  const scroll = React.createRef<Scroll>()
  const jump = React.createRef<Jump>()
  const nav = { current: null as Nav | null }
  const found = { total: -1, current: -1 }
  let place: (scene: Scene) => void = () => {}
  function Host(): React.ReactNode {
    const [scene, setScene] = React.useState(first)
    place = setScene
    const search = useSearchHighlight()
    return h(Box, { width: columns, height: rows, flexDirection: 'column' },
      h(ScrollBox, { ref: scroll, stickyScroll: true, flexGrow: 1, flexDirection: 'column' },
        h(Messages, { ...props(scene), scrollRef: scroll, jumpRef: jump, cursorNavRef: nav, ownsCursor: true, scanElement: search.scanElement, setPositions: search.setPositions, onSearchMatchesChange: (total: number, current: number) => { found.total = total; found.current = current } })))
  }
  const view = await mountOffscreen(wrapped(h(Host)), columns, rows, { mouseTracking: true })
  const lines = (): string[] => view.lines()
  const marker = (scene: Scene): string => String((scene.messages[0] as { message: { content: unknown } }).message.content)
  const rested = async (): Promise<void> => {
    let last = ''
    let same = 0
    for (const deadline = Date.now() + 4000; Date.now() < deadline && same < 2; ) {
      await painted(150)
      const now = lines().join('\n')
      same = now === last ? same + 1 : 0
      last = now
    }
  }
  const moved = async (from: string): Promise<void> => {
    await waitFor(() => lines().join('\n') !== from, 700)
    await rested()
  }
  await waitFor(() => lines().some(line => line.includes(marker(first))), 8000)
  await rested()
  let shown = first
  let clickedAt = 0
  return {
    lines,
    jump,
    nav,
    found,
    unmount: view.unmount,
    place: async (scene: Scene): Promise<string[]> => {
      const from = lines().join('\n')
      place(scene)
      if (scene.view === shown.view) await moved(from)
      else {
        await waitFor(() => lines().some(line => line.includes(marker(scene))), 8000)
        await rested()
      }
      shown = scene
      return lines()
    },
    click: async (rowText: string): Promise<boolean> => {
      const from = lines().join('\n')
      const y = lines().findIndex(line => line.trim() === rowText)
      if (y < 0) return false
      const x = lines()[y]!.indexOf('✻') + 1
      await pause(Math.max(0, clickedAt + 600 - Date.now()))
      view.push(`\x1b[<0;${x};${y + 1}M`)
      view.push(`\x1b[<0;${x};${y + 1}m`)
      clickedAt = Date.now()
      await moved(from)
      return true
    },
  }
}

async function paintInline(scene: Scene, columns: number): Promise<{ lines: string[]; ansi: string }> {
  const ansi = await renderToAnsiString(wrapped(h(Messages, props(scene))), columns)
  return { lines: stripAnsi(ansi).split('\n').map(line => line.trimEnd()), ansi }
}

async function paintMirror(messages: WireMessage[], columns: number): Promise<string[]> {
  const derived = deriveTranscriptRows(messages, TOOLS)
  const node = h(Box, { flexDirection: 'column' }, ...derived.collapsed.map((m: RenderableMessage, i: number) =>
    h(NameplateContinuationContext.Provider, { key: m.uuid, value: isAssistantContinuationRow(derived.collapsed, i) },
      h(MessageRow, { message: m, isUserContinuation: m.type === 'user' && derived.collapsed[i - 1]?.type === 'user', hasContentAfter: false, tools: TOOLS, commands: [], verbose: false, inProgressToolUseIDs: derived.inProgress, streamingToolUseIDs: new Set<string>(), screen: 'prompt', canAnimate: false, lastThinkingBlockId: null, latestBashOutputUUID: null, columns, isLoading: false, lookups: derived.lookups }))))
  return stripAnsi(await renderToAnsiString(wrapped(node), columns)).split('\n').map(line => line.trimEnd())
}

const three = [ask('three-thoughts'), thought('alpha reasoning'), thought('beta reasoning'), thought('gamma reasoning'), reply('answer after three thoughts')]
const owner = [ask('owner-case'), ...thoughts(11, 'early'), step('early thought 12', 'tu_sh', 'Bash', { command: 'git status --short' }), done('tu_sh', 'M src/a.ts'), ...thoughts(3, 'late'), reply('answer after the shell row')]
const shown = [ask('shown-tool-row'), thought('before one'), step('before two', 'tu_ed', 'Edit', { file_path: '/scratch/a.ts', old_string: 'a', new_string: 'b' }), done('tu_ed'), thought('after one'), thought('after two'), reply('answer after the edit')]
const screenshot = [
  ask('screenshot-case'),
  step('first reasoning', 'tu_r1', 'Read', { file_path: '/scratch/one.ts' }), done('tu_r1'),
  step('second reasoning', 'tu_g1', 'Grep', { pattern: 'needle' }), done('tu_g1'),
  step('third reasoning', 'tu_b1', 'Bash', { command: 'ls scratch' }), done('tu_b1'),
  step('fourth reasoning', 'tu_r2', 'Read', { file_path: '/scratch/two.ts' }), done('tu_r2'),
  thought('fifth reasoning'),
  reply('answer after the folded calls'),
]
const single = [ask('one-thought'), thought('a single reasoning'), reply('answer after one thought')]
const enders = [ask('run-enders'), ...thoughts(2, 'one'), reply('a reply between'), ...thoughts(2, 'two'), ask('a user message between'), ...thoughts(2, 'three'), notice('a notice between'), ...thoughts(2, 'four'), reply('the last answer')]
const silent = [ask('silent-rows'), thought('kept one'), withheld(), redacted(), thought('kept two'), reply('answer after the hidden thoughts')]
const loader = [ask('tool-search'), step('before the search', 'tu_ts', 'ToolSearch', { query: 'select:Edit' }), done('tu_ts'), step('after the search', 'tu_e2', 'Edit', { file_path: '/scratch/b.ts', old_string: 'a', new_string: 'b' }), done('tu_e2'), reply('answer after the tool search')]

section('§1 three thoughts in a row draw as one row, ×3, and open in order')
const list = await mountList({ messages: three, view: 'run-three' }, 80, 24)
{
  const closed = list.lines()
  show('closed, 80x24', drawn(closed))
  check('one thinking row, with the count after the word', JSON.stringify(thinkingRows(closed)) === JSON.stringify([closedRow(3)]), JSON.stringify(thinkingRows(closed)))
  check('the click road opens it', await list.click(closedRow(3)), 'no row reads ' + closedRow(3))
  const open = drawn(list.lines()).map(line => line.trim())
  show('open, 80x24', drawn(list.lines()))
  const at = open.indexOf(`${LABEL} ×3`)
  check('open, the label keeps the count and loses the fold cue', at >= 0 && thinkingRows(list.lines()).length === 1, JSON.stringify(thinkingRows(list.lines())))
  check('open, the three texts follow in order, oldest first', JSON.stringify(open.slice(at + 1, at + 4)) === JSON.stringify(['alpha reasoning', 'beta reasoning', 'gamma reasoning']), JSON.stringify(open.slice(at + 1, at + 4)))
  const raw = list.lines().map(line => line.trim())
  const a = raw.indexOf('alpha reasoning')
  check('open, one blank line stands between two thoughts and none before the first', raw[a - 1] === `${LABEL} ×3` && raw[a + 1] === '' && raw[a + 2] === 'beta reasoning' && raw[a + 3] === '' && raw[a + 4] === 'gamma reasoning', JSON.stringify(raw.slice(a - 1, a + 5)))
  check('a second click closes it', (await list.click(`${LABEL} ×3`)) && JSON.stringify(thinkingRows(list.lines())) === JSON.stringify([closedRow(3)]), JSON.stringify(thinkingRows(list.lines())))
}

section('§2 the owner\'s case: twelve thoughts, a shown shell row, three thoughts')
{
  const frame = await list.place({ messages: owner, view: 'run-owner' })
  show('closed, 80x24', drawn(frame))
  const rows = drawn(frame).map(line => line.trim())
  const first = rows.indexOf(closedRow(12))
  const second = rows.indexOf(closedRow(3))
  check('two thinking rows: ×12 and ×3', JSON.stringify(thinkingRows(frame)) === JSON.stringify([closedRow(12), closedRow(3)]), JSON.stringify(thinkingRows(frame)))
  check('exactly one drawn row, the shell row, stands between them', first >= 0 && second === first + 2 && !rows[first + 1]!.startsWith(LABEL), JSON.stringify(rows))
  const edit = await list.place({ messages: shown, view: 'run-shown' })
  show('a shown Edit row between, 80x24', drawn(edit))
  const editRows = drawn(edit).map(line => line.trim())
  check('a tool row that is shown ends a run: ×2, the tool row, ×2', JSON.stringify(thinkingRows(edit)) === JSON.stringify([closedRow(2), closedRow(2)]) && editRows.indexOf(closedRow(2)) + 1 < editRows.lastIndexOf(closedRow(2)) && editRows.slice(editRows.indexOf(closedRow(2)) + 1, editRows.lastIndexOf(closedRow(2))).some(line => line.includes('a.ts')), JSON.stringify(editRows))
}

section('§3 the screenshot\'s case: thoughts between read, search and shell calls that fold into one summary row')
{
  const frame = await list.place({ messages: screenshot, view: 'run-screenshot' })
  show('closed, 80x24', drawn(frame))
  const rows = drawn(frame).map(line => line.trim())
  check('the first thought stays a row of its own, then one run holds the rest', JSON.stringify(thinkingRows(frame)) === JSON.stringify([closedRow(1), closedRow(4)]), JSON.stringify(thinkingRows(frame)))
  const lead = rows.indexOf(closedRow(1))
  check('the summary row stands between the first thought and the run', lead >= 0 && rows[lead + 2] === closedRow(4) && /\d/.test(rows[lead + 1] ?? ''), JSON.stringify(rows.slice(lead, lead + 3)))
  check('the click opens the run on its four thoughts in the order they happened', await list.click(closedRow(4)) && JSON.stringify(drawn(list.lines()).map(line => line.trim()).filter(line => line.endsWith('reasoning'))) === JSON.stringify(['second reasoning', 'third reasoning', 'fourth reasoning', 'fifth reasoning']), JSON.stringify(drawn(list.lines())))
  const loaded = await list.place({ messages: loader, view: 'run-loader' })
  show('a tool search that draws nothing between two thoughts, 80x24', drawn(loaded))
  check('a summary row with nothing to show does not end a run', JSON.stringify(thinkingRows(loaded)) === JSON.stringify([closedRow(2)]), JSON.stringify(thinkingRows(loaded)))
}

section('§4 one thought is today\'s row, byte for byte')
{
  const frame = await list.place({ messages: single, view: 'run-single' })
  show('closed, 80x24', drawn(frame))
  check('in the list it reads as it does today, with no count', JSON.stringify(thinkingRows(frame)) === JSON.stringify([`${LABEL} ⌄`]), JSON.stringify(thinkingRows(frame)))
  const inline = await paintInline({ messages: single, view: 'run-single-inline' }, 80)
  const row = inline.ansi.split('\n').find(line => stripAnsi(line).includes(LABEL)) ?? ''
  const TODAY = '\u001b[38;2;169;180;172m\u001b[3m✻ thinking… \u001b[38;2;113;128;123m(ctrl+o to expand)\u001b[23m\u001b[39m'
  check('outside the list its bytes are the bytes of the row before the run existed', row.trimEnd() === TODAY, JSON.stringify(row))
  check('opened, it is the label alone and then its text', await list.click(`${LABEL} ⌄`) && JSON.stringify(drawn(list.lines()).map(line => line.trim()).slice(1, 3)) === JSON.stringify([LABEL, 'a single reasoning']), JSON.stringify(drawn(list.lines())))
}

section('§5 a reply, a receipt, a user message and a notice each end a run; a thought that draws nothing does not')
{
  const frame = await list.place({ messages: enders, view: 'run-enders' })
  show('closed, 80x24', drawn(frame))
  const rows = drawn(frame).map(line => line.trim())
  const marks = rows.map(line => (line.startsWith(LABEL) ? line : line.includes('a reply between') ? 'reply' : line.includes('a user message between') ? 'user' : line.includes('a notice between') ? 'notice' : line.startsWith('∙') ? 'receipt' : null)).filter(mark => mark !== null)
  check('four runs of two, with the reply, the turn\'s receipt and the user message, and the notice between them in order', JSON.stringify(marks) === JSON.stringify([closedRow(2), 'reply', closedRow(2), 'receipt', 'user', closedRow(2), 'notice', closedRow(2), 'receipt']), JSON.stringify(marks))
  const hidden = await list.place({ messages: silent, view: 'run-silent' })
  show('a withheld and a redacted thought between two thoughts, 80x24', drawn(hidden))
  check('withheld and redacted thoughts are not counted and do not end the run', JSON.stringify(thinkingRows(hidden)) === JSON.stringify([closedRow(2)]), JSON.stringify(thinkingRows(hidden)))
  const verbose = await list.place({ messages: silent, view: 'run-silent-verbose', verbose: true })
  show('the same under verbose, 80x24', drawn(verbose))
  const open = drawn(verbose).map(line => line.trim())
  check('under verbose the redacted thought draws its own row and ends the run; nothing is counted', JSON.stringify(open.filter(line => line.startsWith(LABEL))) === JSON.stringify([LABEL, LABEL, LABEL, `${LABEL} — the provider returned no thinking text for this model`]) && open.indexOf('kept one') !== -1 && open.indexOf('kept one') < open.indexOf('kept two'), JSON.stringify(open))
  const wide = await list.place({ messages: three, view: 'run-three-verbose', verbose: true })
  show('three thoughts under verbose, 80x24', drawn(wide))
  check('under verbose a run draws open: the counted label, then its texts', JSON.stringify(drawn(wide).map(line => line.trim()).slice(1, 5)) === JSON.stringify([`${LABEL} ×3`, 'alpha reasoning', 'beta reasoning', 'gamma reasoning']), JSON.stringify(drawn(wide)))
  const crew = await list.place({ messages: three, view: 'run-three-crewmate', verbose: true, hidePastReasoning: true })
  check('where past reasoning is hidden (a crewmate\'s transcript, the transcript view) the one thought left is today\'s row', JSON.stringify(drawn(crew).map(line => line.trim()).filter(line => line.startsWith(LABEL) || line.endsWith('reasoning'))) === JSON.stringify([LABEL, 'gamma reasoning']), JSON.stringify(drawn(crew)))
}

section('§6 open, close, a new thought joins: the state holds, the count rises, the live turn never shows two thinking rows together')
{
  const grow = [ask('growing-run'), thought('grow one')]
  await list.place({ messages: grow, view: 'run-grow', isLoading: true })
  check('one thought, opened by the click', await list.click(`${LABEL} ⌄`) && drawn(list.lines()).some(line => line.trim() === 'grow one'), JSON.stringify(drawn(list.lines())))
  const keys = [...expandedRowsOf('run-grow')]
  grow.push(thought('grow two'))
  const two = await list.place({ messages: [...grow], view: 'run-grow', isLoading: true })
  show('open, after a second thought joined', drawn(two))
  check('it stays open as it becomes a run, and the count appears', JSON.stringify(drawn(two).map(line => line.trim()).slice(1)) === JSON.stringify([`${LABEL} ×2`, 'grow one', 'grow two']), JSON.stringify(drawn(two)))
  grow.push(thought('grow three'))
  const threeOpen = await list.place({ messages: [...grow], view: 'run-grow', isLoading: true })
  check('it stays open as the run grows, and the count rises', JSON.stringify(drawn(threeOpen).map(line => line.trim()).slice(1)) === JSON.stringify([`${LABEL} ×3`, 'grow one', 'grow two', 'grow three']), JSON.stringify(drawn(threeOpen)))
  check('its open state is one key, the same before and after it grew', keys.length === 1 && JSON.stringify([...expandedRowsOf('run-grow')]) === JSON.stringify(keys), JSON.stringify({ keys, now: [...expandedRowsOf('run-grow')] }))
  check('the click closes the run', await list.click(`${LABEL} ×3`) && JSON.stringify(thinkingRows(list.lines())) === JSON.stringify([closedRow(3)]), JSON.stringify(thinkingRows(list.lines())))
  grow.push(thought('grow four'))
  const four = await list.place({ messages: [...grow], view: 'run-grow', isLoading: true })
  check('it stays closed as the run grows, and the count rises', JSON.stringify(thinkingRows(four)) === JSON.stringify([closedRow(4)]), JSON.stringify(thinkingRows(four)))

  const seen: string[] = []
  let together = 0
  for (let n = 2; n <= screenshot.length; n++) {
    const live = screenshot.slice(0, n)
    const last = live[live.length - 1] as { message?: { content?: Array<{ type?: string; id?: string }> } }
    const running = (last.message?.content ?? []).filter(block => block.type === 'tool_use').map(block => block.id!)
    COMMON.inProgressToolUseIDs = new Set(running)
    const frame = await list.place({ messages: live, view: 'run-live', isLoading: n < screenshot.length })
    if (twoTogether(frame)) together++
    seen.push(thinkingRows(frame).join(' | '))
  }
  COMMON.inProgressToolUseIDs = new Set()
  console.log(`  thinking rows after each of the turn's ${screenshot.length - 1} messages: ${JSON.stringify(seen)}`)
  check('at no message of the live turn do two thinking rows stand together', together === 0, `${together} frames had two thinking rows with nothing drawn between them`)
  check('the run\'s count rises as each thought settles', JSON.stringify([...new Set(seen)]) === JSON.stringify([closedRow(1), `${closedRow(1)} | ${closedRow(1)}`, `${closedRow(1)} | ${closedRow(2)}`, `${closedRow(1)} | ${closedRow(3)}`, `${closedRow(1)} | ${closedRow(4)}`]), JSON.stringify([...new Set(seen)]))
}

section('§7 search and the keyboard\'s row steps treat a run as they treat one thought')
{
  const found = async (messages: WireMessage[], view: string, query: string): Promise<number> => {
    await list.place({ messages, view })
    list.found.total = -1
    list.jump.current!.setSearchQuery(query)
    await waitFor(() => list.found.total >= 0, 2000)
    const total = list.found.total
    list.jump.current!.setSearchQuery('')
    list.jump.current!.disarmSearch()
    return total
  }
  const oneThought = await found(single, 'run-search-single', 'single reasoning')
  const inRun = await found(three, 'run-search-three', 'beta reasoning')
  const inReply = await found(three, 'run-search-reply', 'after three thoughts')
  check('search reads no thought\'s text, in a run as in one thought', oneThought === 0 && inRun === 0, JSON.stringify({ oneThought, inRun }))
  check('search still finds the reply beside a run', inReply === 1, String(inReply))

  const walk = async (messages: WireMessage[], view: string): Promise<string[]> => {
    await list.place({ messages, view })
    setMessageCursor(null)
    const stops: string[] = []
    list.nav.current!.top()
    for (let guard = 0; guard < 12; guard++) {
      await painted(200)
      const cursor = getMessageCursor()
      if (cursor === null) break
      stops.push(cursor.type)
      list.nav.current!.next()
    }
    setMessageCursor(null)
    await painted(200)
    return stops
  }
  const overOne = await walk(single, 'run-walk-single')
  const overRun = await walk(three, 'run-walk-three')
  check('the keyboard steps from the prompt to the reply over one thought and over a run alike', JSON.stringify(overOne) === JSON.stringify(['user', 'assistant']) && JSON.stringify(overRun) === JSON.stringify(overOne), JSON.stringify({ overOne, overRun }))
}
list.unmount()

section('§8 width: the closed row is one line at 80 columns and at the narrowest')
{
  const long = [ask('long-run'), ...thoughts(120, 'wide'), reply('answer after a long run')]
  for (const columns of [80, 20]) {
    const narrow = await mountList({ messages: long, view: `run-width-${columns}` }, columns, 24)
    show(`closed, ${columns}x24`, drawn(narrow.lines()))
    check(`in the list at ${columns} columns the run is one line`, JSON.stringify(thinkingRows(narrow.lines())) === JSON.stringify([closedRow(120)]), JSON.stringify(drawn(narrow.lines())))
    narrow.unmount()
  }
  for (const columns of [80, 40]) {
    const inline = await paintInline({ messages: long, view: `run-inline-${columns}` }, columns)
    check(`outside the list at ${columns} columns the run is one line`, JSON.stringify(thinkingRows(inline.lines)) === JSON.stringify([hintRow(120)]), JSON.stringify(thinkingRows(inline.lines).slice(0, 3)))
  }
  const tight = await paintInline({ messages: long, view: 'run-inline-20' }, 20)
  check('outside the list at 20 columns the count stays on the word\'s line', drawn(tight.lines).some(line => line.trim() === `${LABEL} ×120`), JSON.stringify(drawn(tight.lines).slice(0, 4)))
}

section('§9 the other transcripts: the mirror, the editor copy, and the rows the pass was given')
{
  const mirror = await paintMirror(screenshot, 100)
  show('the session mirror, 100 columns', drawn(mirror))
  check('the mirror draws the run as the chat does', JSON.stringify(thinkingRows(mirror)) === JSON.stringify([hintRow(1), hintRow(4)]), JSON.stringify(thinkingRows(mirror)))

  const tall = [ask('chunked-copy'), ...thoughts(45, 'chunk'), step('chunk thought 46', 'tu_c1', 'Edit', { file_path: '/scratch/c.ts', old_string: 'a', new_string: 'b' }), done('tu_c1'), ...thoughts(50, 'tail'), reply('answer after two long runs')]
  const copy = (await renderMessagesToPlainText(tall, TOOLS, 80)).split('\n').map(line => line.trimEnd())
  const copied = drawn(copy).map(line => line.trim())
  check('the editor copy, drawn 40 rows at a time, holds each row once and each run whole', JSON.stringify(copied.filter(line => line.startsWith(LABEL))) === JSON.stringify([hintRow(46), hintRow(50)]) && copied.filter(line => line.includes('c.ts')).length === 1 && copied.filter(line => line.includes('answer after two long runs')).length === 1 && copied.filter(line => line.includes('chunked-copy')).length === 1, JSON.stringify(copied))

  const capped = [ask('render-cap'), ...thoughts(300, 'cap'), reply('answer after three hundred thoughts')]
  const whole = drawn((await paintInline({ messages: capped, view: 'run-capped' }, 80)).lines).map(line => line.trim())
  check('the render cap is counted on the rows that are drawn: the prompt is still there above ×300', whole.some(line => line.includes('render-cap')) && JSON.stringify(whole.filter(line => line.startsWith(LABEL))) === JSON.stringify([hintRow(300)]), JSON.stringify(whole.slice(0, 3)))

  const normalized = normalizeMessages(screenshot)
  const { collapsed } = composeTranscript({ normalized, syntheticStreamingRows: [], verbose: false, fullscreen: true, isTranscriptMode: false, truncateTranscript: false, tools: TOOLS, inProgressToolUseIDs: new Set<string>() })
  const before = JSON.stringify(collapsed)
  const rowsBefore = [...collapsed]
  const hides = { opened: false, lastThinkingBlockId: null, withheld: { hidden: new Set<string>(), byRow: new Map<string, unknown>() } }
  const formed = runModule?.thinkingRunRows(collapsed, hides) ?? null
  check('the pass exists', formed !== null, 'src/screen/messages/thinkingRun.ts must export thinkingRunRows')
  check('the pass leaves the rows it was given as they were: the same objects, the same content', formed !== null && JSON.stringify(collapsed) === before && collapsed.length === rowsBefore.length && collapsed.every((row: RenderableMessage, i: number) => row === rowsBefore[i]))
  const run = formed?.find((row: RenderableMessage) => 'thinkingRun' in row) as (RenderableMessage & { thinkingRun: string[] }) | undefined
  const firstOfRun = collapsed.find((row: RenderableMessage) => row.type === 'assistant' && row.message.content[0]?.type === 'thinking' && (row.message.content[0] as { thinking: string }).thinking === 'second reasoning')
  check('the run is a row of its own that carries its first thought\'s key and block', run !== undefined && firstOfRun !== undefined && run !== firstOfRun && run.uuid === firstOfRun.uuid && run.type === 'assistant' && firstOfRun.type === 'assistant' && run.message === firstOfRun.message && !('thinkingRun' in firstOfRun), JSON.stringify({ run: run?.uuid, first: firstOfRun?.uuid }))
  check('the run lists its thoughts in the order they happened', JSON.stringify(run?.thinkingRun) === JSON.stringify(['second reasoning', 'third reasoning', 'fourth reasoning', 'fifth reasoning']), JSON.stringify(run?.thinkingRun))
  check('every row the pass did not join is the object it was given', formed !== null && formed.filter((row: RenderableMessage) => row !== run).every((row: RenderableMessage) => collapsed.includes(row)))
  const keys = (rows: RenderableMessage[]): string[] => rows.filter((row: RenderableMessage) => !('thinkingRun' in row) && !(row.type === 'assistant' && row.message.content[0]?.type === 'thinking')).map((row: RenderableMessage) => row.uuid)
  check('the rows that are not thoughts keep their keys and their order', formed !== null && JSON.stringify(keys(formed)) === JSON.stringify(keys(collapsed)), JSON.stringify({ formed: formed === null ? null : keys(formed), given: keys(collapsed) }))
  check('what is stored is untouched: the same messages normalise to the same rows after the screen drew them', JSON.stringify(normalizeMessages(screenshot)) === JSON.stringify(normalized))
}

await releaseScratchHome(home)
console.log(`\n${checks} checks, ${failures} failures`)
console.log(failures === 0 ? '✅ prove-thinking-run: thoughts with no drawn row between them draw as one row' : `❌ prove-thinking-run: ${failures} FAILURE(S)`)
process.exit(failures === 0 ? 0 : 1)
