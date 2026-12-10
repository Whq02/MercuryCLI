#!/usr/bin/env bun
;(globalThis as Record<string, unknown>).MACRO = { VERSION: '1.0.0' }

import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { seedFirstRun } from '../lib/firstRunSeed.ts'
import { removeScratch } from '../lib/removeScratch.ts'

const FIX = 'the rule is tipPacing in src/screen/tips/tipScheduler.ts: a tip shows only when the wait is over, the next wait is drawn between 5 and 15 minutes when it is shown, and it is counted in tipsHistory only then'
const TIP = 'PACED TIP WORDS'
const scratch = realpathSync(mkdtempSync(join(tmpdir(), 'tip-pacing-')))
const home = join(scratch, 'home')
const project = join(scratch, 'project')
let fail = 0
const check = (label: string, cond: boolean, detail = ''): void => {
  console.log(`  ${cond ? '✓' : '✗'} ${label}${cond ? '' : ` — ${detail} — ${FIX}`}`)
  if (!cond) fail = 1
}

try {
  mkdirSync(project, { recursive: true })
  seedFirstRun(home, [project])
  writeFileSync(join(home, 'settings.json'), JSON.stringify({ activity: { tips: { enabled: true, words: { excludeDefault: true, tips: [TIP] } } } }))
  process.env.HOME = scratch
  process.env.USERPROFILE = scratch
  process.env.MERCURY_CONFIG_DIR = home
  process.chdir(project)
  const { tipPacing, SHORTEST_TIP_WAIT_MS, LONGEST_TIP_WAIT_MS } = await import('../../src/screen/tips/tipScheduler.ts')
  const { enableConfigs, getGlobalConfig } = await import('../../src/platform/settings/config.ts')
  enableConfigs()
  const context = { theme: 'dark' as const }
  const counted = (): boolean => Object.keys(getGlobalConfig().tipsHistory ?? {}).length > 0
  const shown: string[] = []
  const show = (content: string): boolean => {
    shown.push(content)
    return true
  }

  check('the waits are 5 and 15 minutes', SHORTEST_TIP_WAIT_MS === 300_000 && LONGEST_TIP_WAIT_MS === 900_000, `${SHORTEST_TIP_WAIT_MS} and ${LONGEST_TIP_WAIT_MS}`)

  const shortest = tipPacing(0, () => 0)
  await shortest(SHORTEST_TIP_WAIT_MS - 1, context, show)
  check('a turn that starts before the first wait is over shows no tip and counts none', shown.length === 0 && !counted(), JSON.stringify({ shown, counted: counted() }))

  let offered = ''
  await shortest(SHORTEST_TIP_WAIT_MS, context, content => {
    offered = content
    return false
  })
  check('a tip the turn could not show is not counted', offered === TIP && !counted(), JSON.stringify({ offered, counted: counted() }))

  await shortest(SHORTEST_TIP_WAIT_MS, context, show)
  check('the first turn that starts once the wait is over shows one tip and counts it', shown.length === 1 && shown[0] === TIP && counted(), JSON.stringify({ shown, counted: counted() }))

  await shortest(SHORTEST_TIP_WAIT_MS + 1, context, show)
  await shortest(2 * SHORTEST_TIP_WAIT_MS - 1, context, show)
  check('turns inside the next wait show no tip', shown.length === 1, JSON.stringify(shown))

  await shortest(2 * SHORTEST_TIP_WAIT_MS, context, show)
  check('the next wait runs from the turn that showed the tip', shown.length === 2, JSON.stringify(shown))

  const longest = tipPacing(1_000, () => 1)
  const late: string[] = []
  await longest(1_000 + LONGEST_TIP_WAIT_MS - 1, context, content => late.push(content) > 0)
  const before = late.length
  await longest(1_000 + LONGEST_TIP_WAIT_MS, context, content => late.push(content) > 0)
  check('the longest draw holds a tip back for 15 minutes from the session start', before === 0 && late.length === 1, JSON.stringify({ before, after: late.length }))

  const middle = tipPacing(0, () => 0.5)
  const mid: string[] = []
  await middle(600_000 - 1, context, content => mid.push(content) > 0)
  const beforeMiddle = mid.length
  await middle(600_000, context, content => mid.push(content) > 0)
  check('a draw in the middle waits 10 minutes', beforeMiddle === 0 && mid.length === 1, JSON.stringify({ before: beforeMiddle, after: mid.length }))
} finally {
  process.chdir(tmpdir())
  removeScratch(scratch)
}

process.exit(fail)
