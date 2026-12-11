#!/usr/bin/env bun
import { existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { basename, join } from 'node:path'
import { posixPtyDriverOrSkip } from '../lib/captureDriver.ts'
import { grabScreens, requireDist, runArtifactArena } from '../streaming/artifactArena.ts'

posixPtyDriverOrSkip('shell-cd-keeps-project-drive')
requireDist()

const CAPTURE_DIR = process.env.MERCURY_SHELL_CD_CAPTURE_DIR ?? null
if (CAPTURE_DIR) mkdirSync(CAPTURE_DIR, { recursive: true })

let failures = 0
function check(label: string, cond: boolean, detail = ''): void {
  if (!cond) failures++
  console.log(`  [${cond ? 'PASS' : 'FAIL'}] ${label}${!cond && detail ? ` — ${detail.slice(0, 400)}` : ''}`)
}
function section(t: string): void {
  console.log('\n' + '─'.repeat(76) + '\n' + t)
}
const flat = (rows: string[]): string => rows.map(r => r.replace(/\s+$/, '')).join('\n')
const rowsWith = (rows: string[], needle: string): string => rows.filter(r => r.includes(needle)).map(r => r.trim().slice(0, 140)).join(' | ') || `(no row carries "${needle}")`
function dump(label: string, rows: string[] | undefined): void {
  if (!CAPTURE_DIR || rows === undefined) return
  writeFileSync(join(CAPTURE_DIR, `${label}.txt`), flat(rows) + '\n')
}

const ENTER_SCRATCH = 'Enter the scratch folder'
const PRINT_FOLDER = 'Leave a marker in the shell folder'
const PAST_CARD_HOLD_MS = 1000
const SHIFT_TAB = '\x1b[Z'
const AMEND = 'tell Mercury what to do next'
const MARKER = 'here.txt'
const CLOSING = 'All done here.'
const FILE = 'notes.txt'

section("§1 the model's cd moves the shell, never the session: the FILES rail and the folder chip keep the project, the Edit card names the file from the project, and the Bash card still says where the command runs")
const run = await runArtifactArena({
  cols: 120,
  rows: 50,
  seedCwd: { [FILE]: 'alpha line\n' },
  turns: cwd => [
    { kind: 'tool_use', preText: 'Entering the scratch folder.\n', name: 'Bash', input: { command: 'mkdir -p scratch && cd scratch && pwd', description: ENTER_SCRATCH } },
    { kind: 'tool_use', name: 'Read', input: { file_path: join(cwd, FILE) } },
    { kind: 'tool_use', name: 'Edit', input: { file_path: join(cwd, FILE), old_string: 'alpha', new_string: 'beta' } },
    { kind: 'tool_use', name: 'Bash', input: { command: `pwd && touch ${MARKER} && chmod 600 ${MARKER}`, description: PRINT_FOLDER } },
    { kind: 'text', text: CLOSING },
  ],
  sends: [
    { awaitText: 'Type a prompt', text: 'go' },
    { awaitText: '❯ go', text: '\r' },
    { awaitText: ENTER_SCRATCH, settleMs: PAST_CARD_HOLD_MS, text: SHIFT_TAB },
    { awaitText: ENTER_SCRATCH, settleMs: 300, text: '1' },
    { awaitText: 'make this edit', settleMs: 0, text: SHIFT_TAB },
    { awaitText: 'make this edit', settleMs: PAST_CARD_HOLD_MS, text: '1' },
    { awaitText: PRINT_FOLDER, settleMs: PAST_CARD_HOLD_MS, text: '1' },
    { awaitText: [CLOSING, 'ready', 'files ·'], afterPrevMs: 1000, text: '' },
  ],
  anchor: null,
  seconds: 40,
  endOnWalk: true,
  keep: true,
})
try {
  const project = basename(run.paths.cwd)
  const sent = run.sendLog.map(s => Buffer.from(s.b64, 'base64').toString('latin1'))
  check('the drive delivered every send (three cards answered, the turn settled)', sent.length === 8, `not every card was answered and the turn settled; check the Bash and Edit permission cards in src/permissions/cards and the arena driver output. ${sent.length} sends: ${JSON.stringify(sent)} · ${run.driverOut.slice(-300)}`)
  check('shift+Tab on the first Bash card after its hold opens no amend line: the amend line answers Tab alone, and the 1 that followed answered the card', run.sendLog[2] !== undefined && !flat(run.sendLog[3]?.screen ?? []).includes(AMEND) && run.sendLog[4] !== undefined, "shift+Tab is the chat's mode key; the option list's amend toggle must answer Tab alone: the Tab test in src/screen/select/useSelectInput.ts")
  check('shift+Tab as the Edit card paints opens nothing and grants nothing: the card, with no amend line, was still there for the 1 that answered it', run.sendLog[4] !== undefined && flat(run.sendLog[5]?.screen ?? []).includes('make this edit') && !flat(run.sendLog[5]?.screen ?? []).includes(AMEND), "a key meant for the chat must not answer a card as it arrives; the file card's shift+Tab approves every edit for the session: useKeysHeldPastFirstPaint in src/permissions/cards/cardArrival.ts")
  const editCard = run.sendLog[5]?.screen
  const pwdCard = run.sendLog[6]?.screen
  const settled = run.sendLog[7]?.screen
  dump('edit-card', editCard)
  dump('pwd-card', pwdCard)
  dump('settled', settled)
  if (editCard !== undefined && pwdCard !== undefined && settled !== undefined) {
    const editText = flat(editCard)
    const titleAt = editCard.findIndex(r => r.includes('Edit file'))
    const pathRow = (editCard[titleAt + 1] ?? '').replace(/│/g, '').trim()
    check(`after the cd the Edit card names the file from the project — "${FILE}", not a ../ path`, titleAt >= 0 && pathRow === FILE && !editText.includes(`../${FILE}`), `the Edit card must name the file from the project root after a cd; see src/permissions/cards/file-edit/FileEditPermissionRequest.tsx. path row ${JSON.stringify(pathRow)} · ${rowsWith(editCard, FILE)}`)
    check('the FILES rail still names the project while the shell sits in scratch', editCard.some(r => r.includes('files ·') && r.includes(project.slice(0, 12))) && !editCard.some(r => r.includes('files · scratch')), 'a cd inside the Bash tool must not move the session folder shown by the FILES rail; see src/platform/shell/shellExec.ts. rows: ' + rowsWith(editCard, 'files'))
    const cwdAt = pwdCard.findIndex(row => /^\s*│\s+in /.test(row))
    const cwdEnd = pwdCard.findIndex((row, index) => index > cwdAt && row.includes('Do you want to proceed?'))
    const printedCwd = pwdCard.slice(cwdAt, cwdEnd).map(row => row.replace(/^\s*│\s*|\s*│\s*$/g, '')).join('').replace(/^in /, '')
    check('the Bash card says where its command runs — the shell\'s folder, scratch', cwdAt >= 0 && cwdEnd > cwdAt && printedCwd === join(run.paths.cwd, 'scratch'), 'the Bash card must print the shell folder it runs in (scratch); see runFolder in src/permissions/cards/bash/ShellPermissionRequest.tsx and the shell folder in src/platform/shell/shellExec.ts. printed: ' + printedCwd)
    const backHint = process.platform === 'darwin' ? '⇧← back' : 'shift+← back'
    check('the folder chip on the status row keeps the project, not scratch', pwdCard.some(r => (r.includes('esc interrupts') || r.includes(backHint)) && r.includes(project.slice(0, 12)) && !/\bscratch\b/.test(r)), 'the folder chip on the status row must keep the project folder after a cd; the shell folder must not become the session folder (src/platform/shell/shellExec.ts). rows: ' + rowsWith(pwdCard, backHint))
    const settledText = flat(settled)
    check('the turn settled (the closing text landed)', settledText.includes(CLOSING), 'the turn did not settle with the closing text; check the arena capture with MERCURY_SHELL_CD_CAPTURE_DIR. rows: ' + rowsWith(settled, 'done'))
    check('the turn settled with the folder chip on the project', settled.some(r => r.includes('ready') && r.includes(project.slice(0, 12)) && !/\bscratch\b/.test(r)), 'the folder chip must keep the project folder when the turn settles; the shell folder must not become the session folder (src/platform/shell/shellExec.ts). rows: ' + rowsWith(settled, 'ready'))
  }
  check('the shell\'s folder persisted between the two commands: the marker landed in scratch, not in the project root', existsSync(join(run.paths.cwd, 'scratch', MARKER)) && !existsSync(join(run.paths.cwd, MARKER)), `the shell folder set by cd must persist to the next Bash command (src/platform/shell/shellExec.ts) without moving the session root. ${join(run.paths.cwd, 'scratch', MARKER)} exists=${existsSync(join(run.paths.cwd, 'scratch', MARKER))}`)
  const [final] = grabScreens(run, 120, 50, [-1])
  dump('final', final!.rows)
  check('the session root never moved: the FILES rail reads the project at the end', final!.rows.some(r => r.includes('files ·') && r.includes(project.slice(0, 12))), 'a cd inside the Bash tool must not move the session folder shown by the FILES rail; see src/platform/shell/shellExec.ts. rows: ' + rowsWith(final!.rows, 'files'))
} finally {
  run.cleanup()
}

console.log(`\n${failures === 0 ? '✅ shell-cd-keeps-project PROVEN' : `❌ ${failures} FAILURE(S)`}`)
process.exit(failures === 0 ? 0 : 1)
