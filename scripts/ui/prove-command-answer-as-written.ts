#!/usr/bin/env bun
import * as React from 'react'
import stripAnsi from 'strip-ansi'
import { encodeSeedTranscript } from '../lib/seedTranscript.ts'
import { pinScratchHome, releaseScratchHome } from '../lib/settingsPopupHarness.ts'
import type { Command } from '../../src/commands/catalogue/command.ts'
import type { Message as Row, UserMessage } from '../../src/engine/message-shapes/message.ts'
import type { ProcessUserInputContext } from '../../src/engine/user-input/processUserInput.ts'
import type { MercuryRecord } from '../../src/sessions/fabric/record.ts'

const home = pinScratchHome('command-answer-as-written')
process.env.MERCURY_LOCAL_PROBE_TARGETS = 'none'
process.env.MERCURY_DISABLE_NONESSENTIAL_TRAFFIC = '1'
delete process.env.MERCURY_HOME

const { enableConfigs } = await import('../../src/platform/config/globalConfig.ts')
const { Message } = await import('../../src/screen/messages/Message.tsx')
const { Markdown } = await import('../../src/screen/messages/Markdown.tsx')
const { MessageResponse } = await import('../../src/tools/kit/MessageResponse.tsx')
const { AppStateProvider } = await import('../../src/screen/app-state/AppState.tsx')
const { getDefaultAppState } = await import('../../src/screen/app-state/AppStateStore.ts')
const { renderToAnsiString } = await import('../../src/screen/renderer/staticRender.tsx')
const { normalizeMessages } = await import('../../src/engine/message-shapes/normalize.ts')
const { EMPTY_LOOKUPS } = await import('../../src/engine/messages/lookups.ts')
const { createCommandInputMessage, createModelSwitchBreadcrumbs, createUserMessage, normalizeMessagesForAPI } = await import('../../src/engine/messages/messages.ts')
const { processSlashCommand } = await import('../../src/engine/user-input/processSlashCommand.tsx')
const { processUserInput } = await import('../../src/engine/user-input/processUserInput.ts')
const { recordToEntry } = await import('../../src/sessions/fabric/entryCodec.ts')
const { CHANNEL_USAGE, runChannelCommand } = await import('../../src/crew/crewmates/channelCommand.ts')
const { runSwarmchatCommand } = await import('../../src/commands/swarmchat/swarmchat.ts')
const { earlierReleasesLine } = await import('../../src/boot/releaseNotes.ts')
const { ctrlOToExpandHint } = await import('../../src/screen/messages/ctrlOToExpandHint.ts')
const { contextNonInteractive } = await import('../../src/commands/context/index.ts')

enableConfigs()
const h = React.createElement
const HELPER = 'createCommandAnswerMessage in src/engine/message-shapes/factories.ts (a user row) and createCommandInputMessage in src/engine/message-shapes/systemMessages.ts (a system row) set asWritten'
const PAINTER = 'Written in src/screen/messages/UserLocalCommandOutputMessage.tsx, handed asWritten by Message.tsx through UserTextMessage.tsx'
let failures = 0
let checks = 0
function check(label: string, good: boolean, detail = ''): void {
  checks++
  if (!good) failures++
  console.log(`  [${good ? 'PASS' : 'FAIL'}] ${label}${!good && detail ? ` — ${detail}` : ''}`)
}
const j = (value: unknown): string => JSON.stringify(value)

const out = (text: string): string => `<local-command-stdout>${text}</local-command-stdout>`
const err = (text: string): string => `<local-command-stderr>${text}</local-command-stderr>`
const marked = (row: Row): boolean => (row.type === 'user' || (row.type === 'system' && row.subtype === 'local_command')) && row.asWritten === true
const textOf = (row: Row): string => (row.type === 'user' && typeof row.message.content === 'string' ? row.message.content : row.type === 'system' && row.subtype === 'local_command' ? row.content : '')
const answerOf = (rows: readonly Row[]): Row | undefined => rows.find(row => textOf(row).startsWith('<local-command-std'))
const unmarked = (text: string): UserMessage => createUserMessage({ content: text })
const asProductWrote = (text: string): UserMessage => ({ ...createUserMessage({ content: text }), asWritten: true })
const withoutMark = (row: Row): Row => {
  const { asWritten: _mark, ...rest } = { asWritten: undefined, ...row }
  return rest
}

type Frame = { raw: string; lines: string[] }
const frameOf = async (node: React.ReactNode, columns: number): Promise<Frame> => {
  const raw = await renderToAnsiString(h(AppStateProvider, { initialState: getDefaultAppState(), children: node }), columns)
  return { raw, lines: stripAnsi(raw).split('\n').map(line => line.trimEnd()).filter(line => line !== '') }
}
const paint = async (row: Row, columns = 100): Promise<Frame> => {
  const [normal] = normalizeMessages([row])
  if (normal === undefined || normal.type === 'progress') return { raw: '', lines: [] }
  return frameOf(h(Message, {
    message: normal, tools: [], commands: [], verbose: false, addMargin: false, shouldAnimate: false, shouldShowDot: false, isTranscriptMode: false, isStatic: true,
    inProgressToolUseIDs: new Set<string>(), progressMessagesForMessage: [], lookups: EMPTY_LOOKUPS, width: columns,
  }), columns)
}
const has = (frame: Frame, text: string): boolean => frame.lines.some(line => line.includes(text))
const linksTo = (frame: Frame, url: string): boolean => frame.raw.replace(/\u001b\]8;id=[^;]*;/g, '\u001b]8;;').includes(`\u001b]8;;${url}\u001b\\`)

const ANSWER = 'usage: /fixture <name> <text> — reads src/__init__.py and scripts/*.ts'
const fixtures: Command[] = [
  { type: 'local-jsx', name: 'fx-answer', description: 'fixture', load: async () => ({ call: async onDone => { onDone(ANSWER); return null } }) },
  { type: 'local-jsx', name: 'fx-system', description: 'fixture', load: async () => ({ call: async onDone => { onDone(ANSWER, { display: 'system' }); return null } }) },
  { type: 'local', name: 'fx-local', description: 'fixture', supportsNonInteractive: true, load: async () => ({ call: async () => ({ type: 'text', value: ANSWER }) }) },
  { type: 'local', name: 'fx-throws', description: 'fixture', supportsNonInteractive: true, load: async () => ({ call: async () => { throw new Error(ANSWER) } }) },
  { type: 'prompt', name: 'fx-prompt', description: 'fixture', progressMessage: 'fixture', contentLength: 0, source: 'builtin', getPromptForCommand: async () => { throw new Error(ANSWER) } },
  { type: 'prompt', name: 'fx-fork', description: 'fixture', progressMessage: 'fixture', contentLength: 0, source: 'builtin', context: 'fork', getPromptForCommand: async () => [{ type: 'text', text: 'fixture' }] },
]
const context = { options: { commands: fixtures } } as ProcessUserInputContext
const run = async (line: string): Promise<Row[]> => (await processSlashCommand(line, [], [], context, () => {})).messages

console.log('§1 the product\'s own answers are marked where they are written, and nothing else is')
const written: Array<[road: string, row: Row | undefined]> = [
  ['a command that answers through onDone(text)', answerOf(await run('/fx-answer'))],
  ['a command that answers through onDone(text, { display: "system" })', answerOf(await run('/fx-system'))],
  ['a local command\'s text', answerOf(await run('/fx-local'))],
  ['a local command that threw', answerOf(await run('/fx-throws'))],
  ['a prompt command whose expansion threw', answerOf(await run('/fx-prompt'))],
  ['a forked command that could not start', answerOf(await run('/fx-fork'))],
  ['the model-switch line', answerOf(createModelSwitchBreadcrumbs('fixture-model', 'Fixture Model'))],
  ['the remote-control refusal', answerOf((await processUserInput({ input: '/fx-answer', mode: 'prompt', setToolJSX: () => {}, context, messages: [], bridgeOrigin: true, querySource: 'sdk' })).messages)],
  ['a screen command\'s receipt (createCommandInputMessage)', createCommandInputMessage(out(ANSWER))],
]
for (const [road, row] of written) {
  check(`${road}: its answer row carries asWritten`, row !== undefined && marked(row), `${row === undefined ? 'the road wrote no answer row' : `the row: ${j(row).slice(0, 200)}`} — ${HELPER}; the road's writer must go through one of the two`)
}
{
  const scriptRun = { messages: [], getAppState: () => getDefaultAppState(), options: { engineModel: 'claude-sonnet-5', tools: [], agentDefinitions: { activeAgents: [], allAgents: [] }, commands: [contextNonInteractive] } } as ProcessUserInputContext
  const answer = answerOf((await processSlashCommand('/context', [], [], scriptRun, () => {})).messages)
  const text = answer === undefined ? '' : textOf(answer)
  check('/context in a run with no screen answers in Markdown on purpose: its row carries no member', answer !== undefined && text.includes('## Context Usage') && !('asWritten' in answer), `${answer === undefined ? 'the command wrote no answer row' : j(answer).slice(0, 220)} — a local command whose text is Markdown says markdown: true (src/commands/context/contextHeadless.ts) and runLocalCommand in src/engine/user-input/processSlashCommand.tsx hands that to createCommandInputMessage`)
  for (const columns of [80, 120]) {
    const row = answer === undefined ? { raw: '', lines: [] } : await paint(answer, columns)
    const today = answer === undefined ? { raw: 'no row', lines: [] } : await paint(withoutMark(answer), columns)
    check(`at ${columns} columns that answer is painted as Markdown, cell for cell as a row nobody marked: its heading stands without its marks`, has(row, 'Context Usage') && !has(row, '## Context Usage') && !has(row, '**Model:**') && row.raw === today.raw, `${j(row.lines.slice(0, 4))} — ${PAINTER}`)
  }
}
check('a user row nobody marked carries no member: a forked skill\'s reply (createUserMessage with the stdout tags) and a typed prompt', !marked(unmarked(out('a **reply**'))) && !marked(unmarked('a prompt')) && !('asWritten' in unmarked(out('a reply'))), `${j(unmarked(out('a reply')))} — only ${HELPER}`)

console.log('\n§2 the member reaches the painter and no further: normalised rows and a transcript keep it, a request never holds it')
{
  const user = asProductWrote(out(ANSWER))
  const blocks: UserMessage = { ...user, message: { role: 'user', content: [{ type: 'text', text: out(ANSWER) }, { type: 'text', text: out('second') }] } }
  const system = createCommandInputMessage(out(ANSWER))
  const rows: Row[] = [user, blocks, system]
  const normal = normalizeMessages(rows)
  check(`a normalised row keeps the member, with text content and with blocks (${normal.length} rows of 3)`, normal.length === 4 && normal.every(marked), `${j(normal.map(marked))} — userBlockRows in src/engine/message-shapes/normalize.ts rebuilds a row field by field and must carry asWritten`)
  const lines = encodeSeedTranscript(rows.map(row => ({ ...row, sessionId: '00000000-0000-4000-8000-0000000000aa' })), '00000000-0000-4000-8000-0000000000aa').trim().split('\n')
  const back = lines.map(line => {
    const record: MercuryRecord = JSON.parse(line)
    return recordToEntry(record)
  })
  check('a transcript record written from a marked row reads back marked (the user row and the system row)', back.length === 3 && back.every(entry => entry.asWritten === true), `${j(back.map(entry => entry.asWritten))} — entryToRecord and recordToEntry in src/sessions/fabric/entryCodec.ts keep a row's other members; asWritten must stay a plain member of the row`)
  const turn: Row[] = [createUserMessage({ content: 'a prompt' }), ...rows]
  const sent = j(normalizeMessagesForAPI(turn))
  check('the request built from a conversation with marked answers is the request built without the mark, and holds no such member', sent === j(normalizeMessagesForAPI(turn.map(withoutMark))) && !sent.includes('asWritten'), `${sent.includes('asWritten') ? 'the member is in the request' : 'the two requests differ'} — no model-facing code may read asWritten: src/engine/messages/apiPlan.ts`)
}

console.log('\n§3 the mounted row — a marked answer is painted as it was written')
{
  const kept: Array<[what: string, text: string, needles: string[]]> = [
    ['a usage line keeps its <placeholders>', 'usage: /team <name> <text>', ['usage: /team <name> <text>']],
    ['a path keeps its double underscores', 'cache written to /home/me/proj/__pycache__/z.pyc', ['/home/me/proj/__pycache__/z.pyc']],
    ['a glob keeps its stars', 'watching src/*.ts and scripts/*.ts (2 patterns)', ['src/*.ts and scripts/*.ts']],
    ['a Windows path keeps its backslashes and underscores', 'saved to C:\\x\\__init__\\y\\(z).txt', ['C:\\x\\__init__\\y\\(z).txt']],
    ['a numbered list keeps the marks it was written with', 'two ways:\n1) restart the daemon\n2) open a new session', ['1) restart the daemon', '2) open a new session']],
    ['a line that looks like a heading, an emphasis or a tag is text', '## not a heading\nstatus: **ready** and _done_\n<details>open me</details>', ['## not a heading', 'status: **ready** and _done_', '<details>open me</details>']],
    ['a table is the rows that were written', '| Key | Value |\n| --- | --- |\n| home | ~/x |', ['| Key | Value |', '| --- | --- |', '| home | ~/x |']],
    ['an indented line keeps its indent', 'resolves: managed-cache\n  /Users/me/.mercury/browsers/chrome', ['      /Users/me/.mercury/browsers/chrome']],
  ]
  for (const [what, text, needles] of kept) {
    for (const [kind, row] of [['user row', asProductWrote(out(text))], ['system row', createCommandInputMessage(out(text))]] as const) {
      const frame = await paint(row)
      const missing = needles.filter(needle => !has(frame, needle))
      check(`${what} (${kind})`, missing.length === 0, `missing ${j(missing)} in ${j(frame.lines)} — ${PAINTER}`)
    }
  }
  const stderr = await paint(asProductWrote(err('Error: no file at src/__tests__/<name>.ts')))
  check('an error stream is painted as written too', has(stderr, 'Error: no file at src/__tests__/<name>.ts'), `${j(stderr.lines)} — ${PAINTER}`)

  const span = 'Usage: `/kill now` or `/kill all`'
  const spanMarked = await paint(asProductWrote(out(span)))
  const spanToday = await paint(unmarked(out(span)))
  check('a one-line `code span` keeps its colour and loses its backticks, cell for cell as the Markdown painter gives it today', has(spanMarked, 'Usage: /kill now or /kill all') && spanMarked.raw === spanToday.raw, `${j({ marked: spanMarked.raw, today: spanToday.raw })} — ${PAINTER}`)
  const spanWithTag = await paint(asProductWrote(out('Usage: `/kill <tool>` or `/kill <agent>:<tool>`')))
  check('a code span keeps what it holds: <tool> stays inside it', has(spanWithTag, 'Usage: /kill <tool> or /kill <agent>:<tool>'), `${j(spanWithTag.lines)} — ${PAINTER}`)
  const fence = await paint(asProductWrote(out('run:\n```\nls src/__pycache__\n```')))
  check('a fence is not a one-line span: it stays as written', has(fence, '```') && has(fence, 'ls src/__pycache__'), `${j(fence.lines)} — ${PAINTER}`)

  const linked = 'see https://example.com/a-b/issues/12 (the draft stays in your Mercury home).'
  const linkMarked = await paint(asProductWrote(out(linked)))
  const linkToday = await paint(unmarked(out(linked)))
  check('a URL is linked and painted cell for cell as the Markdown painter gives a link today', linksTo(linkMarked, 'https://example.com/a-b/issues/12') && linkMarked.raw === linkToday.raw, `${j({ marked: linkMarked.raw, today: linkToday.raw })} — linkifyUrls in src/platform/text/hyperlink.ts, called by ${PAINTER}`)
  const plainLink = await paint(asProductWrote(out('Filed: https://example.com/issues/12 (thank you)')))
  check('a URL in an answer with no Markdown mark in it is linked too (today it is left unlinked)', linksTo(plainLink, 'https://example.com/issues/12') && has(plainLink, 'Filed: https://example.com/issues/12 (thank you)'), `${j(plainLink.raw)} — linkifyUrls in src/platform/text/hyperlink.ts`)

  const foldLine = earlierReleasesLine(3)
  const notes = `Version 1.1.2:\n• Changed the status row to read viewing <name> (main chat: <title>)\n\n${foldLine}\n\nVersion 1.1.1:\n• an older note`
  const folded = await paint(createCommandInputMessage(out(notes)))
  check('the release notes keep their fold: the line with its key, nothing after it, and the note above it as written', has(folded, 'viewing <name> (main chat: <title>)') && has(folded, `${foldLine} ${ctrlOToExpandHint()}`) && !has(folded, 'an older note'), `${j(folded.lines)} — FoldedAnswer in src/screen/messages/UserLocalCommandOutputMessage.tsx`)
  const notice = '◇ Launched · 3 agents\nfollow along in the board'
  check('a cloud-launch notice is painted as before, marked or not', (await paint(asProductWrote(out(notice)))).raw === (await paint(unmarked(out(notice)))).raw, `${PAINTER}: the notice is read before the answer's painter is chosen`)
}

console.log('\n§4 the mounted row — a row nobody marked keeps the painter of 1.1.1')
{
  const today = async (text: string, columns = 100): Promise<Frame> => frameOf(h(MessageResponse, { children: h(Markdown, { literalBackslashes: true, children: text }) }), columns)
  const replies = [
    'The loader lives in `src/app/__init__.py` and *stars* mark the **hot** path.\n\n## Next\n\n- one\n- two',
    '| Col A | Col B |\n| --- | --- |\n| one | **two** |',
    'usage: /team \\<name\\> \\<text\\>',
    'saved to C:\\a\\.b\\_c\\(d)\\e.txt',
    'two ways:\n1) restart the daemon\n2) open a new session',
  ]
  for (const reply of replies) {
    const row = await paint(unmarked(out(reply)))
    const control = await today(reply)
    check(`unmarked, ${j(reply.slice(0, 44))}: the same lines as Markdown with its backslash mode`, j(row.lines) === j(control.lines), `${j({ row: row.lines, markdown: control.lines })} — an unmarked row must reach <Markdown literalBackslashes> in src/screen/messages/UserLocalCommandOutputMessage.tsx untouched`)
  }
  const reply = await paint(unmarked(out(replies[0]!)))
  check('a forked skill\'s reply is still Markdown: its marks are gone and its heading and list stand', has(reply, 'The loader lives in src/app/__init__.py and stars mark the hot path.') && has(reply, 'Next') && !has(reply, '## Next') && has(reply, '- one'), j(reply.lines))
}

console.log('\n§5 no command escapes for the painter: the four usage lines are written plain and paint whole')
{
  const general = await runChannelCommand('general', '')
  const usages: Array<[name: string, text: string]> = [
    ['/general', general.type === 'text' ? general.value : ''],
    ['/team', CHANNEL_USAGE.team],
    ['/whisper', CHANNEL_USAGE.whisper],
    ['/swarmchat', runSwarmchatCommand('bogus words here')],
  ]
  for (const [name, text] of usages) {
    const frame = await paint(createCommandInputMessage(out(text)), 140)
    check(`${name}: its usage line holds no backslash and paints as written (${text.slice(0, 48)})`, text.startsWith('usage: ') && !text.includes('\\') && has(frame, text.slice(0, 40)) && /<\w+>/.test(frame.lines.join(' ')), `${j({ text, frame: frame.lines })} — write the line plain in src/crew/crewmates/channelCommand.ts and src/commands/swarmchat/swarmchat.ts`)
  }
}

await releaseScratchHome(home)
console.log(failures === 0 ? `\nPASS a command's answer is painted as written (${checks} checks)` : `\nFAIL ${failures} of ${checks} checks`)
process.exit(failures === 0 ? 0 : 1)
