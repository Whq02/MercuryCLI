#!/usr/bin/env bun

import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { posixPtyDriverOrSkip } from '../lib/captureDriver.ts'
import { grabScreens, runArtifactArena } from '../streaming/artifactArena.ts'

posixPtyDriverOrSkip('draft-cursor')

const cols = 100
const rows = 32
const prompt = 'Type a prompt'
let failures = 0

async function check(label: string, draft: string, keys: string[], expected: string): Promise<void> {
  const run = await runArtifactArena({
    turns: [],
    cols,
    rows,
    distPath: process.env.MERCURY_PROOF_DIST,
    seedHome(home) {
      const path = join(home, '.config.json')
      const config = JSON.parse(readFileSync(path, 'utf8'))
      writeFileSync(path, JSON.stringify({ ...config, editorMode: 'vim' }))
    },
    sends: [
      { awaitText: prompt, text: `\x1b[200~${draft}\x1b[201~` },
      ...keys.map(text => ({ awaitText: '❯', awaitAbsent: prompt, afterPrevMs: 300, text })),
      { awaitText: '❯', afterPrevMs: 500, text: '' },
    ],
    seconds: 15,
    keep: true,
    endOnWalk: true,
  })
  try {
    const frame = grabScreens(run, cols, rows, [-1])[0]!
    const line = frame.rows.find(row => row.startsWith('│❯')) ?? ''
    const ok = run.outcome.complete && run.outcome.report?.unfired.length === 0 && line.includes(expected)
    console.log(`  ${ok ? '✓' : '✗'} in a chat shorter than the pane, ${label}${ok ? '' : ` — ${line}`}`)
    if (!ok) failures++
  } finally {
    run.cleanup()
  }
}

await check('Vim Esc and x remove one whole emoji', '😀', ['\x1b', 'x'], prompt)
await check('an insertion keeps the caret after the grapheme it forms', '\u0301', ['\x1b[D', 'x', 'Q'], 'x\u0301Q')
await check('Vim k keeps the display column after a wide character', 'aa\n語b', ['\x1b', 'k', 'i', 'Q'], 'aaQ')
await check('Vim k reaches an empty first line', '\na', ['\x1b', 'k', 'i', 'Q'], '❯ Q')
await check('Up reaches a shorter soft-wrapped row', `a ${'b'.repeat(cols - 5)}`, ['\x1b[A', 'Q'], '❯ aQ')
await check('Delete removes an image mark as one unit', '[Image #1]', ['\x1b[D', '\x1b[3~'], prompt)
await check('Vim k counts a letter with a combining titlo as one cell', 'aa\nѡ\u0483b', ['\x1b', 'k', 'i', 'Q'], 'aQa')
await check('Vim gk reaches the row above a wrapped Hindi conjunct', `${'a'.repeat(cols - 7)}प्रश्न`, ['\x1b', 'g', 'k', 'i', 'Q'], '❯ Qaaa')

process.exitCode = failures ? 1 : 0
