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
  const repaired = await viewOf('repaired', [prompt, said('m6', [{ type: 'text', text: 'the report written before the ask' }]), row('user', 'StructuredOutput repair 1 of 2: your reply ended without a StructuredOutput call. Call StructuredOutput now with the result of the work above. Your report stands as written; do not repeat it.'), said('m7', [{ type: 'text', text: 'calling it now' }]), yielded('m7', 'y7', { answer: 'given on the repair turn' }), result('y7')])
  check('a call accepted on a repair turn: completed, and the report written before the ask stays the final text', repaired?.end.kind === 'completed' && repaired.finalText === 'the report written before the ask', `${JSON.stringify(repaired?.end)} final=${JSON.stringify(repaired?.finalText)} — ${YIELD_HINT}`)
  const continued = await viewOf('continued', [prompt, said('m8', [{ type: 'text', text: 'first answer' }]), yielded('m8', 'y8', outcome), result('y8'), row('user', 'one more thing')])
  check('a settled helper given a new message is open again until it answers: cut off mid-turn', continued?.end.kind === 'cut' && continued.end.words === 'cut off mid-turn', `${JSON.stringify(continued?.end)} — ${YIELD_HINT}`)
  check('the disk words every verb speaks', transcriptEndWords(completed) === 'completed (transcript on disk)' && transcriptEndWords(undefined) === 'transcript on disk (unreadable)')
  rmSync(dir, { recursive: true, force: true })
}

console.log('\n' + '='.repeat(60))
console.log(` ${checks} checks, ${failures} failures`)
console.log('='.repeat(60))
process.exit(failures > 0 ? 1 : 0)
