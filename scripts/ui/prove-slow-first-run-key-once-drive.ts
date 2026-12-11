#!/usr/bin/env bun
import { rmSync } from 'node:fs'
import { join } from 'node:path'
import { posixPtyDriverOrSkip } from '../lib/captureDriver.ts'
import { requireDist, runArtifactArena, type ArenaRun } from '../streaming/artifactArena.ts'

posixPtyDriverOrSkip('first-run-key-once-drive')
const distAt = process.argv.indexOf('--dist')
const distPath = distAt < 0 ? undefined : process.argv[distAt + 1]
if (distPath === undefined) requireDist()

const ENVIRONMENT_KEY = 'fixture-key-000'
const ANOTHER_KEY = 'another-key-111-not-the-environments'
const KEY_CARD = 'An Anthropic API key is set in your environment'
const HINT = 'what to change: the first run decides which cards follow sign in from apiKeyNeedingApproval in src/boot/first-run/Onboarding.tsx; a key pasted at sign in is marked approved by saveApiKey'

let failures = 0
function check(label: string, cond: boolean, detail = ''): void {
  if (!cond) failures++
  console.log(`  [${cond ? 'PASS' : 'FAIL'}] ${label}${!cond && detail ? ` — ${detail.slice(0, 900)}` : ''}`)
}
const section = (t: string): void => console.log('\n' + '─'.repeat(76) + '\n' + t)

type Step = { awaitText: string | string[]; text: string; settleMs?: number }
const toSignIn: Step[] = [
  { awaitText: 'Choose your theme', text: '\r', settleMs: 800 },
  { awaitText: 'sign in · 2/', text: '\x1b[B', settleMs: 800 },
]
const pasteAKey = (key: string): Step[] => [
  { awaitText: '❯ Anthropic', text: '\r' },
  { awaitText: 'API key', text: '\x1b[B', settleMs: 800 },
  { awaitText: '❯ 2.', text: '\r' },
  { awaitText: 'Paste your Anthropic API key', text: key, settleMs: 800 },
  { awaitText: 'Key: ', text: '\r', settleMs: 900 },
]
const NEXT_CARD: Step = { awaitText: '· 3/', text: '', settleMs: 900 }

async function firstRun(steps: Step[]): Promise<{ run: ArenaRun; card: string }> {
  const run = await runArtifactArena({
    turns: [],
    sends: [...steps, NEXT_CARD],
    seconds: 40,
    endOnWalk: true,
    cols: 120,
    rows: 40,
    anchor: null,
    passBootFace: false,
    ...(distPath === undefined ? {} : { distPath }),
    seedHome: dir => rmSync(join(dir, '.config.json')),
  })
  const seen = run.sendLog.find(send => send.step === steps.length)
  return { run, card: (seen?.screen ?? []).map(row => row.replace(/\s+$/, '')).filter(row => row !== '').join('\n') }
}
const railOf = (card: string): string => card.split('\n').find(row => row.includes('theme') && row.includes('trust'))?.replace(/[│]/g, '').trim() ?? ''

section('§1 the environment holds an Anthropic key and the person pastes that same key at sign in: the next card is the guardrails')
const same = await firstRun([...toSignIn, ...pasteAKey(ENVIRONMENT_KEY)])
check('the walk reached the card after sign in', same.card.includes('· 3/'), `the first run did not get past sign in, so nothing below is the fault under test · ${same.run.driverOut.slice(-400)}`)
check('it is the guardrails card, 3 of 4', same.card.includes('guardrails · 3/4') && same.card.includes('Guardrails'), `${HINT} · ${same.card.slice(-700)}`)
check('the card does not ask about the environment\'s key a second time', !same.card.includes(KEY_CARD), `${HINT} · ${same.card.slice(-700)}`)
check('the rail has no key step', railOf(same.card) !== '' && !/\bkey\b/.test(railOf(same.card)), `${HINT} · ${railOf(same.card)}`)

section('§2 the person pastes another key: the card still asks about the environment\'s')
const other = await firstRun([...toSignIn, ...pasteAKey(ANOTHER_KEY)])
check('the card after sign in asks about the environment\'s key, 3 of 5', other.card.includes('key · 3/5') && other.card.includes(KEY_CARD), `${HINT} · ${other.card.slice(-700)}`)

section('§3 the person skips sign in: the card still asks about the environment\'s key')
const skipped = await firstRun([...toSignIn.slice(0, 1), { awaitText: 'sign in · 2/', text: 's', settleMs: 800 }])
check('the card after sign in asks about the environment\'s key, 3 of 5', skipped.card.includes('key · 3/5') && skipped.card.includes(KEY_CARD), `${HINT} · ${skipped.card.slice(-700)}`)

console.log(`\nprove-first-run-key-once-drive: ${failures === 0 ? 'ALL PASS' : `${failures} FAILED`}`)
process.exit(failures === 0 ? 0 : 1)
