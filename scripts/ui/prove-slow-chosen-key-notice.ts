#!/usr/bin/env bun
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { posixPtyDriverOrSkip } from '../lib/captureDriver.ts'
import { grabScreens, requireDist, runArtifactArena } from '../streaming/artifactArena.ts'

posixPtyDriverOrSkip('chosen-key-notice')
requireDist()

const COLS = 100
const ROWS = 30
const LOGIN_KEY = 'login-key-pasted-at-sign-in-000'
const NOTICE = "is being used instead of Mercury's own login key"

let failures = 0
function check(label: string, cond: boolean, detail = ''): void {
  if (!cond) failures++
  console.log(`  [${cond ? 'PASS' : 'FAIL'}] ${label}${cond ? '' : ` — ${detail.slice(0, 900)} — to fix: the api-key-conflict notice in src/screen/status-notices/statusNoticeDefinitions.tsx and chosenEnvironmentApiKey in src/models/sign-in/credentials/auth.ts`}`)
}

type Send = { awaitText: string | string[]; afterPrevMs?: number; text: string }
const CARD = 'Use this key for Anthropic usage-based billing?'
const NOTICE_WOULD_SHOW_MS = 4000

async function chatScreen(answer: Send[], env: Record<string, string>, opened: Send): Promise<{ sends: number; words: string }> {
  const sends: Send[] = [...answer, opened]
  const run = await runArtifactArena({
    cols: COLS,
    rows: ROWS,
    turns: [{ kind: 'text', text: 'Hello.' }],
    sends,
    anchor: null,
    seconds: 20,
    endOnWalk: true,
    keep: true,
    seedHome: configDir => {
      const file = join(configDir, '.config.json')
      writeFileSync(file, JSON.stringify({ ...(JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>), primaryApiKey: LOGIN_KEY, customApiKeyResponses: { approved: [], rejected: [] } }))
    },
    extraEnv: env,
  })
  try {
    const [final] = grabScreens(run, COLS, ROWS, [-1])
    return { sends: run.sendLog.length - answer.length, words: final!.rows.map(row => row.trim()).join(' ').replace(/\s+/g, ' ') }
  } finally {
    run.cleanup()
  }
}

console.log('\n§1 a login key is saved, and the person answers Yes to the key in the environment: the chat opens without the notice')
const chosen = await chatScreen([{ awaitText: CARD, text: '\x1b[A' }, { awaitText: '❯ 1. Yes, use it', afterPrevMs: 300, text: '\r' }], {}, { awaitText: 'Type a prompt', afterPrevMs: NOTICE_WOULD_SHOW_MS, text: '' })
check('chosen: the card was answered Yes and the chat opened', chosen.sends === 1, chosen.words)
check('chosen: the chat does not tell the person to unset the key they chose', chosen.sends === 1 && !chosen.words.includes(NOTICE), chosen.words)

console.log('\n§2 a login key is saved, the person answers No, and under CI=1 the key in the environment is used all the same: the notice names it')
const refused = await chatScreen([{ awaitText: '❯ 2. No, ignore it', text: '\r' }], { CI: '1' }, { awaitText: ['Type a prompt', NOTICE], text: '' })
check('refused: the card was answered No and the chat opened', refused.sends === 1, refused.words)
check('refused: the notice says ANTHROPIC_API_KEY is used in place of the login key', refused.words.includes(`ANTHROPIC_API_KEY ${NOTICE}`), refused.words)

console.log(`\n${failures === 0 ? '✅ chosen-key-notice PROVEN' : `❌ ${failures} FAILURE(S)`}`)
process.exit(failures === 0 ? 0 : 1)
