#!/usr/bin/env bun
;(globalThis as Record<string, unknown>).MACRO = { VERSION: '1.0.0' }

import { mkdirSync, mkdtempSync, realpathSync, unlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { removeScratch } from '../lib/removeScratch.ts'

const home = realpathSync(mkdtempSync(join(tmpdir(), 'usage-refresh-')))
for (const name of Object.keys(process.env)) if (name.startsWith('MERCURY_')) delete process.env[name]
process.env.HOME = home
process.env.MERCURY_CONFIG_DIR = home

const usage = await import('../../src/daemon/phone-door/usage.ts')
const { sessionFactsDir, sessionFactsPath } = await import('../../src/engine/connector/seatProjections.ts')
const dir = join(home, 'daemon')
const path = sessionFactsPath('first', dir)
const facts = (cost: number) => ({ schema: 1, sessionId: 'first', model: { effective: 'claude-opus-5-5' }, queue: [], usage: { totalCostUSD: cost } })
const total = () => usage.factsOfThisHome(dir)[0]?.usage.totalCostUSD
let failures = 0
function check(label: string, ok: boolean) {
  if (!ok) failures++
  console.log(`  [${ok ? 'PASS' : 'FAIL'}] ${label}${ok ? '' : ' — check the published usage and cold read in phone-door/usage.ts'}`)
}
try {
  mkdirSync(sessionFactsDir(dir), { recursive: true })
  writeFileSync(path, JSON.stringify(facts(1)))
  check('a fresh daemon reads the last saved usage', total() === 1)
  usage.notePublishedUsage(facts(2) as never, dir)
  check('the next refresh uses the publication even before the old file has been replaced', total() === 2)
  writeFileSync(path, '{')
  check('an idle refresh does not reopen a session file after publication', total() === 2)
  unlinkSync(path)
  check('removing a session removes its usage from the next refresh', total() === undefined)
  writeFileSync(path, JSON.stringify(facts(3)))
  check('a new file with the same name gets its own reading', total() === 3)
} finally {
  removeScratch(home)
}
process.exitCode = failures ? 1 : 0
