#!/usr/bin/env bun
;(globalThis as Record<string, unknown>).MACRO = { VERSION: '1.0.0' }
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const home = mkdtempSync(join(tmpdir(), 'logins-intro-'))
process.env.MERCURY_CONFIG_DIR = home
process.env.MERCURY_LOCAL_PROBE_TARGETS = 'none'
process.env.ANTHROPIC_API_KEY = 'proof-key-ci-gate-not-a-real-key'

let failures = 0
function check(label: string, cond: boolean, detail = ''): void {
  if (!cond) failures++
  console.log(`  [${cond ? 'PASS' : 'FAIL'}] ${label}${!cond && detail ? ` — ${detail}` : ''}`)
}

const { ADD_ENDPOINT_ROW_VALUE, connectableLoginFamilyCount, loginFamilyInitialFocus, loginFamilyRows } = await import('../../src/models/sign-in/flow-cards/loginFamilyRows.ts')
const { SIGN_IN_WORDS } = await import('../../src/boot/first-run/Onboarding.tsx')

try {
  const intro = SIGN_IN_WORDS.intro
  const rows = loginFamilyRows({ engineLegs: true })
  const connect = rows.filter(row => row.value !== 'openai' && row.value !== 'anthropic' && row.value !== ADD_ENDPOINT_ROW_VALUE)
  console.log(`  intro: ${intro}`)
  check('the opening sentence says how many other providers the list below it carries, counted from the list itself', intro === `Use a Claude or OpenAI subscription, usage-based billing, or connect one of the ${connect.length} other providers listed below.`, `${intro} — make the sign-in intro (signInIntro in src/boot/first-run/Onboarding.tsx) say connectableLoginFamilyCount from src/models/sign-in/flow-cards/loginFamilyRows.ts`)
  check('the count is every row of the list but the OpenAI and Anthropic rows the sentence names first and the add-endpoint row, which is no provider', connectableLoginFamilyCount() === rows.length - 3 && rows.some(row => row.value === 'openai') && rows.some(row => row.value === 'anthropic') && rows.some(row => row.value === ADD_ENDPOINT_ROW_VALUE), `${connectableLoginFamilyCount()} of ${rows.length} — count the rows of loginFamilyRows in connectableLoginFamilyCount (src/models/sign-in/flow-cards/loginFamilyRows.ts)`)
  check('the sentence names no family of the list, so it stays one sentence however long the list grows', connect.every(row => !intro.includes(row.label.split(' — ')[0]!)), `${intro} — signInIntro in src/boot/first-run/Onboarding.tsx must not list the family names`)
  const LAST = 'loginFamilyRows in src/models/sign-in/flow-cards/loginFamilyRows.ts puts the TensorFold row behind every provider row, whatever its kind'
  const plain = rows.map(row => row.value).join('|')
  for (const offer of [
    { kind: 'install', label: 'Qwen3.8 27B', place: 'mac' },
    { kind: 'ready', label: 'Qwen3.8 27B', place: 'gpu' },
    { kind: 'served', model: 'qwen3.8-27b', version: '1.2.2' },
    { kind: 'host' },
  ] as const) {
    const offered = loginFamilyRows({ engineLegs: true, tensorfold: offer })
    const values = offered.map(row => row.value)
    check(`with a TensorFold offer (${offer.kind}) its row is the list's last, behind every provider row, and the rows above it are the list's own in their order`, values[values.length - 1] === 'tensorfold' && values.slice(0, -1).join('|') === plain && values[0] === 'openai', `${values.join('|')} — change: ${LAST}`)
    check(`with a TensorFold offer (${offer.kind}) the list opens with its cursor on the first provider, not on TensorFold`, loginFamilyInitialFocus(offered, undefined) === 'openai', `${String(loginFamilyInitialFocus(offered, undefined))} — change: ${LAST}`)
  }
  check('with a TensorFold offer the first-run sentence counts one more', connectableLoginFamilyCount(true) === connectableLoginFamilyCount() + 1, `${connectableLoginFamilyCount(true)} — count the TensorFold offer in connectableLoginFamilyCount (src/models/sign-in/flow-cards/loginFamilyRows.ts)`)
} finally {
  rmSync(home, { recursive: true, force: true })
}

console.log(failures ? `\n❌ logins intro roster: ${failures} FAILED` : '\n✅ logins intro roster: ALL PASS')
process.exit(failures ? 1 : 0)
