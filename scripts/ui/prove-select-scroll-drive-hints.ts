#!/usr/bin/env bun
import { resolve } from 'node:path'

const ROOT = resolve(import.meta.dir, '..', '..')
const HINT = '⇧← back'
const { keyHintLabel, MAC_MODIFIER_GLYPHS } = await import(`${ROOT}/src/screen/widgets/keyHintLabel.ts`)

let failures = 0
const check = (label: string, cond: boolean, detail = ''): void => {
  console.log(`  [${cond ? 'PASS' : 'FAIL'}] ${label}${!cond && detail ? ` — ${detail.slice(0, 600)}` : ''}`)
  if (!cond) failures++
}
const section = (title: string): void => console.log('\n' + '─'.repeat(76) + '\n' + title)

const offMac = keyHintLabel(HINT, 'linux')

section('§1 the footer speaks the host')
check('off macOS the product paints the hint in the host words, no Mac glyph left', offMac !== HINT && !MAC_MODIFIER_GLYPHS.some(g => offMac.includes(g)), offMac)

console.log(`\n${failures === 0 ? '✅' : '❌'} prove-select-scroll-drive-hints — ${failures === 0 ? 'all checks pass' : `${failures} check(s) failed`}`)
process.exit(failures === 0 ? 0 : 1)
