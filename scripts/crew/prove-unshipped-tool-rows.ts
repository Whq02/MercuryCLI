#!/usr/bin/env bun
import { randomUUID } from 'node:crypto'
import { mkdirSync, mkdtempSync, rmSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import type { ScriptedTurn } from '../lib/fixtureApi.ts'

const proofHome = mkdtempSync(join(tmpdir(), 'unshipped-tool-rows-home-'))
process.env.MERCURY_CONFIG_DIR = proofHome
delete process.env.MERCURY_HOME
process.on('exit', () => rmSync(proofHome, { recursive: true, force: true }))
const { bootLead, closeWorld, LEAD_GATE, LEAD_MODEL, makeTally, makeWorld, record, ROOT, toolResultOf, TURN_MS } = await import('./crew-world.ts')
process.env.MERCURY_DESKTOP_DRIVER = 'none'

const tally = makeTally('prove-unshipped-tool-rows')
;(await import('../../src/platform/config/globalConfig.ts')).enableConfigs()
const UNSHIPPED = 'FrobnicateTool'
const RETIRED = ['Send', 'Message'].join('')
const FOLD = 'Write the running record of this conversation'

tally.section('§1 a tool no build ships: the renderer, the tool list and the render shim')
const { getAllBaseTools } = await import('../../src/tools/kit/toolList.ts')
const listed = getAllBaseTools().map(tool => tool.name)
tally.check(`the tool list of a booted session names the crew tools (CrewBoard · Crewmate), no unshipped name, and no ${RETIRED}`, listed.includes('CrewBoard') && listed.includes('Crewmate') && !listed.includes(UNSHIPPED) && !listed.includes(RETIRED), `${listed.join(', ')} (getAllBaseTools in src/tools/kit/toolList.ts must list CrewBoard and Crewmate and no tool named ${UNSHIPPED} or ${RETIRED})`)
const { findToolForRender } = await import('../../src/tools/mcp/absentToolShim.ts')
const tools = getAllBaseTools()
const shim = findToolForRender(tools, UNSHIPPED)
tally.check('a recorded row of an unshipped tool resolves a render shim under its recorded name (it paints; it never runs)', shim.name === UNSHIPPED && shim.userFacingName({} as never) === UNSHIPPED && typeof shim.renderToolUseMessage === 'function', `findToolForRender in src/tools/mcp/absentToolShim.ts must return a render shim carrying the recorded name ${UNSHIPPED}; got ${shim.name}`)
let shimCall = ''
try {
  await shim.call({} as never, {} as never, undefined as never, undefined as never)
} catch (error) {
  shimCall = error instanceof Error ? error.message : String(error)
}
tally.check('the shim refuses to run the unshipped tool', shimCall.includes('no longer available'), `${shimCall} (the shim call in src/tools/mcp/absentToolShim.ts must throw an error saying the tool is no longer available${shimCall === '' ? '; the call threw nothing' : ''})`)

tally.section('§2 the drive: a fresh session offers the crew tools; a transcript with an unshipped tool row resumes whole')
const lead = (turn: Record<string, unknown>, when: string): ScriptedTurn => ({ ...turn, model: LEAD_MODEL, whenModel: LEAD_GATE, whenBody: when }) as ScriptedTurn
const world = await makeWorld('unshipped-tool-rows', [
  lead({ kind: 'tool_use', name: RETIRED, id: 'retired-call', input: { to: 'harbour', message: 'are you there' } }, 'FRESH:'),
  lead({ kind: 'text', text: 'FRESH-DONE' }, 'FRESH:'),
  { kind: 'text', text: '<summary>Where Work Stands: The old widget was frobnicated and a seat was sent a note. Nothing is open.</summary>', whenBody: FOLD } as ScriptedTurn,
  lead({ kind: 'text', text: 'OLD-RESUMED', usage: { input_tokens: 25_000 } }, 'OLD:'),
  lead({ kind: 'text', text: 'AFTER-DONE' }, 'AFTER:'),
])
type Request = { body: { tools?: Array<{ name: string }>; messages?: Array<{ role: string; content: unknown }> } }
const requests = (): Request[] => world.fixture.messageRequests() as Request[]
const toolNamesOf = (request: Request | undefined): string[] => (request?.body.tools ?? []).map(tool => tool.name)
const fresh = bootLead(world, [], ['Crewmate', 'CrewBoard'])
try {
  fresh.submit('FRESH: say the word.')
  await fresh.waitFor('the fresh session never answered', () => fresh.stdout().includes('FRESH-DONE'), TURN_MS)
  const first = toolNamesOf(requests()[0])
  record('fresh-first-request-tools.txt', first.join('\n') + '\n')
  tally.check(`the first request names CrewBoard and Crewmate, and no ${RETIRED}`, first.includes('CrewBoard') && first.includes('Crewmate') && !first.includes(RETIRED), `(${first.length} tools; the request tools list built from getAllBaseTools in src/tools/kit/toolList.ts must name CrewBoard and Crewmate; see fresh-first-request-tools.txt in the recordings)`)
  const refused = toolResultOf(world, 'retired-call')
  tally.check(`a call to ${RETIRED} is refused as any unknown tool is, in one message, and the turn goes on`, refused?.isError === true && refused.text.includes(`No such tool available: ${RETIRED}`) && fresh.stdout().includes('FRESH-DONE'), `${refused?.text.slice(0, 300) ?? 'no result reached the model'} (a retired tool name gets no alias and no refusal of its own: the unknown-tool answer in src/engine/tool-dispatch/toolExecution.ts)`)
} catch (error) {
  tally.check('the fresh session ran', false, error instanceof Error ? error.message : String(error))
} finally {
  await fresh.end()
}

const { projectSlug } = await import('../../src/sessions/transcripts/sessionStoragePortable.ts')
const sessionId = randomUUID()
const cwd = realpathSync(world.project).normalize('NFC')
const projectDir = join(world.config, 'projects', projectSlug(cwd))
mkdirSync(projectDir, { recursive: true })
const version = (JSON.parse(readFileSync(resolve(ROOT, 'package.json'), 'utf8')) as { version: string }).version
const at = (offsetMs: number): string => new Date(Date.now() - 60_000 + offsetMs).toISOString()
const CALL_ID = 'toolu_old_frobnicate'
const NOTE_ID = 'toolu_old_note'
const OLD_NOTICE = `<task-notification>\n<task-id>a1b2c3</task-id>\n<status>message</status>\n<summary>Crewmate "Read the parser" sent a message</summary>\n<message>OLD-SEAT-NOTE which file first?</message>\n</task-notification>`
const OLD_HISTORY = Array.from({ length: 3_200 }, (_, i) => `Note ${i + 1}: module ${(i * 7919) % 1000} changed and its ${(i * 31) % 97} checks pass.`).join(' ')
type Row = Record<string, unknown>
const rows: Row[] = []
let ordinal = 0
let parent: string | null = null
const meta = (metaKind: string, fields: Row): void => {
  ordinal += 1
  rows.push({ schemaVersion: 1, recordId: randomUUID(), sessionId, threadId: 'main', creationOrdinal: String(ordinal), updateOrdinal: String(ordinal), occurredAt: at(ordinal * 10), actor: { role: 'system' }, source: { channel: 'sdk' }, payload: { kind: 'session-meta', metaKind, fields } })
}
const message = (actor: Row, payload: Row, annotations: Row): void => {
  ordinal += 1
  const id = randomUUID()
  rows.push({
    schemaVersion: 1,
    recordId: id,
    sessionId,
    threadId: 'main',
    creationOrdinal: String(ordinal),
    updateOrdinal: String(ordinal),
    occurredAt: at(ordinal * 10),
    actor,
    source: { channel: 'sdk' },
    payload,
    ...(parent !== null ? { parentId: parent } : {}),
    annotations: { parentUuid: parent, isSidechain: false, uuid: id, timestamp: at(ordinal * 10), entrypoint: 'headless', cwd, sessionId, version, ...annotations },
  })
  parent = id
}
const usage = { inputTokens: 25, outputTokens: 12, cacheReadInputTokens: 0, cacheCreationInputTokens: 0 }
meta('mercury-transcript-header', { fileVersion: 1, format: 'mercury-records' })
message({ role: 'operator' }, { kind: 'input', content: 'tell the harbour seat, then record the notes', meta: { msgRest: { role: 'user' } } }, { permissionMode: 'default' })
message({ role: 'assistant', model: LEAD_MODEL }, { kind: 'output', model: LEAD_MODEL, content: [{ kind: 'tool-use', callId: NOTE_ID, name: RETIRED, input: { to: 'harbour', message: 'OLD-NOTE-TO-A-SEAT count the boats' } }], usage, outcome: { result: 'completed', stopReason: 'tool_use', stopSequence: null }, providerMessageId: 'msg_old_1' }, {})
const noteResult = { success: true, message: 'Delivered to harbour (id a1b2c3); it reads it at its next tool boundary.' }
message({ role: 'operator' }, { kind: 'input', content: [{ kind: 'tool-result', callId: NOTE_ID, body: [{ kind: 'text', text: noteResult.message }] }], meta: { msgRest: { role: 'user' } } }, { toolUseResult: noteResult, sourceToolAssistantUUID: parent })
message({ role: 'system' }, { kind: 'attachment', attachmentType: 'queued_command', fields: { prompt: OLD_NOTICE, commandMode: 'task-notification', isMeta: true } }, {})
message({ role: 'assistant', model: LEAD_MODEL }, { kind: 'output', model: LEAD_MODEL, content: [{ kind: 'text', text: OLD_HISTORY }], usage: { ...usage, inputTokens: 60_000 }, outcome: { result: 'completed', stopReason: 'end_turn', stopSequence: null }, providerMessageId: 'msg_old_2' }, {})
for (let turn = 1; turn <= 10; turn++) {
  message({ role: 'operator' }, { kind: 'input', content: `note ${turn} more`, meta: { msgRest: { role: 'user' } } }, { permissionMode: 'default' })
  message({ role: 'assistant', model: LEAD_MODEL }, { kind: 'output', model: LEAD_MODEL, content: [{ kind: 'text', text: `NOTED-${turn}` }], usage: { ...usage, inputTokens: 60_000 }, outcome: { result: 'completed', stopReason: 'end_turn', stopSequence: null }, providerMessageId: `msg_old_note_${turn}` }, {})
}
message({ role: 'operator' }, { kind: 'input', content: 'frobnicate the old widget', meta: { msgRest: { role: 'user' } } }, { permissionMode: 'default' })
message({ role: 'assistant', model: LEAD_MODEL }, { kind: 'output', model: LEAD_MODEL, content: [{ kind: 'tool-use', callId: CALL_ID, name: UNSHIPPED, input: { widget: 'old-widget', description: 'the old widget' } }], usage, outcome: { result: 'completed', stopReason: 'tool_use', stopSequence: null }, providerMessageId: 'msg_old_3' }, {})
const callResult = { widget: 'old-widget', frobnicated: true }
message({ role: 'operator' }, { kind: 'input', content: [{ kind: 'tool-result', callId: CALL_ID, body: [{ kind: 'text', text: JSON.stringify(callResult) }] }], meta: { msgRest: { role: 'user' } } }, { toolUseResult: callResult, sourceToolAssistantUUID: parent })
message({ role: 'assistant', model: LEAD_MODEL }, { kind: 'output', model: LEAD_MODEL, content: [{ kind: 'text', text: 'OLD-WIDGET-FROBNICATED' }], usage: { ...usage, inputTokens: 60_000 }, outcome: { result: 'completed', stopReason: 'end_turn', stopSequence: null }, providerMessageId: 'msg_old_4' }, {})
const transcriptPath = join(projectDir, `${sessionId}.jsonl`)
writeFileSync(transcriptPath, rows.map(row => JSON.stringify(row)).join('\n') + '\n')
record('old-transcript.jsonl', readFileSync(transcriptPath, 'utf8'))
const before = requests().length
const old = bootLead(world, ['--resume', sessionId], ['Crewmate', 'CrewBoard'])
try {
  old.submit('OLD: read the old row and say the word.')
  await old.waitFor('the resumed old session never answered', () => old.stdout().includes('OLD-RESUMED'), TURN_MS)
  const request = requests()[before]
  const history = JSON.stringify(request?.body.messages ?? [])
  record('old-resumed-request-messages.json', JSON.stringify(request?.body.messages ?? [], null, 2))
  tally.check('the resumed session sends the old transcript whole: the unshipped tool use and its result ride the first request', history.includes(`"name":"${UNSHIPPED}"`) && history.includes(`"tool_use_id":"${CALL_ID}"`) && history.includes('OLD-WIDGET-FROBNICATED'), `${history.slice(0, 400)} (the resume path must send the recorded transcript unchanged, including a tool use whose tool is not shipped; see old-resumed-request-messages.json in the recordings)`)
  tally.check('the resumed session still answers on the tip', old.stdout().includes('OLD-RESUMED'), 'the resumed session must reach its model turn; see old-resumed-stderr.txt in the recordings')
  tally.check('the request that follows lists no unshipped tool for the model to call again', !toolNamesOf(request).includes(UNSHIPPED) && !toolNamesOf(request).includes(RETIRED), `${toolNamesOf(request).join(', ')} (the request tools must come from the tip tool list, never from tool names found in the resumed transcript)`)
  tally.check(`a transcript an older build wrote resumes whole too: its ${RETIRED} call, that call's answer and the note a seat sent the lead ride the first request`, history.includes(`"name":"${RETIRED}"`) && history.includes('OLD-NOTE-TO-A-SEAT') && history.includes('Delivered to harbour') && history.includes('OLD-SEAT-NOTE') && history.includes('A background crewmate sent a message:'), `${history.slice(0, 300)} (the resume path sends recorded rows as they were; the frame of a recorded message notice is taskNoticeHead in src/engine/message-shapes/text.ts)`)
  const folds = (): number => old.frames.filter(frame => (frame as { type?: string; state?: string }).type === 'compaction' && (frame as { state?: string }).state === 'ended').length
  old.submit('/compact')
  await old.waitFor('the old session never folded', () => folds() > 0, TURN_MS).catch(() => undefined)
  const folding = requests().find(candidate => JSON.stringify(candidate.body.messages ?? []).includes(FOLD))
  tally.check(`the old session folds: the summary request holds the ${RETIRED} call and the seat's note, and the fold lands`, folds() === 1 && folding !== undefined && !old.stdout().includes('Nothing to compact') && JSON.stringify(folding.body.messages ?? []).includes('OLD-NOTE-TO-A-SEAT') && JSON.stringify(folding.body.messages ?? []).includes('OLD-SEAT-NOTE'), `${folds()} fold(s) ended, the summary request ${folding === undefined ? 'never made' : 'made'}; ${old.stdout().slice(-400)} (a recorded row of a retired tool must fold as any tool row does: src/engine/compaction/foldConversation.ts)`)
  old.submit('AFTER: say the word.')
  await old.waitFor('the folded old session never answered', () => old.stdout().includes('AFTER-DONE'), TURN_MS).catch(() => undefined)
  const after = JSON.stringify(requests().find(candidate => JSON.stringify(candidate.body.messages ?? []).includes('AFTER: say the word.'))?.body.messages ?? [])
  tally.check('and it answers after the fold, on a request that holds the summary and the recent turns whole, the unshipped tool row among them', old.stdout().includes('AFTER-DONE') && after.includes('The old widget was frobnicated and a seat was sent a note.') && after.includes(`"name":"${UNSHIPPED}"`) && !after.includes('OLD-NOTE-TO-A-SEAT count the boats'), `${old.stdout().slice(-300)} · the request after the fold: ${after.slice(0, 300)} (the folded turns are the summary's; the kept turns ride as they were: computeVerbatimRecentTail in src/engine/compaction/verbatimTail.ts)`)
  record('old-resumed-stderr.txt', old.stderr())
} catch (error) {
  tally.check('the old session resumed', false, error instanceof Error ? error.message : String(error))
} finally {
  await old.end()
  await closeWorld(world)
}

tally.section('§3 the old row paints: the transcript renderer with the tip\'s tool list')
try {
  const React = (await import('react')).default
  const { renderToString } = await import('../../src/screen/renderer/staticRender.tsx')
  const { AppStateProvider } = await import('../../src/screen/app-state/AppState.tsx')
  const { getDefaultAppState } = await import('../../src/screen/app-state/AppStateStore.ts')
  const { AssistantToolUseMessage } = await import('../../src/screen/messages/AssistantToolUseMessage.tsx')
  const lookups = { resolvedToolUseIDs: new Set([CALL_ID]), erroredToolUseIDs: new Set<string>(), deniedToolUseIDs: new Set<string>(), toolResultByToolUseID: new Map(), progressMessagesByToolUseID: new Map() }
  const node = React.createElement(AppStateProvider as never, { initialState: getDefaultAppState() } as never, React.createElement(AssistantToolUseMessage as never, { param: { type: 'tool_use', id: CALL_ID, name: UNSHIPPED, input: { widget: 'old-widget', description: 'the old widget' } }, tools, inProgressToolUseIDs: new Set<string>(), lookups, addMargin: false } as never) as never)
  const painted = (await renderToString(node, 100)).trim()
  record('old-row-render.txt', painted + '\n')
  tally.check('the unshipped tool row paints under its recorded name instead of vanishing', painted.includes(UNSHIPPED), `${JSON.stringify(painted)} (AssistantToolUseMessage in src/screen/messages/AssistantToolUseMessage.tsx must paint the recorded name for a tool absent from the tool list, using findToolForRender in src/tools/mcp/absentToolShim.ts)`)
  const noteLookups = { ...lookups, resolvedToolUseIDs: new Set([NOTE_ID]) }
  const noteNode = React.createElement(AppStateProvider as never, { initialState: getDefaultAppState() } as never, React.createElement(AssistantToolUseMessage as never, { param: { type: 'tool_use', id: NOTE_ID, name: RETIRED, input: { to: 'harbour', message: 'OLD-NOTE-TO-A-SEAT count the boats' } }, tools, inProgressToolUseIDs: new Set<string>(), lookups: noteLookups, addMargin: false } as never) as never)
  const notePainted = (await renderToString(noteNode, 100)).trim()
  record('old-note-row-render.txt', notePainted + '\n')
  tally.check(`a recorded ${RETIRED} row paints under its recorded name, as any unshipped tool's does`, notePainted.includes(RETIRED), `${JSON.stringify(notePainted)} (findToolForRender in src/tools/mcp/absentToolShim.ts)`)
} catch (error) {
  tally.check('the old row rendered', false, error instanceof Error ? error.message : String(error))
}
tally.finish()
