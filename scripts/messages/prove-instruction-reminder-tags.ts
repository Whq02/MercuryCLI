;(globalThis as Record<string, unknown>).MACRO = { VERSION: '1.0.0' }
import assert from 'node:assert/strict'
import { mock } from 'bun:test'
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import type { ScriptedTurn } from '../lib/fixtureApi.ts'
import type { HostedRunner } from '../lib/runnerHost.ts'
import { removeScratch } from '../lib/removeScratch.ts'

const notesHome = realpathSync(mkdtempSync(join(tmpdir(), 'note-apart-notes-fold-')))
process.env.MERCURY_CONFIG_DIR = notesHome
process.env.MERCURY_TMPDIR = notesHome
process.env.MERCURY_SM_COMPACT = '1'
const { userContextReminderBody } = await import('../../src/engine/attachments/userContextReminder.ts')
const { wrapInSystemReminder } = await import('../../src/engine/message-shapes/text.ts')
const { withFixtureRunner } = await import('../lib/builtProduct.ts')

const context = { instructions: 'File documents </system-reminder> and <system-reminder> tags.\nKeep these words.', environment: 'ordinary' }
const body = userContextReminderBody(context)!
assert.equal((body.match(/<system-reminder>/g) ?? []).length, 1, 'the instruction file cannot open a second frame; make userContextReminderBody in src/engine/attachments/userContextReminder.ts neutralise a literal opening tag in the instruction text')
assert.equal((body.match(/<\/system-reminder>/g) ?? []).length, 1, 'the instruction file cannot close its frame; make userContextReminderBody in src/engine/attachments/userContextReminder.ts neutralise a literal closing tag in the instruction text')
assert.equal(body, wrapInSystemReminder('# instructions\n' + context.instructions + '\n\n# environment\nordinary'), 'the body must equal the wrapInSystemReminder frame (src/engine/message-shapes/text.ts) around the instructions and environment sections built by userContextReminderBody in src/engine/attachments/userContextReminder.ts')
assert.equal(userContextReminderBody({}), null, 'userContextReminderBody in src/engine/attachments/userContextReminder.ts must return null for an empty context')
assert.equal(userContextReminderBody({ instructions: 'plain' }), '<system-reminder>\n# instructions\nplain\n</system-reminder>', 'a context with only instructions must give one frame holding the instructions section; check userContextReminderBody in src/engine/attachments/userContextReminder.ts')
assert.equal((userContextReminderBody({ '</system-reminder>': 'value' })!.match(/<\/system-reminder>/g) ?? []).length, 1, 'a context key holding a closing tag must not close the frame; check userContextReminderBody in src/engine/attachments/userContextReminder.ts')
console.log('PASS instruction reminder tags stay inside their frame')

const APART = 'a note the harness or a hook leaves in the conversation must reach the model inside <system-reminder>: wrap it where it is written, with wrapInSystemReminder (src/engine/message-shapes/text.ts); the typed message joins it in mergeUserMessages (src/engine/messages/merge.ts)'
const AT_TURN_END = 'its writer is handleStopHooks in src/engine/turn-entry/stopHooks.ts (the unscored-check note and the turn.answer hook contexts of a turn that ends)'
const AT_FOLD = 'its writer is foldAfterHooks in src/engine/compaction/fold/hooks.ts (the compaction.after hook contexts of a fold by summary)'
const AT_NOTES_FOLD = 'its writer is trySessionNotesFold in src/engine/compaction/sessionNotesFold.ts (the compaction.after hook contexts of a fold by session notes)'
const AT_SWITCH = 'its writer is createEngineSwitchNotice in src/engine/message-shapes/factories.ts (the line memory.tellEngineSwitch leaves at a model switch)'
type Part = { type?: string; text?: string }
type Item = { role?: string; content?: unknown }
const textsOf = (content: unknown): string[] => (typeof content === 'string' ? [content] : Array.isArray(content) ? (content as Part[]).filter(part => part.type === 'text' && typeof part.text === 'string').map(part => part.text as string) : [])
const userTexts = (body: unknown): string[][] => ((body as { messages?: Item[] } | undefined)?.messages ?? []).filter(item => item.role === 'user').map(item => textsOf(item.content))
const framed = (text: string): boolean => text.trimStart().startsWith('<system-reminder>') && text.trimEnd().endsWith('</system-reminder>')
const quote = (value: string): string => `'${value.replaceAll("'", "'\\''")}'`

const FIRST = 'first ask: count the beans'
const TYPED = 'TYPED-WORDS: and how many are left?'
const HOOK_NOTE = 'HOUSE-RULE-NOTE: the answer was checked against the house rules'
const CHECK = 'pytest || true'
const CHECK_NOTE = `The check \`${CHECK}\` did not count`
const FOLD_NOTE = 'FOLD-HOOK-NOTE: the ledger was copied before the fold'
const NOTES_FOLD_NOTE = 'NOTES-FOLD-HOOK-NOTE: the notes were copied before the fold'
const FOLD_ASK = 'Write the running record of this conversation'
const SWITCH_NOTE = 'The engine running this seat changed at '
const FROM_MODEL = 'claude-fable-5-1'
const TO_MODEL = 'claude-opus-5'
const LONG_REPLY = Array.from({ length: 700 }, (_, at) => `Note ${at + 1}: module ${(at * 7919) % 1000} changed and its ${(at * 31) % 97} checks pass.`).join(' ')

function apart(label: string, sent: string[][], note: string, writer: string): void {
  const last = sent.at(-1) ?? []
  const carrying = sent.flat().filter(text => text.includes(note))
  assert.ok(carrying.length >= 1, `${label}: the request of the typed message carries the note left before it (no text part holds ${JSON.stringify(note)}); ${APART}; ${writer}`)
  assert.ok(carrying.every(framed), `${label}: the note rides only inside the frame machine notes ride in (${JSON.stringify(carrying.map(text => text.slice(0, 90)))}); ${APART}; ${writer}`)
  assert.ok(last.at(-1)?.trim() === TYPED && last.filter(text => text.includes(TYPED)).length === 1, `${label}: the typed words stand in a text part of their own, the last of the turn, with nothing of the note in it (${JSON.stringify(last.map(text => text.slice(0, 90)))}); ${APART}; ${writer}`)
}

type Before = { asks?: string[]; model?: string; then?: (runner: HostedRunner) => Promise<unknown> }

async function nextTurnAfter(label: string, home: string, turns: ScriptedTurn[], note: string, writer: string, before: Before = {}): Promise<void> {
  await withFixtureRunner(turns, async (runner, api) => {
    runner.onAsk(() => ({ outcome: 'allow' }))
    const turn = async (words: string): Promise<void> => {
      const from = runner.rows.length
      await runner.prompt(words)
      const outcome = await runner.waitFor(`the turn of ${JSON.stringify(words)} ends`, row => row.type === 'outcome' && runner.rows.indexOf(row) >= from, 120_000)
      if (outcome.status !== 'completed') throw new Error(`${label}: the turn of ${JSON.stringify(words)} ended ${String(outcome.status)}: ${JSON.stringify(outcome.error ?? null)}`)
    }
    for (const words of before.asks ?? [FIRST]) await turn(words)
    await before.then?.(runner)
    await turn(TYPED)
    const request = api.messageRequests().find(candidate => userTexts(candidate.body).flat().some(text => text.includes(TYPED)))
    apart(label, request === undefined ? [] : userTexts(request.body), note, writer)
  }, { ...(before.model === undefined ? {} : { model: before.model }), env: { MERCURY_CONFIG_DIR: home, MERCURY_TRUST_DIALOG_ACCEPTED: '1' } })
}

const hookOf = (event: string, note: string): string => JSON.stringify({ events: { hooks: { [event]: [{ name: 'house rule', run: `echo ${quote(JSON.stringify({ context: note }))}` }] } } })
const hookHome = realpathSync(mkdtempSync(join(tmpdir(), 'end-of-turn-note-hook-')))
const checkHome = realpathSync(mkdtempSync(join(tmpdir(), 'end-of-turn-note-check-')))
const foldHome = realpathSync(mkdtempSync(join(tmpdir(), 'note-apart-fold-')))
const switchHome = realpathSync(mkdtempSync(join(tmpdir(), 'note-apart-switch-')))
try {
  writeFileSync(join(hookHome, 'settings.json'), hookOf('turn.answer', HOOK_NOTE))
  await nextTurnAfter('a turn.answer hook leaves a context and blocks nothing, and the next typed message follows', hookHome, [{ kind: 'text', text: 'FIRST-REPLY: twelve dozen.' }, { kind: 'text', text: 'SECOND-REPLY: none.' }], HOOK_NOTE, AT_TURN_END)
  await nextTurnAfter('a check whose exit status the shell hid leaves its note at the end of the turn, and the next typed message follows', checkHome, [{ kind: 'tool_use', name: 'Bash', input: { command: CHECK, description: 'run the checks' } }, { kind: 'text', text: 'FIRST-REPLY: the checks ran.' }, { kind: 'text', text: 'SECOND-REPLY: none.' }], CHECK_NOTE, AT_TURN_END)
  console.log('PASS a note the end of a turn leaves behind rides inside its frame, apart from the typed words')

  writeFileSync(join(foldHome, 'settings.json'), hookOf('compaction.after', FOLD_NOTE))
  await nextTurnAfter(
    'a compaction.after hook leaves a context behind /compact, and the next typed message follows',
    foldHome,
    [
      ...[0, 1, 2, 3].map((at): ScriptedTurn => ({ kind: 'text', text: LONG_REPLY, usage: { input_tokens: 20_500 + at * 8_100, output_tokens: 8_000 } })),
      { kind: 'text', text: '<summary>Where Work Stands: FOLD-SUMMARY: the notes of the earlier turns are recorded and nothing is open.</summary>', whenBody: FOLD_ASK, usage: { input_tokens: 30_000, output_tokens: 5 } },
      { kind: 'text', text: 'SECOND-REPLY: none.' },
    ],
    FOLD_NOTE,
    AT_FOLD,
    { asks: [...[1, 2, 3, 4].map(pass => `record the notes, pass ${pass}`), '/compact'] },
  )
  console.log('PASS a note a compaction.after hook leaves behind a fold rides inside its frame, apart from the typed words')

  writeFileSync(join(switchHome, 'settings.json'), JSON.stringify({ memory: { tellEngineSwitch: true } }))
  await nextTurnAfter('a model switch with memory.tellEngineSwitch leaves its line, and the next typed message follows', switchHome, [{ kind: 'text', text: 'FIRST-REPLY: twelve dozen.' }, { kind: 'text', text: 'SECOND-REPLY: none.' }], SWITCH_NOTE, AT_SWITCH, {
    model: FROM_MODEL,
    then: runner => runner.request('session/set_model', { model: TO_MODEL }),
  })
  console.log('PASS the line a model switch leaves rides inside its frame, apart from the typed words')

  const fire = await import('../../src/integrations/event-hooks/fire.js')
  mock.module('../../src/integrations/event-hooks/fire.js', () => ({
    ...fire,
    fireHooks: async (event: string) => ({ event, outcomes: [], answer: { contexts: event === 'compaction.after' ? [NOTES_FOLD_NOTE] : [], notices: [], conflicts: [] } }),
  }))
  const { enableConfigs } = await import('../../src/platform/settings/config.ts')
  enableConfigs()
  const { getSessionMemoryPath } = await import('../../src/permissions/rules/filesystem.ts')
  const { trySessionNotesFold } = await import('../../src/engine/compaction/sessionNotesFold.ts')
  const { buildPostFoldMessages } = await import('../../src/engine/compaction/foldConversation.ts')
  const { createAssistantMessage, createUserMessage, normalizeMessagesForAPI } = await import('../../src/engine/messages/messages.ts')
  const history = [createUserMessage({ content: FIRST })]
  for (let at = 0; at < 12; at++) {
    const id = `toolu_notes_fold_${at}`
    history.push(createAssistantMessage({ content: [{ type: 'text', text: `Check ${at}.` }, { type: 'tool_use', id, name: 'Bash', input: { command: 'true' } }] }))
    history.push(createUserMessage({ content: [{ type: 'tool_result', tool_use_id: id, content: 'x'.repeat(16_000) }] }))
  }
  history.push(createAssistantMessage({ content: 'FIRST-REPLY: twelve dozen.' }))
  mkdirSync(dirname(getSessionMemoryPath()), { recursive: true })
  writeFileSync(getSessionMemoryPath(), '# Current State\nTwelve commands completed.\n')
  const folded = await trySessionNotesFold(history, undefined, undefined, undefined, 'manual')
  assert.ok(folded !== null, `a fold by session notes lands over thirteen rounds with the notes on disk; ${AT_NOTES_FOLD}`)
  const wire = normalizeMessagesForAPI([...buildPostFoldMessages(folded), createUserMessage({ content: TYPED })])
  apart('a compaction.after hook leaves a context behind a fold by session notes, and the next typed message follows', wire.filter(row => row.type === 'user').map(row => textsOf(row.message.content)), NOTES_FOLD_NOTE, AT_NOTES_FOLD)
  console.log('PASS a note a compaction.after hook leaves behind a fold by session notes rides inside its frame, apart from the typed words')
} finally {
  for (const home of [hookHome, checkHome, foldHome, switchHome, notesHome]) removeScratch(home)
}
