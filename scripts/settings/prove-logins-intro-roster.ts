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

const { connectableLoginFamilyCount, firstRunLoginFamilyRows, loginFamilyInitialFocus, loginFamilyRows } = await import('../../src/models/sign-in/flow-cards/loginFamilyRows.ts')
const { SIGN_IN_WORDS } = await import('../../src/boot/first-run/Onboarding.tsx')

try {
  const intro = SIGN_IN_WORDS.intro
  const rows = loginFamilyRows({ engineLegs: true })
  const firstRun = firstRunLoginFamilyRows(rows)
  const connect = firstRun.filter(row => row.value !== 'openai' && row.value !== 'anthropic')
  console.log(`  intro: ${intro}`)
  check('the opening sentence says how many other providers the list below it carries, counted from the list itself', intro === `Use a Claude or OpenAI subscription, usage-based billing, or connect one of the ${connect.length} other providers listed below.`, `${intro} — make the sign-in intro (SIGN_IN_WORDS.intro in src/boot/first-run/Onboarding.tsx) say connectableLoginFamilyCount from src/models/sign-in/flow-cards/loginFamilyRows.ts`)
  check('the count is every row of the first-run list but the OpenAI and Anthropic rows the sentence names first', connectableLoginFamilyCount() === firstRun.length - 2 && firstRun.some(row => row.value === 'openai') && firstRun.some(row => row.value === 'anthropic'), `${connectableLoginFamilyCount()} of ${firstRun.length} — count the rows of firstRunLoginFamilyRows in connectableLoginFamilyCount (src/models/sign-in/flow-cards/loginFamilyRows.ts)`)
  check('the sentence names no family of the list, so it stays one sentence however long the list grows', connect.every(row => !intro.includes(row.label.split(' — ')[0]!)), `${intro} — SIGN_IN_WORDS.intro in src/boot/first-run/Onboarding.tsx must not list the family names`)
  check('the list opens with its cursor on the first provider', loginFamilyInitialFocus(rows, undefined) === 'openai' && rows[0]!.value === 'openai', String(loginFamilyInitialFocus(rows, undefined)))
} finally {
  rmSync(home, { recursive: true, force: true })
}

console.log(failures ? `\n❌ logins intro roster: ${failures} FAILED` : '\n✅ logins intro roster: ALL PASS')
process.exit(failures ? 1 : 0)
