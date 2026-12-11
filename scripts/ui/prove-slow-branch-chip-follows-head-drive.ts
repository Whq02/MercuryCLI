#!/usr/bin/env bun
import { execFileSync } from 'node:child_process'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { posixPtyDriverOrSkip } from '../lib/captureDriver.ts'
import { grabScreens, requireDist, runArtifactArena } from '../streaming/artifactArena.ts'

posixPtyDriverOrSkip('branch-chip-follows-head-drive')
requireDist()

const CAPTURE_DIR = process.env.MERCURY_BRANCH_CHIP_CAPTURE_DIR ?? null
if (CAPTURE_DIR) mkdirSync(CAPTURE_DIR, { recursive: true })

let failures = 0
function check(label: string, cond: boolean, detail = ''): void {
  if (!cond) failures++
  console.log(`  [${cond ? 'PASS' : 'FAIL'}] ${label}${!cond && detail ? ` — ${detail.slice(0, 500)}` : ''}`)
}
function section(t: string): void {
  console.log('\n' + '─'.repeat(76) + '\n' + t)
}
const flat = (rows: string[]): string => rows.map(r => r.replace(/\s+$/, '')).join('\n')
const chipRows = (rows: string[]): string => rows.filter(r => r.includes('⌥')).map(r => r.trim().slice(0, 140)).join(' | ') || '(no row carries a branch chip)'
function dump(label: string, rows: string[] | undefined): void {
  if (!CAPTURE_DIR || rows === undefined) return
  writeFileSync(join(CAPTURE_DIR, `${label}.txt`), flat(rows) + '\n')
}

const SWITCH = 'Start the feature branch'
const CLOSING = 'The work now sits on the feature branch.'
const CAUSE = 'the branch chip must follow HEAD while the session is open: useFocusedWorkspaceBranch in src/screen/focused-session/useFocusedWorkspaceBranch.ts re-reads the branch when the repository HEAD moves'

async function leg(cols: number, rows: number): Promise<void> {
  const size = `${cols}x${rows}`
  section(`§ ${size}: the model runs git checkout -b feature in its turn; once the turn has ended the branch chip reads feature, not main`)
  const run = await runArtifactArena({
    cols,
    rows,
    seedCwd: { 'README.md': '# scratch repository\n' },
    seedHome: (_configDir, cwd) => {
      const git = (...args: string[]): void => {
        execFileSync('git', ['-c', 'user.email=proof@example.invalid', '-c', 'user.name=proof', ...args], { cwd, stdio: 'ignore' })
      }
      git('init', '-q', '-b', 'main')
      git('add', '-A')
      git('commit', '-q', '-m', 'scratch repository')
    },
    turns: [
      { kind: 'tool_use', preText: 'Making the branch.\n', name: 'Bash', input: { command: 'git checkout -b feature', description: SWITCH } },
      { kind: 'text', text: CLOSING },
    ],
    sends: [
      { awaitText: 'Type a prompt', text: 'go' },
      { awaitText: '❯ go', text: '\r' },
      { awaitText: SWITCH, afterPrevMs: 600, text: '1' },
      { awaitText: [CLOSING, 'ready'], settleMs: 2500, text: '' },
    ],
    anchor: null,
    seconds: 40,
    keep: true,
  })
  try {
    check(`${size}: the drive delivered every send (the Bash card answered, the turn settled)`, run.sendLog.length === 4, `not every step ran; check the arena driver output. ${run.sendLog.length} sends · ${run.driverOut.slice(-300)}`)
    const before = run.sendLog[0]?.screen
    const settled = run.sendLog[3]?.screen
    dump(`${size}-before`, before)
    dump(`${size}-settled`, settled)
    const head = execFileSync('git', ['rev-parse', '--abbrev-ref', 'HEAD'], { cwd: run.paths.cwd, encoding: 'utf8' }).trim()
    check(`${size}: the turn moved the repository to the feature branch (git rev-parse says ${head})`, head === 'feature', 'the scripted Bash call did not run; check the Bash permission card in src/permissions/cards/bash and the arena capture')
    if (before !== undefined) {
      check(`${size}: before the prompt the branch chip reads main`, before.some(r => r.includes('⌥ main')), `rows: ${chipRows(before)}`)
    }
    if (settled !== undefined) {
      check(`${size}: the turn ended (its closing words are on screen)`, flat(settled).includes(CLOSING), `rows: ${flat(settled).slice(-400)}`)
      check(`${size}: once the turn has ended the branch chip reads feature, and no chip reads main`, settled.some(r => r.includes('⌥ feature')) && !settled.some(r => r.includes('⌥ main')), `${CAUSE}. rows: ${chipRows(settled)}`)
    }
    const [final] = grabScreens(run, cols, rows, [-1])
    dump(`${size}-final`, final!.rows)
    check(`${size}: at the end of the drive the branch chip still reads feature`, final!.rows.some(r => r.includes('⌥ feature')) && !final!.rows.some(r => r.includes('⌥ main')), `${CAUSE}. rows: ${chipRows(final!.rows)}`)
  } finally {
    run.cleanup()
  }
}

await leg(120, 50)
await leg(80, 24)

console.log(`\n${failures === 0 ? '✅ branch-chip-follows-head PROVEN' : `❌ ${failures} FAILURE(S)`}`)
process.exit(failures === 0 ? 0 : 1)
