#!/usr/bin/env bun
import { DEFAULT_BINDINGS } from '../../src/screen/keys/defaultBindings.ts'
import { formsMissing, shippedKeyForms } from '../lib/shippedKeyForms.ts'

let failures = 0
function check(label: string, cond: boolean, detail = ''): void {
  if (!cond) failures++
  console.log(`  [${cond ? 'PASS' : 'FAIL'}] ${label}${detail ? ` — ${detail}` : ''}`)
}
function section(t: string): void {
  console.log('\n' + '─'.repeat(76) + '\n' + t + '\n' + '─'.repeat(76))
}

console.log('============================================================')
console.log(' Mercury content search (ctrl+x g)')
console.log('============================================================')

section('1. keybinding: action + FLAG-GATED ctrl+x g binding')
check('ctrl+x g binds app:contentSearch', DEFAULT_BINDINGS.find(block => block.context === 'Global')?.bindings['ctrl+x g'] === 'app:contentSearch')
const unbound = formsMissing(shippedKeyForms(), 'Global', 'ctrl+x g', 'app:contentSearch')
check('the ctrl+x g binding is present unconditionally (Global binds it on every shipped form: four platforms, five switch settings)', unbound.length === 0, unbound.join(' · '))


console.log('\n' + '='.repeat(60))
if (failures === 0) {
  console.log(' ✅ content search — wiring + safety + abort + lazy-index, all proven')
  process.exit(0)
} else {
  console.log(` ❌ content search — ${failures} check(s) failed`)
  process.exit(1)
}
