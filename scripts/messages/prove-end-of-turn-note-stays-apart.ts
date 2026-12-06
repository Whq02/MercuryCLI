#!/usr/bin/env bun
import { mkdtempSync, realpathSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { removeScratch } from '../lib/removeScratch.ts'
import { withFixtureRunner } from '../lib/builtProduct.ts'
import type { ScriptedTurn } from '../lib/fixtureApi.ts'

const WHERE = 'a note the end of a turn leaves behind must reach the model inside <system-reminder>: wrap it where it is written, handleStopHooks in src/engine/turn-entry/stopHooks.ts (the unscored-check note and the turn.answer hook contexts of a turn that ends), with wrapInSystemReminder (src/engine/message-shapes/text.ts); the typed message joins it in mergeUserMessages (src/engine/messages/merge.ts)'
let checks = 0
let failures = 0
function check(label: string, ok: boolean, detail: string): void {
  checks++
  if (!ok) failures++
  console.log(`  [${ok ? 'PASS' : 'FAIL'}] ${label}${ok ? '' : ` — ${detail}; ${WHERE}`}`)
}

type Part = { type?: string; text?: string }
type Item = { role?: string; content?: unknown }
const textsOf = (content: unknown): string[] => (typeof content === 'string' ? [content] : Array.isArray(content) ? (content as Part[]).filter(part => part.type === 'text' && typeof part.text === 'string').map(part => part.text as string) : [])
const userTexts = (body: unknown): string[][] => ((body as { messages?: Item[] } | undefined)?.messages ?? []).filter(item => item.role === 'user').map(item => textsOf(item.content))
const wrapped = (text: string): boolean => text.trimStart().startsWith('<system-reminder>') && text.trimEnd().endsWith('</system-reminder>')
const quote = (value: string): string => `'${value.replaceAll("'", "'\\''")}'`

const FIRST = 'first ask: count the beans'
const TYPED = 'TYPED-WORDS: and how many are left?'
const HOOK_NOTE = 'HOUSE-RULE-NOTE: the answer was checked against the house rules'
const CHECK = 'pytest || true'
const CHECK_NOTE = `The check \`${CHECK}\` did not count`

async function scene(label: string, home: string, turns: ScriptedTurn[], note: string): Promise<void> {
  console.log(`\n${label}`)
  await withFixtureRunner(turns, async (runner, api) => {
    runner.onAsk(() => ({ outcome: 'allow' }))
    for (const words of [FIRST, TYPED]) {
      const from = runner.rows.length
      await runner.prompt(words)
      const outcome = await runner.waitFor(`the turn of ${JSON.stringify(words)} ends`, row => row.type === 'outcome' && runner.rows.indexOf(row) >= from, 120_000)
      if (outcome.status !== 'completed') throw new Error(`the turn of ${JSON.stringify(words)} ended ${String(outcome.status)}: ${JSON.stringify(outcome.error ?? null)}`)
    }
    const request = api.messageRequests().find(candidate => userTexts(candidate.body).flat().some(text => text.includes(TYPED)))
    const turns = request === undefined ? [] : userTexts(request.body)
    const last = turns.at(-1) ?? []
    const carrying = turns.flat().filter(text => text.includes(note))
    console.log(`  the last user turn of the request that carries the typed words: ${JSON.stringify(last.map(text => text.slice(0, 70)))}`)
    check('the request after the turn carries the note the turn left behind', carrying.length >= 1, `no text part holds ${JSON.stringify(note)}`)
    check(`the note rides only inside the wrapper machine notes ride in (text parts that hold it: ${carrying.length})`, carrying.length > 0 && carrying.every(wrapped), JSON.stringify(carrying.map(text => text.slice(0, 90))))
    check('the typed words stand in a text part of their own, the last of the turn, with nothing of the note in it', last.at(-1)?.trim() === TYPED && last.filter(text => text.includes(TYPED)).length === 1, JSON.stringify(last.map(text => text.slice(0, 90))))
  }, { env: { MERCURY_CONFIG_DIR: home, MERCURY_TRUST_DIALOG_ACCEPTED: '1' } })
}

const hookHome = realpathSync(mkdtempSync(join(tmpdir(), 'end-of-turn-note-hook-')))
const checkHome = realpathSync(mkdtempSync(join(tmpdir(), 'end-of-turn-note-check-')))
try {
  writeFileSync(join(hookHome, 'settings.json'), JSON.stringify({ events: { hooks: { 'turn.answer': [{ name: 'house rule', run: `echo ${quote(JSON.stringify({ context: HOOK_NOTE }))}` }] } } }))
  await scene('§1 a turn.answer hook leaves a context and blocks nothing: the turn ends on it, and the next typed message follows', hookHome, [{ kind: 'text', text: 'FIRST-REPLY: twelve dozen.' }, { kind: 'text', text: 'SECOND-REPLY: none.' }], HOOK_NOTE)
  await scene('§2 a check whose exit status the shell hid leaves its note at the end of the turn, and the next typed message follows', checkHome, [{ kind: 'tool_use', name: 'Bash', input: { command: CHECK, description: 'run the checks' } }, { kind: 'text', text: 'FIRST-REPLY: the checks ran.' }, { kind: 'text', text: 'SECOND-REPLY: none.' }], CHECK_NOTE)
} finally {
  removeScratch(hookHome)
  removeScratch(checkHome)
}

console.log(failures === 0 ? `\nAN END-OF-TURN NOTE STAYS APART: ${checks} checks hold` : `\n${failures} of ${checks} CHECKS FAILED`)
process.exit(failures === 0 ? 0 : 1)
