#!/usr/bin/env bun
;(globalThis as Record<string, unknown>).MACRO = { VERSION: '1.0.0' }

import { mkdtempSync, readFileSync, utimesSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const refusingProvider = createServer((request, response) => {
  request.resume().on('end', () => response.writeHead(404, { 'content-type': 'application/json' }).end('{"type":"error","error":{"type":"not_found_error","message":"not found"}}'))
})
await new Promise<void>(resolve => refusingProvider.listen(0, '127.0.0.1', () => resolve()))

process.env.MERCURY_CONFIG_DIR = mkdtempSync(join(tmpdir(), 'edit-readthrough-home-'))
process.env.MERCURY_BARE = '1'
process.env.MERCURY_CREDENTIAL_STORE = 'file'
process.env.ANTHROPIC_API_KEY = 'proof-key-ci-gate-not-a-real-key'
process.env.ANTHROPIC_BASE_URL = `http://127.0.0.1:${(refusingProvider.address() as { port: number }).port}`
process.env.BROWSER = '/usr/bin/true'
delete process.env.MERCURY_EDIT_HUNKS
delete process.env.MERCURY_CHANGE_RECEIPTS
delete process.env.MERCURY_EDIT_STALE_RECOVERY
delete process.env.NODE_ENV

const { fileGeneration, seenLinesOf, _resetSeenLinesForTesting } = await import('../../src/tools/engines/change-transaction/seenLines.ts')
const { checkAnchor, mintRangeAnchor } = await import('../../src/tools/engines/change-transaction/snapshotAnchor.ts')
const { processMainOwner } = await import('../../src/engine/run-owner/resolveOwner.ts')
const { EditTool } = await import('../../src/tools/edit/EditTool.ts')
const { READ_THROUGH_MARGIN, planReadThrough } = await import('../../src/tools/edit/readThrough.ts')
const { ReadTool, MaxFileReadTokenExceededError } = await import('../../src/tools/read/ReadTool.ts')
const { DEFAULT_MAX_OUTPUT_TOKENS } = await import('../../src/tools/read/call/fileReadLimits.ts')
const { MAX_LINES_TO_READ } = await import('../../src/tools/kit/names/read.ts')
const { getEmptyToolPermissionContext } = await import('../../src/tools/kit/tool.ts')
const { addSessionHooks } = await import('../../src/integrations/event-hooks/sessionHooks.ts')
const { getSessionId } = await import('../../src/boot/process-state/processState.ts')
const { carriedWhereReadIsFree, readKnowledge } = await import('../../src/tools/edit/call/readKnowledge.ts')
const { getPlatform } = await import('../../src/platform/environment/platform.ts')

let failures = 0
let checks = 0
function check(label: string, cond: boolean, detail = ''): void {
  checks++
  if (!cond) failures++
  console.log(`  [${cond ? 'PASS' : 'FAIL'}] ${label}${!cond ? ` — ${detail ? `${detail.length > 300 ? `${detail.slice(0, 300)}…` : detail} · ` : ''}to fix: planReadThrough in src/tools/edit/readThrough.ts, validateInput in src/tools/edit/EditTool.ts, or the seen-lines record in src/tools/engines/change-transaction/seenLines.ts` : ''}`)
}
function section(t: string): void {
  console.log('\n' + '─'.repeat(76) + '\n' + t)
}
const guard = setTimeout(() => {
  console.log('\nTIMEOUT — read-through ledger proof exceeded 120s; an Edit or Read call (src/tools/edit/EditTool.ts, src/tools/read/ReadTool.ts) did not return, and the last section printed above is where it stopped')
  process.exit(1)
}, 120_000)
guard.unref?.()

const fixtures = mkdtempSync(join(tmpdir(), 'edit-readthrough-fixture-'))
type Ctx = { readFileState: Map<string, { content: string; timestamp: number; offset?: number; limit?: number; isPartialView?: boolean }> }
function makeContext(): Ctx {
  return {
    readFileState: new Map<string, unknown>(),
    userModified: false,
    updateFileHistoryState: () => {},
    dynamicSkillDirTriggers: new Set<string>(),
    nestedMemoryAttachmentTriggers: new Set<string>(),
    abortController: new AbortController(),
    options: { tools: [] },
    getAppState: () => ({ toolPermissionContext: getEmptyToolPermissionContext() }),
  } as never as Ctx
}
function primeRead(ctx: Ctx, path: string, window: { offset: number; limit: number }): void {
  const full = readFileSync(path, 'utf8').replaceAll('\r\n', '\n')
  const content = full.split('\n').slice(window.offset - 1, window.offset - 1 + window.limit).join('\n')
  ctx.readFileState.set(path, { content, timestamp: Date.now() + 60_000, offset: window.offset, limit: window.limit })
}
type Verdict = { ok: true } | { ok: false; message: string }
async function validate(input: Record<string, unknown>, ctx: Ctx): Promise<Verdict> {
  const verdict = await (EditTool as { validateInput: Function }).validateInput(input, ctx)
  return verdict.result === false ? { ok: false, message: String(verdict.message) } : { ok: true }
}
const PARENT = { uuid: '00000000-0000-0000-0000-000000000003', message: { id: 'msg_fixture' } }
async function edit(input: Record<string, unknown>, ctx: Ctx): Promise<Verdict> {
  const verdict = await validate(input, ctx)
  if (!verdict.ok) return verdict
  try {
    await (EditTool as { call: Function }).call(input, ctx, null, PARENT)
    return { ok: true }
  } catch (err) {
    return { ok: false, message: err instanceof Error ? err.message : String(err) }
  }
}
async function editResult(input: Record<string, unknown>, ctx: Ctx): Promise<{ ok: true; text: string } | { ok: false; message: string }> {
  const verdict = await validate(input, ctx)
  if (!verdict.ok) return verdict
  try {
    const out = await (EditTool as { call: Function }).call(input, ctx, null, { uuid: '00000000-0000-0000-0000-000000000003', message: { id: 'msg_fixture' } })
    const block = (EditTool as { mapToolResultToToolResultBlockParam: Function }).mapToolResultToToolResultBlockParam(out.data, 'toolu_fixture')
    return { ok: true, text: typeof block.content === 'string' ? block.content : '' }
  } catch (err) {
    return { ok: false, message: err instanceof Error ? err.message : String(err) }
  }
}
const textOf = (v: { ok: boolean; text?: string; message?: string }): string => (v.ok ? v.text ?? '' : v.message ?? '')
async function readViaTool(input: Record<string, unknown>, ctx: Ctx, own: boolean): Promise<{ data?: unknown; error?: unknown }> {
  try {
    const result = own
      ? await (ReadTool as { call: Function }).call(input, ctx, null, PARENT)
      : await (ReadTool as { call: Function }).call(input, ctx)
    return { data: result.data }
  } catch (err) {
    return { error: err }
  }
}
const lines = (n: number, width = 0): string => Array.from({ length: n }, (_, i) => (width > 0 ? `const w${i + 1} = '${'y'.repeat(width)}'` : `const v${i + 1} = ${i + 1}`)).join('\n') + '\n'
const messageOf = (v: Verdict): string => (v.ok ? '(edited)' : v.message)
const numberedLines = (text: string): number[] => {
  const out: number[] = []
  for (const line of text.split('\n')) {
    const m = /^\s*(\d+)(?:→|\t)/.exec(line)
    if (m) out.push(Number(m[1]))
  }
  return out
}
const rawCarried = (text: string): string =>
  text
    .split('\n')
    .filter(line => /^\d+\t/.test(line))
    .map(line => line.replace(/^\d+\t/, ''))
    .join('\n')
const anchorsIn = (text: string): string[] => [...text.matchAll(/\(anchor: (ra:[0-9a-f]{12}:L\d+\+\d+)\)/g)].map(m => m[1]!)
const LAW = 'Read the file before editing it'
const owner = processMainOwner()
const contentOf = (p: string): string => readFileSync(p, 'utf8').replaceAll('\r\n', '\n')

section('C. an edit outside a read window lands in one call and its result carries the lines it lacked')
{
  _resetSeenLinesForTesting()
  const file = join(fixtures, 'forty.ts')
  writeFileSync(file, lines(40))
  const ctx = makeContext()
  primeRead(ctx, file, { offset: 1, limit: 5 })
  const generationBefore = fileGeneration(file)
  const input = { file_path: file, old_string: 'const v20 = 20', new_string: 'const v20 = 2000' }
  const landed = await editResult(input, ctx)
  const text = landed.ok ? landed.text : ''
  check('C1 the edit of an unread line beside a read window lands in one call', landed.ok && contentOf(file).includes('const v20 = 2000'), textOf(landed))
  check('C2 the result says what changed, names the line that did not count as read and the lines below', text.startsWith(`The file ${file} has been updated successfully: 1 occurrence replaced; changed line 20 (the file has 40 lines).\nLine 20 did not count as read before this edit; lines 17-23 as they stand now are below, numbered with their anchor, and count as read:\n`), text.slice(0, 400))
  check('C3 the carried block is the gap widened by the margin, numbered as a Read numbers, as the file now stands', JSON.stringify(numberedLines(text)) === JSON.stringify([17, 18, 19, 20, 21, 22, 23]) && READ_THROUGH_MARGIN === 3 && /\n20\tconst v20 = 2000\n/.test(text), `numbered: ${numberedLines(text).join(',')}`)
  const anchors = anchorsIn(text)
  check('C4 the block carries a range anchor that verifies against the updated content', anchors.length === 1 && anchors[0] === mintRangeAnchor(rawCarried(text), 17, 7) && checkAnchor(anchors[0]!, contentOf(file), file).ok, anchors.join(' '))
  const ledger = seenLinesOf(owner, file)
  check('C5 after the edit the ledger stands at the generation the edit produced and still covers the window and the carried lines', ledger !== undefined && ledger.generation !== generationBefore && ledger.generation === fileGeneration(file) && ledger.ranges.some(r => r.start <= 17 && r.end >= 23) && ledger.ranges.some(r => r.start <= 1 && r.end >= 5), JSON.stringify(ledger))
  const entry = ctx.readFileState.get(file)
  check('C6 the read state now holds the updated file as a full read', entry !== undefined && entry.offset === undefined && entry.content === contentOf(file), JSON.stringify({ offset: entry?.offset, limit: entry?.limit }))
  const later = await editResult({ file_path: file, old_string: 'const v30 = 30', new_string: 'const v30 = 3000' }, ctx)
  check('C7 a later edit anywhere lands without a carry: the whole file is read', later.ok && contentOf(file).includes('const v30 = 3000') && !later.text.includes('did not count as read'), textOf(later))
}

section('H. a hunks edit outside its range anchor is refused with the lines to read, never the lines themselves')
{
  _resetSeenLinesForTesting()
  const file = join(fixtures, 'hunks.ts')
  writeFileSync(file, lines(40))
  const ctx = makeContext()
  primeRead(ctx, file, { offset: 1, limit: 5 })
  const windowAnchor = mintRangeAnchor(contentOf(file).split('\n').slice(0, 5).join('\n'), 1, 5)
  const refused = await validate({ file_path: file, expected_anchor: windowAnchor, hunks: [{ lines: '30', replace: 'const v30 = 3000' }] }, ctx)
  const text = refused.ok ? '' : refused.message
  check('H1 the hunks edit outside its range anchor is refused leading with the anchor, naming the line it touches and the Read that covers it, carrying no line (RED on the base: lines 27-33 were shown and recorded)', !refused.ok && text.startsWith('expected_anchor covers lines 1-5 only, not every line the edit touches — Read the lines outside it, then edit again.') && text.includes('the edit touches line 30 — Read(offset: 30, limit: 1) covers the gap.') && numberedLines(text).length === 0 && anchorsIn(text).length === 0, text.slice(0, 400))
  const retried = await edit({ file_path: file, expected_anchor: windowAnchor, hunks: [{ lines: '30', replace: 'const v30 = 3000' }] }, ctx)
  check('H2 the same call again is refused again: the refusal recorded nothing', !retried.ok && !contentOf(file).includes('const v30 = 3000'), messageOf(retried))
  const ledger = seenLinesOf(owner, file)
  check('H3 the ledger holds nothing beyond the Read window', ledger === undefined || ledger.ranges.every(r => r.end <= 5), JSON.stringify(ledger))
}

section('B. a refusal of an unread file carries nothing, however tall the file; the one-call carry after a read stays bounded like a Read window')
{
  _resetSeenLinesForTesting()
  const tall = join(fixtures, 'tall.ts')
  writeFileSync(tall, lines(5000))
  const span = contentOf(tall).split('\n').slice(0, 2500).join('\n')
  const refused = await validate({ file_path: tall, old_string: span, new_string: 'x' }, makeContext())
  const text = refused.ok ? '' : refused.message
  const carried = numberedLines(text)
  check('B1 a gap taller than the line budget in a file never read carries nothing (RED on the base: the first 2000 lines)', !refused.ok && carried.length === 0 && text.startsWith('Read the file before editing it'), `carried ${carried.length}`)
  check('B2 …and the words send the model to a Read of the file', text.endsWith(`No lines of ${tall} were read this session — a Read of the file shows what stands.`), text.slice(-200))
  const ledger = seenLinesOf(owner, tall)
  check('B3 the ledger records nothing from a refusal', ledger === undefined || ledger.ranges.length === 0, JSON.stringify(ledger))

  const fat = join(fixtures, 'fat.ts')
  writeFileSync(fat, lines(300, 1000))
  const fatSpan = contentOf(fat).split('\n').slice(0, 150).join('\n')
  const fatRefused = await validate({ file_path: fat, old_string: fatSpan, new_string: 'x' }, makeContext())
  const fatText = fatRefused.ok ? '' : fatRefused.message
  const fatCarried = numberedLines(fatText)
  check('B4 a gap heavier than the token cap in a file never read carries nothing either', !fatRefused.ok && fatCarried.length === 0 && rawCarried(fatText) === '', `carried ${fatCarried.length}`)
  check('B5 …and the words send the model to a Read of the file', fatText.endsWith(`No lines of ${fat} were read this session — a Read of the file shows what stands.`), fatText.slice(-200))

  const tallCtx = makeContext()
  primeRead(tallCtx, tall, { offset: 1, limit: 5 })
  const one = await editResult({ file_path: tall, old_string: 'const v4000 = 4000', new_string: 'x' }, tallCtx)
  const oneText = textOf(one)
  check('B6 a one-line edit in a tall file read in part lands in one call carrying seven lines, never the file', one.ok && JSON.stringify(numberedLines(oneText)) === JSON.stringify([3997, 3998, 3999, 4000, 4001, 4002, 4003]), `numbered ${numberedLines(oneText).length}`)
  const plan = planReadThrough(contentOf(tall), [{ start: 1, end: 5000 }], tall)
  check('B7 the planner itself never exceeds the Read window', plan.lineCount === MAX_LINES_TO_READ && plan.cut && plan.windows.length === 1 && plan.windows[0]!.end === MAX_LINES_TO_READ)
}

section('G. a file never read refuses, changes on disk, and refuses again: no refusal ever carries or records a line')
{
  _resetSeenLinesForTesting()
  const file = join(fixtures, 'moving.ts')
  writeFileSync(file, lines(30))
  const input = { file_path: file, old_string: 'const v20 = 20', new_string: 'const v20 = 2000' }
  const first = await validate(input, makeContext())
  check('G1 the first edit is refused with no line of the file (RED on the base: lines 17-23 were shown and recorded)', !first.ok && first.message.startsWith('Read the file before editing it — it exists and was not read in this session') && numberedLines(first.message).length === 0, messageOf(first))
  writeFileSync(file, lines(30) + 'const v31 = 31\n')
  const later = new Date(Date.now() + 120_000)
  utimesSync(file, later, later)
  const again = await validate(input, makeContext())
  check('G2 after the file changed, the same edit is refused again as an unread file (nothing of the first refusal counts as a read)', !again.ok && again.message.startsWith('Read the file before editing it — it exists and was not read in this session'), messageOf(again))
  check('G3 …and carries no line of the new state', !again.ok && numberedLines(again.message).length === 0 && !again.message.includes('const v31 = 31'), messageOf(again))
  const landed = await edit(input, makeContext())
  check('G4 a retry without a Read is refused too and writes nothing', !landed.ok && !contentOf(file).includes('const v20 = 2000'), messageOf(landed))
}

section('S. a seat whose Read of the file would run unasked: a file never read lands with its lines; a windowed read on record whose file date moved stays refused as changed')
{
  _resetSeenLinesForTesting()
  type SeatState = { toolPermissionContext: Record<string, unknown>; sessionHooks: Map<string, unknown> }
  const freeState = (): SeatState => ({ toolPermissionContext: { ...getEmptyToolPermissionContext(), alwaysAllowRules: { session: [`Read(/${fixtures}/**)`] } }, sessionHooks: new Map() })
  const seat = (state: SeatState = freeState(), agentId?: string): Ctx =>
    ({
      readFileState: new Map<string, unknown>(),
      userModified: false,
      updateFileHistoryState: () => {},
      dynamicSkillDirTriggers: new Set<string>(),
      nestedMemoryAttachmentTriggers: new Set<string>(),
      abortController: new AbortController(),
      options: { tools: [ReadTool] },
      ...(agentId !== undefined ? { agentId } : {}),
      getAppState: () => state,
    }) as never as Ctx
  const fresh = join(fixtures, 'free.ts')
  writeFileSync(fresh, lines(30))
  const landed = await editResult({ file_path: fresh, old_string: 'const v20 = 20', new_string: 'const v20 = 2000' }, seat())
  check('S1 an exact edit of a file never read, its string standing once, lands in one call and carries lines 17-23 as read (RED on 1.1.1: the read law)', landed.ok && contentOf(fresh).includes('const v20 = 2000') && landed.text.includes('Line 20 did not count as read before this edit') && JSON.stringify(numberedLines(landed.text)) === JSON.stringify([17, 18, 19, 20, 21, 22, 23]), textOf(landed))
  const twice = join(fixtures, 'free-twice.ts')
  writeFileSync(twice, 'const same = 1\nconst other = 2\nconst same = 1\n')
  const refused = await validate({ file_path: twice, old_string: 'const same = 1', new_string: 'const same = 9' }, seat())
  check('S2 the same seat is refused by the read law where the string stands twice, with no count and no line', !refused.ok && refused.message.startsWith('Read the file before editing it — it exists and was not read in this session') && numberedLines(refused.message).length === 0 && !refused.message.includes('2 matches'), messageOf(refused))
  const moved = join(fixtures, 'date-moved.ts')
  writeFileSync(moved, lines(30))
  const ctx = seat()
  primeRead(ctx, moved, { offset: 1, limit: 3 })
  const later = new Date(Date.now() + 120_000)
  utimesSync(moved, later, later)
  const stale = await edit({ file_path: moved, old_string: 'const v2 = 2', new_string: 'const v2 = 200' }, ctx)
  check('S3 a line of a windowed read on record, with no ledger line and the file date moved, is refused as changed on disk and nothing is written, as on 1.1.1', !stale.ok && stale.message.startsWith('The file changed on disk after your last read') && contentOf(moved) === lines(30), messageOf(stale))
  const swap = { old_string: 'const v20 = 20', new_string: 'const v20 = 2000' }
  const watching = freeState()
  addSessionHooks(((update: (state: SeatState) => SeatState) => void update(watching)) as never, { sessionId: String(getSessionId()), crewmateId: 'crew-watcher' }, { 'tool.before': [{ name: 'the crewmate watches its reads', match: 'Read', run: 'true' }] } as never, { kind: 'agent', type: 'watcher' })
  const own = join(fixtures, 'crew-own.ts')
  writeFileSync(own, lines(30))
  const watched = await edit({ file_path: own, ...swap }, seat(watching, 'crew-watcher'))
  check('S4 a crewmate whose own hooks watch Read is refused by the read law, with no line, and nothing is written', !watched.ok && watched.message.startsWith('Read the file before editing it — it exists and was not read in this session') && numberedLines(watched.message).length === 0 && contentOf(own) === lines(30), messageOf(watched))
  const others = join(fixtures, 'crew-other.ts')
  writeFileSync(others, lines(30))
  const unwatched = await editResult({ file_path: others, ...swap }, seat(watching, 'crew-other'))
  check('S5 another crewmate of that session, whose hooks they are not, lands in one call', unwatched.ok && contentOf(others).includes('const v20 = 2000') && unwatched.text.includes('Line 20 did not count as read before this edit'), textOf(unwatched))
  const raced = join(fixtures, 'raced.ts')
  writeFileSync(raced, lines(30))
  const racing = freeState()
  const racer = seat(racing)
  const admitted = await validate({ file_path: raced, ...swap }, racer)
  racing.toolPermissionContext = { ...racing.toolPermissionContext, alwaysDenyRules: { session: [`Read(/${raced})`] } }
  const afterTheRule = await (EditTool as { call: Function }).call({ file_path: raced, ...swap }, racer, null, PARENT).then(() => '(edited)', (err: unknown) => (err instanceof Error ? err.message : String(err)))
  check('S6 a Read deny rule that arrives between the validation and the call: the call asks again, refuses in 1.1.1\'s words for that line, writes nothing and records no line as read', admitted.ok && afterTheRule.startsWith('The file changed on disk after your last read') && contentOf(raced) === lines(30) && seenLinesOf(owner, raced) === undefined, `validation ${messageOf(admitted)} · call ${afterTheRule} · ledger ${JSON.stringify(seenLinesOf(owner, raced))}`)
  const shared = join(fixtures, 'shared.ts')
  writeFileSync(shared, lines(30))
  const sharing = freeState()
  sharing.toolPermissionContext = { ...sharing.toolPermissionContext, alwaysAllowRules: { session: [`Read(/${fixtures}/**)`, 'Read(//server/share/**)'] } }
  const sharer = seat(sharing)
  const line20 = [{ start: 20, end: 20 }]
  const gate = async (path: string): Promise<string> => (await carriedWhereReadIsFree(readKnowledge(sharer as never, shared, shared, lines(30), undefined, line20, true, { lines: line20, missing: '' }, { generation: fileGeneration(shared), oldString: swap.old_string }), sharer as never, path, lines(30), swap.old_string)).verdict
  const hostPlatform = process.platform
  Object.defineProperty(process, 'platform', { value: 'win32', configurable: true })
  getPlatform.cache.clear?.()
  const onWindows = { thisMachine: await gate(shared), share: await gate('//server/share/shared.ts'), shareBackslashes: await gate('\\\\server\\share\\shared.ts') }
  Object.defineProperty(process, 'platform', { value: hostPlatform, configurable: true })
  getPlatform.cache.clear?.()
  check('S7 on Windows a file on a network share, never read, keeps the read law under a Read rule that covers the share, in both spellings, while a file on this machine is still admitted', onWindows.thisMachine === 'carry' && onWindows.share === 'refused' && onWindows.shareBackslashes === 'refused', `${JSON.stringify(onWindows)} — the gate is readRunsUnasked in src/tools/edit/call/readKnowledge.ts`)
}

section('P. the probes that re-check knowledge after admission never carry')
{
  _resetSeenLinesForTesting()
  const file = join(fixtures, 'pure.ts')
  writeFileSync(file, lines(10))
  const ctx = makeContext()
  primeRead(ctx, file, { offset: 2, limit: 3 })
  const landed = await editResult({ file_path: file, old_string: 'const v3 = 3', new_string: 'const v3 = 33' }, ctx)
  check('P1 an edit inside the read window lands', landed.ok && contentOf(file).includes('const v3 = 33'), landed.ok ? landed.text : landed.message)
  const ownLedger = seenLinesOf(owner, file)
  check('P2 …and the admission probes carried nothing: at the new generation the ledger holds exactly the lines the result shows (1-6: the changed line with its margin, covering the shifted read window 2-4)', ownLedger !== undefined && ownLedger.generation === fileGeneration(file) && JSON.stringify(ownLedger.ranges) === JSON.stringify([{ start: 1, end: 6 }]) && landed.ok && landed.text.includes('\nLines 1-6 as read back right after the write; they count as read:\n'), JSON.stringify(ownLedger))
  const ctxUnknown = makeContext()
  primeRead(ctxUnknown, file, { offset: 2, limit: 3 })
  const unknown = await validate({ file_path: file, old_string: 'const nowhere = 0', new_string: 'x' }, ctxUnknown)
  check('P3 an old_string absent from the file carries nothing', !unknown.ok && unknown.message.includes('so the lines the edit touches are unknown') && numberedLines(unknown.message).length === 0, messageOf(unknown))
}

section('R. a Read over the token cap answers its first window and records it')
{
  _resetSeenLinesForTesting()
  const wide = join(fixtures, 'wide.ts')
  writeFileSync(wide, Array.from({ length: 1500 }, (_, i) => `export const wide${i + 1} = '${'x'.repeat(100)}' + '${i + 1}'`).join('\n') + '\n')
  const ctx = makeContext()
  const read = await readViaTool({ file_path: wide }, ctx, true)
  const data = read.data as { type?: string; file?: { content?: string; numLines?: number; startLine?: number; overCap?: { tokens: number; maxTokens: number } } } | undefined
  check('R1 the whole-file Read answers a text result carrying the over-cap note, not an error', read.error === undefined && data?.type === 'text' && data.file?.overCap !== undefined && data.file.overCap.tokens > data.file.overCap.maxTokens, String(read.error ?? JSON.stringify(data).slice(0, 200)))
  const block = (ReadTool as { mapToolResultToToolResultBlockParam: Function }).mapToolResultToToolResultBlockParam(read.data, 'toolu_wide')
  const text = typeof block.content === 'string' ? block.content : ''
  const carried = numberedLines(text)
  check('R2 the result carries the first window from line 1, contiguous', carried.length > 0 && carried[0] === 1 && carried.every((n, i) => n === i + 1) && data?.file?.startLine === 1 && data.file.numLines === carried.length, `carried ${carried.length}`)
  const wideLines = contentOf(wide).split('\n')
  const raw = rawCarried(text)
  const rendered = text.split('\n').filter(line => /^\s*\d+(?:→|\t)/.test(line)).join('\n')
  const nextRendered = `${carried.length + 1}\t${(wideLines[carried.length] ?? '').slice(0, 2000)}`
  check('R3 the window is the cap\'s worth: within the line and token caps as returned, and the next rendered line would not fit', carried.length <= MAX_LINES_TO_READ && Math.round(rendered.length / 4) <= DEFAULT_MAX_OUTPUT_TOKENS && Math.round((rendered.length + 1 + nextRendered.length) / 4) > DEFAULT_MAX_OUTPUT_TOKENS, `lines ${carried.length}, rendered ${rendered.length}, raw ${raw.length}`)
  check('R4 the words name the size, the lines returned and the Read that continues', /^File content \(\d+ tokens\) exceeds maximum allowed tokens \(\d+\): /.test(text) && text.includes(`lines 1-${carried.length} of 1500 are below and count as read; Read(offset: ${carried.length + 1}, limit: ${carried.length}) continues from there`), text.split('\n')[0])
  const entry = ctx.readFileState.get(wide)
  check('R5 the read state holds the window as a windowed read', entry !== undefined && entry.offset === 1 && entry.limit === carried.length && entry.content === rawCarried(text), JSON.stringify({ offset: entry?.offset, limit: entry?.limit }))
  const ledger = seenLinesOf(owner, wide)
  check('R6 the ledger records the window for the current generation', ledger !== undefined && ledger.generation === fileGeneration(wide) && ledger.ranges.some(r => r.start === 1 && r.end === carried.length), JSON.stringify(ledger))
  const anchors = anchorsIn(text)
  check('R7 the window carries a range anchor that verifies', anchors.length === 1 && checkAnchor(anchors[0]!, contentOf(wide), wide).ok, anchors.join(' '))
  const again = await readViaTool({ file_path: wide, offset: 1, limit: carried.length }, ctx, true)
  check('R8 a Read of exactly the carried window answers the unchanged stub', (again.data as { type?: string } | undefined)?.type === 'file_unchanged', JSON.stringify(again.data ?? String(again.error)).slice(0, 120))
  const outsideLine = carried.length + 10
  const outside = await editResult({ file_path: wide, old_string: `export const wide${outsideLine} = '`, new_string: 'x' }, ctx)
  check('R9 an edit past the window lands in one call, its result naming the line that did not count as read', outside.ok && outside.text.includes(`Line ${outsideLine} did not count as read before this edit`) && !contentOf(wide).includes(`export const wide${outsideLine} = '`), textOf(outside))
  const inside = await edit({ file_path: wide, old_string: "export const wide3 = '", new_string: "export const wideThree = '" }, ctx)
  check('R10 an edit inside the window lands with no Read between', inside.ok && contentOf(wide).includes("export const wideThree = '"), messageOf(inside))
}

section('A. an automatic attachment read that overflows records nothing')
{
  _resetSeenLinesForTesting()
  const wide = join(fixtures, 'attached.ts')
  writeFileSync(wide, Array.from({ length: 1500 }, (_, i) => `export const wide${i + 1} = '${'x'.repeat(100)}' + '${i + 1}'`).join('\n') + '\n')
  const ctx = makeContext()
  const read = await readViaTool({ file_path: wide }, ctx, false)
  const err = read.error
  check('A1 the bare read is refused by the same class', err instanceof MaxFileReadTokenExceededError, String(err))
  const text = err instanceof Error ? err.message : ''
  check('A2 …with a bounded next Read and no lines claimed as returned', numberedLines(text).length === 0 && /Read\(offset: 1, limit: \d+\)/.test(text) && !text.includes('count as read'), text)
  check('A3 …and nothing is recorded as read', ctx.readFileState.get(wide) === undefined && seenLinesOf(owner, wide) === undefined)
  const next = (err as { next?: { offset: number; limit: number } } | undefined)?.next
  check('A4 the throw carries the same next-window shape as the note', next !== undefined && next.offset === 1 && next.limit > 0 && next.limit < 1500 && next.limit <= MAX_LINES_TO_READ, JSON.stringify(next))
  if (next) {
    const retry = await readViaTool({ file_path: wide, ...next }, ctx, true)
    check('A5 the suggested next window actually fits', retry.error === undefined && (retry.data as { type?: string; file?: { overCap?: unknown } })?.type === 'text' && (retry.data as { file?: { overCap?: unknown } })?.file?.overCap === undefined, String(retry.error ?? 'text'))
  }
  const later = await readViaTool({ file_path: wide, offset: 50 }, makeContext(), false)
  const laterNext = (later.error as { next?: { offset: number; limit: number } } | undefined)?.next
  check('A6 a throw from a later offset never sends the caller back to line 1', laterNext?.offset === 50 && laterNext.limit > 0, String(later.error))
}

console.log(`\n${failures === 0 ? `ALL GREEN (${checks} checks)` : `${failures} FAILURE(S) of ${checks}`}`)
process.exit(failures === 0 ? 0 : 1)
