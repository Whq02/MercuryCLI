#!/usr/bin/env bun
import { mkdtempSync, realpathSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { removeScratch } from '../lib/removeScratch.ts'
import type { FoldMetadata, Message, RenderableMessage } from '../../src/engine/message-shapes/message.ts'

const home = realpathSync(mkdtempSync(join(tmpdir(), 'mirror-receipt-')))
Object.assign(globalThis, { MACRO: { VERSION: '1.0.0' } })
Object.assign(process.env, { MERCURY_CONFIG_DIR: home, MERCURY_CREDENTIAL_STORE: 'file', MERCURY_LOCAL_PROBE_TARGETS: 'none', MERCURY_DISABLE_NONESSENTIAL_TRAFFIC: '1' })
delete process.env.NODE_ENV
delete process.env.MERCURY_TRANSCRIPT_READER
delete process.env.MERCURY_TURN_RECEIPT

const { enableConfigs } = await import('../../src/platform/settings/config.ts')
enableConfigs()
const { LONG_TURN_PROMPT, composedRowsOf, driveFoldScene, keptCopy, longTurn, mirrorOf, mounted, screenRowsOf } = await import('./foldScenes.ts')

const HINT = "a fold line's receipt counts from the line on: a turn whose rows stand before the line in the list being composed is counted by its own rows alone (walkTurnReceipts in src/screen/cockpit/turnReceipt.ts, which injectTurnReceipts calls for the chat and for the Session Manager's mirror)"
const counts = { checks: 0, failures: 0 }
function check(label: string, ok: boolean, detail = ''): void {
  counts.checks++
  if (!ok) counts.failures++
  console.log(`  [${ok ? 'PASS' : 'FAIL'}] ${label}${ok ? '' : ` — ${detail === '' ? '' : `${detail}; `}${HINT}`}`)
}
function section(title: string): void {
  console.log(`\n${title}`)
}
const j = (value: unknown): string => JSON.stringify(value)

type Receipt = Extract<RenderableMessage, { type: 'turn_receipt' }>
const READS = 13
function textOf(row: Message): string {
  if (row.type !== 'user' && row.type !== 'assistant') return ''
  const content = row.message.content
  return typeof content === 'string' ? content : content.map(block => (block.type === 'text' ? block.text : '')).join('')
}
function readsIn(rows: readonly Message[]): number {
  const line = rows.findIndex(row => row.type === 'system' && row.subtype === 'compact_boundary')
  return rows.slice(0, line < 0 ? rows.length : line).flatMap(row => (row.type === 'assistant' ? row.message.content.filter(block => block.type === 'tool_use' && block.name === 'Read') : [])).length
}
const receiptsOf = (rows: readonly RenderableMessage[]): Receipt[] => rows.filter((row): row is Receipt => row.type === 'turn_receipt')
const readLines = (frame: string): string[] => frame.split('\n').filter(line => /\d+ reads?\b/.test(line)).map(line => line.trim())

try {
  const marks = new Map<string, { file: string; sid: string }>()
  await driveFoldScene(home, longTurn(home), async (mark, file, sid) => {
    marks.set(mark, { file: keptCopy(home, file, mark), sid })
  })
  for (const [mark, { file, sid }] of marks) {
    section(`one turn of ${READS} reads, ${mark}`)
    const mirror = await mirrorOf(file)
    const opener = mirror.list.find(row => textOf(row) === LONG_TURN_PROMPT)
    const line = mirror.list.find(row => row.type === 'system' && row.subtype === 'compact_boundary')
    const carried = ((line?.type === 'system' && line.subtype === 'compact_boundary' ? line.compactMetadata.work?.receipts : undefined) ?? []) as NonNullable<FoldMetadata['work']>['receipts']
    check("control: the mirror's list holds the turn whole before its fold line, and that line's receipt carries the reads the fold took out of the chat", opener !== undefined && readsIn(mirror.list) === READS && carried.some(receipt => receipt.anchorUuid === opener.uuid && receipt.counts.reads > 0), `${readsIn(mirror.list)} Read calls before the fold line; the line carries ${j(carried.map(receipt => receipt.counts.reads))}`)
    const key = `${opener?.uuid}-turn-receipt`
    const chat = receiptsOf((await composedRowsOf((await screenRowsOf(file, sid)).shown)).collapsed).find(row => row.uuid === key)
    check(`the chat's receipt for the turn says ${READS} reads: its kept rows and the fold line's count`, chat?.counts.reads === READS, j(chat?.counts ?? null))
    const mirrored = receiptsOf(mirror.collapsed).find(row => row.uuid === key)
    check(`the mirror's receipt for the turn says ${READS} reads: each call once`, mirrored?.counts.reads === READS, `${mirrored?.counts.reads} reads for ${readsIn(mirror.list)} Read calls in its list`)
    check("the two receipts count the same", j(mirrored?.counts ?? null) === j(chat?.counts ?? 0), `${j(mirrored?.counts ?? null)} against ${j(chat?.counts ?? null)}`)
    const frame = await mounted(mirror, 100)
    check(`the mirror's frame says it once: ${READS} reads`, j(readLines(frame)) === j([`∙ ${READS} reads`]), j(readLines(frame)))
    const from = mirror.list.findIndex(row => row.uuid === opener?.uuid) + 5
    const cut = await mirrorOf(file, mirror.list.length - from)
    const first = receiptsOf(cut.collapsed)[0]
    check("the mirror's list cut by its cap inside the turn: the receipt counts the reads the list still holds, each once", readsIn(cut.list) > 0 && readsIn(cut.list) < READS && first?.counts.reads === readsIn(cut.list), `${first?.counts.reads} reads for ${readsIn(cut.list)} Read calls in the cut list`)
  }
} finally {
  removeScratch(home)
}

console.log(counts.failures === 0 ? `\nTHE MIRROR COUNTS A FOLDED TURN ONCE: ${counts.checks} checks hold` : `\n${counts.failures} of ${counts.checks} CHECKS FAILED`)
process.exit(counts.failures === 0 ? 0 : 1)
