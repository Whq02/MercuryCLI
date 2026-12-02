#!/usr/bin/env bun
import { join } from 'node:path'

;(globalThis as Record<string, unknown>).MACRO = { VERSION: '1.0.0' }

let failures = 0
let checks = 0
let fixHint = ''
const check = (label: string, ok: boolean, detail = ''): void => {
  checks++
  if (!ok) failures++
  console.log(`  [${ok ? 'PASS' : 'FAIL'}] ${label}${!ok && (detail || fixHint) ? ` — ${detail}${fixHint ? `${detail ? ' | ' : ''}${fixHint}` : ''}` : ''}`)
}
const section = (t: string, hint = ''): void => {
  fixHint = hint
  console.log('\n' + '─'.repeat(76) + '\n' + t + '\n' + '─'.repeat(76))
}

const { deriveCrewmateLifecycle, IDLE_TTL_MS } = await import(
  '../../src/crew/agent-results/lifecycle.ts'
)

const NOW = 1_000_000_000

section('§A the derivation truth-table', 'to fix: deriveAgentLifecycle or IDLE_TTL_MS in src/crew/agent-results/lifecycle.ts')
{
  const running = deriveCrewmateLifecycle({ taskStatus: 'running', transcriptExists: true, now: NOW })
  check('running: not revivable, messages queue', running.state === 'running' && !running.revivable && running.basis.includes('queue'))
  const pending = deriveCrewmateLifecycle({ taskStatus: 'pending', transcriptExists: false, now: NOW })
  check('pending counts as running', pending.state === 'running')
  const idle = deriveCrewmateLifecycle({ taskStatus: 'completed', finishedAtMs: NOW - IDLE_TTL_MS + 1000, transcriptExists: true, now: NOW })
  check('completed within the TTL: idle, revivable WARM', idle.state === 'idle' && idle.revivable && idle.basis.includes('warm'))
  const parked = deriveCrewmateLifecycle({ taskStatus: 'completed', finishedAtMs: NOW - IDLE_TTL_MS - 1000, transcriptExists: true, now: NOW })
  check('completed past the TTL: parked, revivable COLD', parked.state === 'parked' && parked.revivable && parked.basis.includes('cold'))
  const diskOnly = deriveCrewmateLifecycle({ transcriptExists: true, now: NOW })
  check('registry row gone + transcript on disk: parked (a resumed session rediscovers it)', diskOnly.state === 'parked' && diskOnly.revivable)
  const nothing = deriveCrewmateLifecycle({ transcriptExists: false, now: NOW })
  check('no transcript anywhere: aborted, NOT revivable, honest basis', nothing.state === 'aborted' && !nothing.revivable && nothing.basis.includes('nothing to revive'))
}

section('§B the reconciliation — Mercury keeps aborted revivable', 'to fix: the killed and failed branches of deriveAgentLifecycle in src/crew/agent-results/lifecycle.ts')
{
  const killed = deriveCrewmateLifecycle({ taskStatus: 'killed', transcriptExists: true, now: NOW })
  check('killed + transcript: aborted AND revivable (the documented divergence)', killed.state === 'aborted' && killed.revivable && killed.basis.includes('revives'))
  const failedNoTranscript = deriveCrewmateLifecycle({ taskStatus: 'failed', transcriptExists: false, now: NOW })
  check('failed without a transcript: aborted, not revivable', failedNoTranscript.state === 'aborted' && !failedNoTranscript.revivable)
}


section('§E the transcript\'s own end — one fact for every verb once the registry row is gone', 'to fix: the end derivation in readAgentTranscript and transcriptEndWords in src/crew/crewmates/crewmateTranscriptReader.ts')
{
  const { mkdtempSync, writeFileSync, rmSync } = await import('node:fs')
  const { tmpdir } = await import('node:os')
  const { readCrewmateTranscript, transcriptEndWords } = await import('../../src/crew/crewmates/crewmateTranscriptReader.ts')
  const { INTERRUPT_MESSAGE, turnCutLine } = await import('../../src/engine/message-shapes/rejectionText.ts')
  const dir = mkdtempSync(join(tmpdir(), 'lifecycle-end-'))
  const { entryToRecord } = await import('../../src/sessions/fabric/entryCodec.ts')
  const { ordinalOf } = await import('../../src/sessions/fabric/ordinal.ts')
  let seq = 0
  const recordWriter = { sessionId: 'lifecycle-proof' as never, nextOrdinal: () => ordinalOf(++seq), observedAt: '2026-06-19T12:00:00.000Z', source: { channel: 'sdk' } as const }
  const row = (type: 'user' | 'assistant', content: unknown, extra: Record<string, unknown> = {}): string =>
    JSON.stringify(entryToRecord({ type, uuid: `00000000-0000-4000-8000-${String(seq + 1).padStart(12, '0')}`, timestamp: new Date(1_700_000_000_000 + (seq + 1) * 1000).toISOString(), message: { role: type, content }, ...extra } as never, recordWriter as never))
  const prompt = row('user', 'plant the foliage')
  const call = (id: string): string => row('assistant', [{ type: 'tool_use', id, name: 'Read', input: { file_path: '/tmp/notes.md' } }])
  const result = (id: string): string => row('user', [{ type: 'tool_result', tool_use_id: id, content: 'the notes' }])
  const endOf = async (name: string, rows: string[]): Promise<{ kind: string; words: string } | undefined> => {
    const file = join(dir, `${name}.jsonl`)
    writeFileSync(file, rows.join('\n') + '\n')
    return (await readCrewmateTranscript(file))?.end
  }
  const completed = await endOf('completed', [prompt, call('t1'), result('t1'), row('assistant', [{ type: 'text', text: 'the foliage is planted' }])])
  check('a final reply with nothing open: completed', completed?.kind === 'completed' && completed.words === 'completed', JSON.stringify(completed))
  const failed = await endOf('failed', [prompt, row('assistant', [{ type: 'text', text: 'half done' }]), row('assistant', [{ type: 'text', text: 'API Error: OpenAI stream fault after partial content (read-failed) — terminated' }], { isApiErrorMessage: true })])
  check('a provider-error tail: failed', failed?.kind === 'failed' && failed.words === 'failed', JSON.stringify(failed))
  const stopped = await endOf('stopped', [prompt, call('t2'), result('t2'), row('user', [{ type: 'text', text: INTERRUPT_MESSAGE }])])
  check("the operator's interruption row: stopped", stopped?.kind === 'stopped' && stopped.words === 'stopped', JSON.stringify(stopped))
  const timedOut = await endOf('timed-out', [prompt, row('assistant', [{ type: 'text', text: 'half done' }]), row('user', [{ type: 'text', text: turnCutLine({ kind: 'idle-timeout' }, false) }])])
  check('a typed cut row names its reason: cut off by a no-progress timeout', timedOut?.kind === 'cut' && timedOut.words === 'cut off by a no-progress timeout (the provider went quiet)', JSON.stringify(timedOut))
  const open = await endOf('open', [prompt, call('t3'), result('t3'), call('t4')])
  check('a call never answered: cut off mid-turn', open?.kind === 'cut' && open.words === 'cut off mid-turn', JSON.stringify(open))
  const promptOnly = await endOf('prompt-only', [prompt])
  check('a prompt never replied to: cut off mid-turn', promptOnly?.kind === 'cut' && promptOnly.words === 'cut off mid-turn', JSON.stringify(promptOnly))
  const resumed = await endOf('resumed', [prompt, row('user', [{ type: 'text', text: INTERRUPT_MESSAGE }]), row('user', 'carry on'), row('assistant', [{ type: 'text', text: 'done after the resume' }])])
  check('a resumed transcript ends on its newest row (completed after the stop)', resumed?.kind === 'completed', JSON.stringify(resumed))
  const viewOf = async (name: string, rows: string[]): Promise<{ end: { kind: string; words: string }; finalText?: string } | undefined> => {
    const file = join(dir, `${name}.jsonl`)
    writeFileSync(file, rows.join('\n') + '\n')
    return await readCrewmateTranscript(file)
  }
  const said = (messageId: string, content: unknown): string =>
    JSON.stringify(entryToRecord({ type: 'assistant', uuid: `00000000-0000-4000-8000-${String(seq + 1).padStart(12, '0')}`, timestamp: new Date(1_700_000_000_000 + (seq + 1) * 1000).toISOString(), message: { role: 'assistant', id: messageId, content } } as never, recordWriter as never))
  const yielded = (messageId: string, id: string, input: Record<string, unknown>): string => said(messageId, [{ type: 'tool_use', id, name: 'StructuredOutput', input }])
  const refusedResult = (id: string): string => row('user', [{ type: 'tool_result', tool_use_id: id, is_error: true, content: 'Output does not match the required schema: /summary: must have required property' }])
  const outcome = { outcome: 'done', summary: 'the outcome says the foliage is planted', findings: [], unresolved: [], checks: [], recommendedNextAction: '' }
  const YIELD_HINT = 'to fix: an accepted StructuredOutput result as the last turn row ends a completed run in readCrewmateTranscript (src/crew/crewmates/crewmateTranscriptReader.ts), with the words beside the call, or a built-in outcome\'s summary, as its final text'
  const settled = await viewOf('settled', [prompt, said('m1', [{ type: 'text', text: 'the foliage is planted, here is where' }]), yielded('m1', 'y1', outcome), result('y1')])
  check('a helper that settled on its accepted StructuredOutput call: completed, its words are the final text', settled?.end.kind === 'completed' && settled.finalText === 'the foliage is planted, here is where', `${JSON.stringify(settled?.end)} final=${JSON.stringify(settled?.finalText)} — ${YIELD_HINT}`)
  const summaryOnly = await viewOf('summary-only', [prompt, yielded('m2', 'y2', outcome), result('y2')])
  check('settled with no words beside the call: completed, the outcome\'s summary is the final text', summaryOnly?.end.kind === 'completed' && summaryOnly.finalText === outcome.summary, `${JSON.stringify(summaryOnly?.end)} final=${JSON.stringify(summaryOnly?.finalText)} — ${YIELD_HINT}`)
  const silent = await viewOf('silent', [prompt, yielded('m3', 'y3', { answer: 'no words and no summary' }), result('y3')])
  check('an accepted call with neither words nor a summary still owes its closing reply: cut off mid-turn', silent?.end.kind === 'cut' && silent.end.words === 'cut off mid-turn', `${JSON.stringify(silent?.end)} — ${YIELD_HINT}`)
  const refusedYield = await viewOf('refused-yield', [prompt, said('m4', [{ type: 'text', text: 'here is my answer' }]), yielded('m4', 'y4', { outcome: 'done' }), refusedResult('y4')])
  check('a call the schema refused settles nothing: cut off mid-turn', refusedYield?.end.kind === 'cut' && refusedYield.end.words === 'cut off mid-turn', `${JSON.stringify(refusedYield?.end)} — ${YIELD_HINT}`)
  const beside = await viewOf('beside', [prompt, said('m5', [{ type: 'text', text: 'two calls in one response' }]), said('m5', [{ type: 'tool_use', id: 'r5', name: 'Read', input: { file_path: '/tmp/notes.md' } }]), yielded('m5', 'y5', outcome), result('r5'), result('y5')])
  check('another tool call beside the accepted one settles nothing: cut off mid-turn', beside?.end.kind === 'cut' && beside.end.words === 'cut off mid-turn', `${JSON.stringify(beside?.end)} — ${YIELD_HINT}`)
  const repaired = await viewOf('repaired', [prompt, said('m6', [{ type: 'text', text: 'the report written before the ask' }]), row('user', 'StructuredOutput repair 1 of 2: your reply ended without a StructuredOutput call. Call StructuredOutput now with the result of the work above. Your report stands as written; do not repeat it.', { isMeta: true }), said('m7', [{ type: 'text', text: 'calling it now' }]), yielded('m7', 'y7', { answer: 'given on the repair turn' }), result('y7')])
  check('a call accepted on a repair turn: completed, and the report written before the ask stays the final text', repaired?.end.kind === 'completed' && repaired.finalText === 'the report written before the ask', `${JSON.stringify(repaired?.end)} final=${JSON.stringify(repaired?.finalText)} — ${YIELD_HINT}`)
  const continued = await viewOf('continued', [prompt, said('m8', [{ type: 'text', text: 'first answer' }]), yielded('m8', 'y8', outcome), result('y8'), row('user', 'one more thing')])
  check('a settled helper given a new message is open again until it answers: cut off mid-turn', continued?.end.kind === 'cut' && continued.end.words === 'cut off mid-turn', `${JSON.stringify(continued?.end)} — ${YIELD_HINT}`)
  const saidBy = (model: string, messageId: string, content: unknown, extra: Record<string, unknown> = {}): string =>
    JSON.stringify(entryToRecord({ type: 'assistant', uuid: `00000000-0000-4000-8000-${String(seq + 1).padStart(12, '0')}`, timestamp: new Date(1_700_000_000_000 + (seq + 1) * 1000).toISOString(), message: { role: 'assistant', id: messageId, model, content }, ...extra } as never, recordWriter as never))
  const attached = (attachment: Record<string, unknown>): string =>
    JSON.stringify(entryToRecord({ type: 'attachment', uuid: `00000000-0000-4000-8000-${String(seq + 1).padStart(12, '0')}`, timestamp: new Date(1_700_000_000_000 + (seq + 1) * 1000).toISOString(), attachment } as never, recordWriter as never))
  const ONE_ANSWER = 'to fix: yieldWordsOf in src/crew/crewmates/crewmateTranscriptReader.ts reads the one answer yieldAnswerOf defines (src/tools/crewmate/structuredResult.ts): own words beside the call; with only commentary beside it, that text followed by the summary; with no text, the summary'
  const commentary = [{ type: 'text', text: 'the report, sent under the commentary label', phase: 'commentary' }]
  const commented = await viewOf('commented', [prompt, saidBy('gpt-5.2', 'm9', commentary), saidBy('gpt-5.2', 'm9', [{ type: 'tool_use', id: 'y9', name: 'StructuredOutput', input: outcome }]), result('y9')])
  check('a built-in call beside commentary alone: completed, the final text is that commentary followed by the summary', commented?.end.kind === 'completed' && commented.finalText === `the report, sent under the commentary label\n${outcome.summary}`, `${JSON.stringify(commented?.end)} final=${JSON.stringify(commented?.finalText)} — ${ONE_ANSWER}`)
  const commentedExplicit = await viewOf('commented-explicit', [prompt, saidBy('gpt-5.2', 'm10', commentary), saidBy('gpt-5.2', 'm10', [{ type: 'tool_use', id: 'y10', name: 'StructuredOutput', input: { answer: 'beside commentary alone' } }]), result('y10')])
  check('an explicit-schema call beside commentary alone still owes its closing reply: cut off mid-turn', commentedExplicit?.end.kind === 'cut' && commentedExplicit.end.words === 'cut off mid-turn', `${JSON.stringify(commentedExplicit?.end)} — the reader counts a text as the response's own words only when ownWordsOn says so for the model that answered (crewmateTranscriptReader.ts)`)
  const NOTE = '[openai] the model list is unavailable, so the dated pins decide what this model accepts.'
  const noted = await viewOf('noted', [prompt, saidBy('gpt-5.2', 'm11', [{ type: 'text', text: NOTE }], { roadNote: true }), saidBy('gpt-5.2', 'm11', [{ type: 'tool_use', id: 'y11', name: 'StructuredOutput', input: { answer: 'beside a road note alone' } }]), result('y11')])
  check('an explicit-schema call beside a road\'s note alone still owes its closing reply: cut off mid-turn', noted?.end.kind === 'cut' && noted.end.words === 'cut off mid-turn', `${JSON.stringify(noted?.end)} — the reader passes over a row marked roadNote when it gathers a response's words (crewmateTranscriptReader.ts)`)
  const notedBuiltIn = await viewOf('noted-built-in', [prompt, saidBy('gpt-5.2', 'm12', [{ type: 'text', text: NOTE }], { roadNote: true }), saidBy('gpt-5.2', 'm12', [{ type: 'tool_use', id: 'y12', name: 'StructuredOutput', input: outcome }]), result('y12')])
  check('a built-in call beside a road\'s note alone: completed, the summary is the final text and the note is not', notedBuiltIn?.end.kind === 'completed' && notedBuiltIn.finalText === outcome.summary, `${JSON.stringify(notedBuiltIn?.end)} final=${JSON.stringify(notedBuiltIn?.finalText)} — ${ONE_ANSWER}`)
  const REPAIR_ASK = row('user', 'StructuredOutput repair 1 of 2: your reply ended without a StructuredOutput call. Call StructuredOutput now with the result of the work above. Your report stands as written; do not repeat it.', { isMeta: true })
  const REPAIR_END = 'to fix: readCrewmateTranscript (src/crew/crewmates/crewmateTranscriptReader.ts) steps every row through repairTurnAfter (src/tools/crewmate/structuredResult.ts): a repair turn opens at the repair ask and ends only where something new sends the helper on (a queued_command row, an operator row with words, a turn.answer hook\'s block); a run that wrote nothing before the ask takes the accepted outcome\'s summary'
  const wokenAfterRepair = await viewOf('woken-after-repair', [prompt, said('m13', [{ type: 'text', text: 'the report written before the ask' }]), REPAIR_ASK, yielded('m14', 'y14', outcome), result('y14'), attached({ type: 'queued_command', prompt: 'a board post names this seat' }), said('m15', [{ type: 'text', text: 'the reply written after the wake' }])])
  check('a helper woken after its repair turn: completed, and its later reply is the final text', wokenAfterRepair?.end.kind === 'completed' && wokenAfterRepair.finalText === 'the reply written after the wake', `${JSON.stringify(wokenAfterRepair?.end)} final=${JSON.stringify(wokenAfterRepair?.finalText)} — ${REPAIR_END}`)
  const wokenBeforeItsCall = await viewOf('woken-before-its-call', [prompt, said('m16', [{ type: 'text', text: 'the report written before the ask' }]), REPAIR_ASK, attached({ type: 'queued_command', prompt: 'a message that landed during the repair turn' }), said('m17', [{ type: 'text', text: 'the reply to that message' }])])
  check('a queued message that lands in a repair turn ends it: the reply to it is the final text', wokenBeforeItsCall?.end.kind === 'completed' && wokenBeforeItsCall.finalText === 'the reply to that message', `${JSON.stringify(wokenBeforeItsCall?.end)} final=${JSON.stringify(wokenBeforeItsCall?.finalText)} — ${REPAIR_END}`)
  const settledAgain = await viewOf('settled-again', [prompt, said('m18', [{ type: 'text', text: 'the report written before the ask' }]), REPAIR_ASK, yielded('m19', 'y19', outcome), result('y19'), attached({ type: 'queued_command', prompt: 'a second ask' }), said('m20', [{ type: 'text', text: 'the second report, beside its call' }]), yielded('m20', 'y20', outcome), result('y20')])
  check('and a later run that settles on its own call reports that run\'s words', settledAgain?.end.kind === 'completed' && settledAgain.finalText === 'the second report, beside its call', `${JSON.stringify(settledAgain?.end)} final=${JSON.stringify(settledAgain?.finalText)} — ${REPAIR_END}`)
  const BEFORE = said('m21', [{ type: 'text', text: 'the report written before the ask' }])
  const corrected = await viewOf('corrected', [prompt, BEFORE, REPAIR_ASK, yielded('m22', 'y22', { ...outcome, outcome: 'finished' }), refusedResult('y22'), said('m23', [{ type: 'text', text: 'Corrected.' }]), yielded('m23', 'y23', outcome), result('y23')])
  check('a refused call, then words and an accepted call in one repair turn: completed, and the report from before the ask is the final text', corrected?.end.kind === 'completed' && corrected.finalText === 'the report written before the ask', `${JSON.stringify(corrected?.end)} final=${JSON.stringify(corrected?.finalText)} — ${REPAIR_END}`)
  const closingReply = await viewOf('closing-reply', [prompt, BEFORE, REPAIR_ASK, yielded('m24', 'y24', outcome), result('y24'), said('m25', [{ type: 'text', text: 'Done.' }])])
  check('an accepted call and then a closing reply in a repair turn (the Gemini plan road): the report stays the final text', closingReply?.end.kind === 'completed' && closingReply.finalText === 'the report written before the ask', `${JSON.stringify(closingReply?.end)} final=${JSON.stringify(closingReply?.finalText)} — ${REPAIR_END}`)
  const nudged = await viewOf('nudged', [prompt, BEFORE, REPAIR_ASK, row('user', 'Continue from where you stopped.', { isMeta: true }), said('m26', [{ type: 'text', text: 'words written on the repair turn' }])])
  check('a row Mercury itself wrote inside a repair turn does not end it', nudged?.finalText === 'the report written before the ask', `final=${JSON.stringify(nudged?.finalText)} — ${REPAIR_END}`)
  const WORDLESS = [prompt, call('t20'), result('t20'), said('m27', [{ type: 'text', text: '' }]), REPAIR_ASK, yielded('m28', 'y28', outcome), result('y28')]
  const wordless = await viewOf('wordless', WORDLESS)
  check('a run that wrote nothing before the ask takes the accepted outcome\'s summary as its final text', wordless?.end.kind === 'completed' && wordless.finalText === outcome.summary, `${JSON.stringify(wordless?.end)} final=${JSON.stringify(wordless?.finalText)} — ${REPAIR_END}`)
  const blocked = await viewOf('blocked', [...WORDLESS, attached({ type: 'hook', outcome: 'block', event: 'turn.answer', name: 'answer gate', words: 'say what you did' }), row('user', 'say what you did', { isMeta: true }), said('m29', [{ type: 'text', text: 'the report written after the block' }])])
  check('a hook\'s block sends the helper on: the reply after it is the final text', blocked?.end.kind === 'completed' && blocked.finalText === 'the report written after the block', `${JSON.stringify(blocked?.end)} final=${JSON.stringify(blocked?.finalText)} — ${REPAIR_END}`)
  const WORDS_BEFORE = 'to fix: in readCrewmateTranscript (src/crew/crewmates/crewmateTranscriptReader.ts) a run wrote before the ask only when its last response before the ask held words of its own; narration before a tool and a road\'s note are not that, and the accepted outcome\'s summary outranks them, as reportOf orders the caller\'s report (src/tools/crewmate/structuredResult.ts)'
  const NARRATED = [prompt, said('m30', [{ type: 'text', text: 'narration written before a tool' }]), said('m30', [{ type: 'tool_use', id: 't30', name: 'Read', input: { file_path: '/tmp/notes.md' } }]), result('t30'), said('m31', [{ type: 'text', text: '' }]), REPAIR_ASK]
  const stale = await viewOf('stale', [...NARRATED, yielded('m32', 'y32', outcome), result('y32')])
  check('narration before a tool is not words before the ask: the summary of the call accepted on the repair turn is the final text', stale?.end.kind === 'completed' && stale.finalText === outcome.summary, `${JSON.stringify(stale?.end)} final=${JSON.stringify(stale?.finalText)} — ${WORDS_BEFORE}`)
  const neverCalled = await viewOf('never-called', [...NARRATED, said('m33', [{ type: 'text', text: '' }])])
  check('with no call accepted on the repair turn that narration stays the final text', neverCalled?.finalText === 'narration written before a tool', `final=${JSON.stringify(neverCalled?.finalText)} — ${WORDS_BEFORE}`)
  const notedBefore = await viewOf('noted-before-the-ask', [prompt, call('t34'), result('t34'), saidBy('gpt-5.2', 'm35', [{ type: 'text', text: NOTE }], { roadNote: true }), REPAIR_ASK, yielded('m36', 'y36', outcome), result('y36')])
  check('a last response before the ask that held only a road\'s note: the summary is the final text', notedBefore?.end.kind === 'completed' && notedBefore.finalText === outcome.summary, `${JSON.stringify(notedBefore?.end)} final=${JSON.stringify(notedBefore?.finalText)} — ${WORDS_BEFORE}`)
  const ONE_RULE = 'to fix: readCrewmateTranscript (src/crew/crewmates/crewmateTranscriptReader.ts) takes its final text from reportOf (src/tools/crewmate/structuredResult.ts), the one rule the caller\'s result and the three hooks read, and keeps no second rule of its own: words beside a refused StructuredOutput call are carried as words beside an accepted one are, a reply after an accepted call follows them, and only a new response or a row that sends the helper on resets what was written before the ask'
  const REFUSED_FIRST = [prompt, said('m40', [{ type: 'text', text: 'the report beside the refused call' }]), yielded('m40', 'y40', { ...outcome, outcome: 'finished' }), refusedResult('y40')]
  const refusedThenAlone = await viewOf('refused-then-alone', [...REFUSED_FIRST, yielded('m41', 'y41', outcome), result('y41')])
  check('a report beside a call the schema refused, then the corrected call alone: completed, and that report is the final text, not the summary', refusedThenAlone?.end.kind === 'completed' && refusedThenAlone.finalText === 'the report beside the refused call', `${JSON.stringify(refusedThenAlone?.end)} final=${JSON.stringify(refusedThenAlone?.finalText)} — ${ONE_RULE}`)
  const refusedThenWords = await viewOf('refused-then-words', [...REFUSED_FIRST, said('m42', [{ type: 'text', text: 'Corrected.' }]), yielded('m42', 'y42', outcome), result('y42')])
  check('the same with words beside the corrected call: the report comes first and those words after it', refusedThenWords?.end.kind === 'completed' && refusedThenWords.finalText === 'the report beside the refused call\nCorrected.', `${JSON.stringify(refusedThenWords?.end)} final=${JSON.stringify(refusedThenWords?.finalText)} — ${ONE_RULE}`)
  const refusedThenClosing = await viewOf('refused-then-closing', [...REFUSED_FIRST, yielded('m43', 'y43', outcome), result('y43'), said('m44', [{ type: 'text', text: 'Done.' }])])
  check('the same with a closing reply after the corrected call: the report and then the closing reply', refusedThenClosing?.end.kind === 'completed' && refusedThenClosing.finalText === 'the report beside the refused call\nDone.', `${JSON.stringify(refusedThenClosing?.end)} final=${JSON.stringify(refusedThenClosing?.finalText)} — ${ONE_RULE}`)
  const refusedTwice = await viewOf('refused-twice', [...REFUSED_FIRST, said('m50', [{ type: 'text', text: 'the report beside the refused call' }]), yielded('m50', 'y50', { ...outcome, outcome: 'ended' }), refusedResult('y50'), yielded('m51', 'y51', outcome), result('y51')])
  check('a report the helper repeats beside a second refused call is carried once', refusedTwice?.end.kind === 'completed' && refusedTwice.finalText === 'the report beside the refused call', `${JSON.stringify(refusedTwice?.end)} final=${JSON.stringify(refusedTwice?.finalText)} — ${ONE_RULE}`)
  const workedOn = await viewOf('refused-then-worked-on', [...REFUSED_FIRST, call('t52'), result('t52'), said('m53', [{ type: 'text', text: 'the report written after more work' }]), yielded('m53', 'y53', outcome), result('y53')])
  check('a helper that went back to work after a refused call reports what it wrote last', workedOn?.end.kind === 'completed' && workedOn.finalText === 'the report written after more work', `${JSON.stringify(workedOn?.end)} final=${JSON.stringify(workedOn?.finalText)} — ${ONE_RULE}`)
  const closingFirstTurn = await viewOf('closing-first-turn', [prompt, said('m45', [{ type: 'text', text: 'the report beside the accepted call' }]), yielded('m45', 'y45', outcome), result('y45'), said('m46', [{ type: 'text', text: 'Done.' }])])
  check('a report beside an accepted call and then a closing reply on the first turn (the Gemini plan road): the final text is the report and then the closing reply', closingFirstTurn?.end.kind === 'completed' && closingFirstTurn.finalText === 'the report beside the accepted call\nDone.', `${JSON.stringify(closingFirstTurn?.end)} final=${JSON.stringify(closingFirstTurn?.finalText)} — ${ONE_RULE}`)
  const HIDDEN_PIPE = row('user', 'The check `bun test | tail` did not count: its runner\'s exit status was hidden by the shell command. Run it without the pipe or masking tail.', { isMeta: true })
  const metaBeforeAsk = await viewOf('meta-before-the-ask', [prompt, call('t47'), result('t47'), said('m48', [{ type: 'text', text: 'the report written before the ask' }]), HIDDEN_PIPE, REPAIR_ASK, yielded('m49', 'y49', outcome), result('y49')])
  check('a row Mercury wrote between the report and the ask clears nothing: the report stays the final text', metaBeforeAsk?.end.kind === 'completed' && metaBeforeAsk.finalText === 'the report written before the ask', `${JSON.stringify(metaBeforeAsk?.end)} final=${JSON.stringify(metaBeforeAsk?.finalText)} — ${ONE_RULE}`)
  const LAST_ROW = 'to fix: the completion readCrewmateTranscript (src/crew/crewmates/crewmateTranscriptReader.ts) hands reportOf is decided from the helper\'s own rows: a meta user row that carries no tool result, which Mercury writes after a final answer (the hidden-exit-status note, a hook\'s context), does not turn it false, so the report read back is the report the caller was handed'
  const thenNote = async (name: string, rows: string[]): Promise<string | undefined> => (await viewOf(name, [...rows, HIDDEN_PIPE]))?.finalText
  const narratedThenNote = await thenNote('narrated-then-note', [prompt, said('m60', [{ type: 'text', text: 'Checking the tests.' }]), said('m60', [{ type: 'tool_use', id: 't60', name: 'Bash', input: { command: 'bun test | tail' } }]), result('t60'), yielded('m61', 'y61', outcome), result('y61')])
  check('narration, a masked check and a silent accepted call, then a row Mercury wrote as the transcript\'s last: the final text is the summary the caller got, not the narration', narratedThenNote === outcome.summary, `final=${JSON.stringify(narratedThenNote)} — ${LAST_ROW}`)
  const summaryThenNote = await thenNote('summary-only-then-note', [prompt, yielded('m62', 'y62', outcome), result('y62')])
  check('settled with no words beside the call, then such a row: the summary is still the final text', summaryThenNote === outcome.summary, `final=${JSON.stringify(summaryThenNote)} — ${LAST_ROW}`)
  const commentedThenNote = await thenNote('commented-then-note', [prompt, saidBy('gpt-5.2', 'm63', commentary), saidBy('gpt-5.2', 'm63', [{ type: 'tool_use', id: 'y63', name: 'StructuredOutput', input: outcome }]), result('y63')])
  check('a built-in call beside commentary alone, then such a row: the commentary and then the summary', commentedThenNote === `the report, sent under the commentary label\n${outcome.summary}`, `final=${JSON.stringify(commentedThenNote)} — ${LAST_ROW}`)
  const refusedWordsThenNote = await thenNote('refused-then-words-then-note', [...REFUSED_FIRST, said('m64', [{ type: 'text', text: 'Corrected.' }]), yielded('m64', 'y64', outcome), result('y64')])
  check('a report beside a refused call and words beside the corrected one, then such a row: the report and then those words', refusedWordsThenNote === 'the report beside the refused call\nCorrected.', `final=${JSON.stringify(refusedWordsThenNote)} — ${LAST_ROW}`)
  const closingThenNote = await thenNote('closing-first-turn-then-note', [prompt, said('m65', [{ type: 'text', text: 'the report beside the accepted call' }]), yielded('m65', 'y65', outcome), result('y65'), said('m66', [{ type: 'text', text: 'Done.' }])])
  check('a report beside an accepted call and a closing reply (the Gemini plan road), then such a row: the report and then the closing reply', closingThenNote === 'the report beside the accepted call\nDone.', `final=${JSON.stringify(closingThenNote)} — ${LAST_ROW}`)
  const { passedOverSoFar } = await import('../../src/platform/errors/passedOver.ts')
  const processLog = join(dir, 'b12345.output')
  writeFileSync(processLog, [prompt, yielded('m67', 'y67', outcome), result('y67')].join('\n') + '\n')
  const passedBefore = passedOverSoFar().count
  const logView = await readCrewmateTranscript(processLog)
  const passed = passedOverSoFar()
  check('a file that is no transcript (a process\'s <id>.output) is read through the reader\'s windows alone, never whole as its own sidecar', logView?.finalText === outcome.summary && passed.count === passedBefore, `final=${JSON.stringify(logView?.finalText)}; errors the read passed over: ${passed.count - passedBefore}${passed.count > passedBefore ? ` (the last: ${String(passed.last).slice(0, 160)})` : ''} — to fix: contractBeside (src/crew/crewmates/crewmateTranscriptReader.ts) answers its default for a path that does not end in .jsonl, where swapping the ending does nothing and the file read would be the file itself, whole and synchronous`)
  check('the disk words every verb speaks', transcriptEndWords(completed) === 'completed (transcript on disk)' && transcriptEndWords(undefined) === 'transcript on disk (unreadable)')
  rmSync(dir, { recursive: true, force: true })
}

console.log('\n' + '='.repeat(60))
console.log(` ${checks} checks, ${failures} failures`)
console.log('='.repeat(60))
process.exit(failures > 0 ? 1 : 0)
