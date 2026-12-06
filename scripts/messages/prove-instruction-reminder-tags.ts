import assert from 'node:assert/strict'
import { mkdtempSync, realpathSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { userContextReminderBody } from '../../src/engine/attachments/userContextReminder.ts'
import { wrapInSystemReminder } from '../../src/engine/message-shapes/text.ts'
import { withFixtureRunner } from '../lib/builtProduct.ts'
import type { ScriptedTurn } from '../lib/fixtureApi.ts'
import { removeScratch } from '../lib/removeScratch.ts'

const context = { instructions: 'File documents </system-reminder> and <system-reminder> tags.\nKeep these words.', environment: 'ordinary' }
const body = userContextReminderBody(context)!
assert.equal((body.match(/<system-reminder>/g) ?? []).length, 1, 'the instruction file cannot open a second frame; make userContextReminderBody in src/engine/attachments/userContextReminder.ts neutralise a literal opening tag in the instruction text')
assert.equal((body.match(/<\/system-reminder>/g) ?? []).length, 1, 'the instruction file cannot close its frame; make userContextReminderBody in src/engine/attachments/userContextReminder.ts neutralise a literal closing tag in the instruction text')
assert.equal(body, wrapInSystemReminder('# instructions\n' + context.instructions + '\n\n# environment\nordinary'), 'the body must equal the wrapInSystemReminder frame (src/engine/message-shapes/text.ts) around the instructions and environment sections built by userContextReminderBody in src/engine/attachments/userContextReminder.ts')
assert.equal(userContextReminderBody({}), null, 'userContextReminderBody in src/engine/attachments/userContextReminder.ts must return null for an empty context')
assert.equal(userContextReminderBody({ instructions: 'plain' }), '<system-reminder>\n# instructions\nplain\n</system-reminder>', 'a context with only instructions must give one frame holding the instructions section; check userContextReminderBody in src/engine/attachments/userContextReminder.ts')
assert.equal((userContextReminderBody({ '</system-reminder>': 'value' })!.match(/<\/system-reminder>/g) ?? []).length, 1, 'a context key holding a closing tag must not close the frame; check userContextReminderBody in src/engine/attachments/userContextReminder.ts')
console.log('PASS instruction reminder tags stay inside their frame')

const APART = 'a note the end of a turn leaves behind must reach the model inside <system-reminder>: wrap it where it is written, handleStopHooks in src/engine/turn-entry/stopHooks.ts (the unscored-check note and the turn.answer hook contexts of a turn that ends), with wrapInSystemReminder (src/engine/message-shapes/text.ts); the typed message joins it in mergeUserMessages (src/engine/messages/merge.ts)'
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

async function nextTurnAfter(label: string, home: string, turns: ScriptedTurn[], note: string): Promise<void> {
  await withFixtureRunner(turns, async (runner, api) => {
    runner.onAsk(() => ({ outcome: 'allow' }))
    for (const words of [FIRST, TYPED]) {
      const from = runner.rows.length
      await runner.prompt(words)
      const outcome = await runner.waitFor(`the turn of ${JSON.stringify(words)} ends`, row => row.type === 'outcome' && runner.rows.indexOf(row) >= from, 120_000)
      if (outcome.status !== 'completed') throw new Error(`the turn of ${JSON.stringify(words)} ended ${String(outcome.status)}: ${JSON.stringify(outcome.error ?? null)}`)
    }
    const request = api.messageRequests().find(candidate => userTexts(candidate.body).flat().some(text => text.includes(TYPED)))
    const sent = request === undefined ? [] : userTexts(request.body)
    const last = sent.at(-1) ?? []
    const carrying = sent.flat().filter(text => text.includes(note))
    assert.ok(carrying.length >= 1, `${label}: the request after the turn carries the note the turn left behind (no text part holds ${JSON.stringify(note)}); ${APART}`)
    assert.ok(carrying.every(framed), `${label}: the note rides only inside the frame machine notes ride in (${JSON.stringify(carrying.map(text => text.slice(0, 90)))}); ${APART}`)
    assert.ok(last.at(-1)?.trim() === TYPED && last.filter(text => text.includes(TYPED)).length === 1, `${label}: the typed words stand in a text part of their own, the last of the turn, with nothing of the note in it (${JSON.stringify(last.map(text => text.slice(0, 90)))}); ${APART}`)
  }, { env: { MERCURY_CONFIG_DIR: home, MERCURY_TRUST_DIALOG_ACCEPTED: '1' } })
}

const hookHome = realpathSync(mkdtempSync(join(tmpdir(), 'end-of-turn-note-hook-')))
const checkHome = realpathSync(mkdtempSync(join(tmpdir(), 'end-of-turn-note-check-')))
try {
  writeFileSync(join(hookHome, 'settings.json'), JSON.stringify({ events: { hooks: { 'turn.answer': [{ name: 'house rule', run: `echo ${quote(JSON.stringify({ context: HOOK_NOTE }))}` }] } } }))
  await nextTurnAfter('a turn.answer hook leaves a context and blocks nothing, and the next typed message follows', hookHome, [{ kind: 'text', text: 'FIRST-REPLY: twelve dozen.' }, { kind: 'text', text: 'SECOND-REPLY: none.' }], HOOK_NOTE)
  await nextTurnAfter('a check whose exit status the shell hid leaves its note at the end of the turn, and the next typed message follows', checkHome, [{ kind: 'tool_use', name: 'Bash', input: { command: CHECK, description: 'run the checks' } }, { kind: 'text', text: 'FIRST-REPLY: the checks ran.' }, { kind: 'text', text: 'SECOND-REPLY: none.' }], CHECK_NOTE)
} finally {
  removeScratch(hookHome)
  removeScratch(checkHome)
}
console.log('PASS a note the end of a turn leaves behind rides inside its frame, apart from the typed words')
