#!/usr/bin/env bun
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { posixPtyDriverOrSkip } from '../lib/captureDriver.ts'
import { grabScreens, nodeBinPath, requireDist, runArtifactArena, type ArenaRun } from '../streaming/artifactArena.ts'
import { searchPath } from '../lib/platformPath.ts'
import { keyHintLabel } from '../../src/screen/widgets/keyHintLabel.ts'

posixPtyDriverOrSkip('keybindings-editor-safe')
requireDist()

const COLS = 80
const ROWS = 30
const ANSWER = 'Still here.'
const TOAST_BUDGET = 61
const AFTER_TERMINAL_WATCH_MS = 34_000
const LATE_KEYS = 'typed after the watch'

let failures = 0
function failureWhere(label: string): string {
  if (/terminal watch|never exited on its own/.test(label)) return ' — to fix: watchTheTerminal in src/platform/processes/gracefulShutdown.ts asks terminalInput() in src/platform/processes/process.ts for the stream the session reads, and the screen moves that to its fresh reader in src/screen/renderer/instance/stdin.ts'
  if (/stdin|hangup|terminal gone|re-armed|seam raised|fresh reader/.test(label)) return ' — to fix: the stdin hand-back after an editor child in src/screen/composer/promptEditor.ts and src/screen/renderer/instance/stdin.ts (suspendStdin and the stdin recovery lines)'
  if (/editor|receipt|refusal/.test(label)) return ' — to fix: the refusal and receipt wording in src/platform/editor/externalEditor.ts (editorRefusalLine) and src/commands/keybindings/keybindings.ts'
  return ' — to fix: the /keybindings command in src/commands/keybindings/keybindings.ts, or run the drive again with the built bundle (bun run build.ts)'
}
const flat = (rows: string[] | undefined): string => (rows ?? []).map(r => r.replace(/\s+$/, '')).join('\n')
const words = (rows: string[] | undefined): string => flat(rows).replace(/\s+/g, ' ')

const scratchBin = join(process.env.TMPDIR ?? '/tmp', `kb-editor-safe-bin-${process.pid}`)
mkdirSync(scratchBin, { recursive: true })
const quick = join(scratchBin, 'qedit')
writeFileSync(quick, '#!/bin/sh\nexit 0\n')
chmodSync(quick, 0o755)
const emptyBin = join(scratchBin, 'empty')
mkdirSync(emptyBin, { recursive: true })

function debugLines(run: ArenaRun, pattern: RegExp): string[] {
  const dir = join(run.paths.home, '.mercury', 'debug')
  if (!existsSync(dir)) return []
  const out: string[] = []
  for (const f of readdirSync(dir)) {
    if (!f.endsWith('.txt')) continue
    for (const line of readFileSync(join(dir, f), 'utf8').split('\n')) if (pattern.test(line)) out.push(line.trim())
  }
  return out
}

async function leg(title: string, tag: string, env: Record<string, string>, receipt: string): Promise<string[]> {
  const lines = ['\n' + '─'.repeat(76) + '\n' + title]
  const check = (label: string, cond: boolean, detail = ''): void => {
    if (!cond) failures++
    lines.push(`  [${cond ? 'PASS' : 'FAIL'}] ${label}${!cond && detail ? ` — ${detail.slice(0, 600)}` : ''}${cond ? '' : failureWhere(label)}`)
  }
  const refusedBeforeSpawn = env.MERCURY_EDITOR_HANDOVER_FAULT === undefined && env.EDITOR !== 'qedit'
  const run = await runArtifactArena({
    cols: COLS,
    rows: ROWS,
    turns: [{ kind: 'text', text: ANSWER }],
    sends: [
      { awaitText: 'Type a prompt', text: '/keybindings' },
      { awaitText: '/keybindings', afterPrevMs: 300, text: '\r' },
      { awaitText: receipt, text: 'say hello' },
      { awaitText: 'say hello', afterPrevMs: 300, text: '\r' },
      { awaitText: [ANSWER, 'say hello'], afterPrevMs: 800, text: '' },
      ...(refusedBeforeSpawn ? [] : [`${AFTER_TERMINAL_WATCH_MS}:${LATE_KEYS}`]),
    ],
    anchor: null,
    seconds: 50,
    endOnWalk: refusedBeforeSpawn,
    keep: true,
    extraEnv: { DEBUG: '1', ...env },
  })
  try {
    const sent = run.sendLog.length
    check(`${tag}: the drive delivered every send (the receipt painted, the prompt was typed, the answer landed)`, sent === (refusedBeforeSpawn ? 5 : 6), `${sent} sends · ${run.driverOut.slice(-300)}`)
    const afterReceipt = run.sendLog[2]?.screen
    const receiptRow = (afterReceipt ?? []).find(r => r.includes(receipt.slice(0, 24)))
    const start = receiptRow?.indexOf(receipt) ?? -1
    const after = start < 0 ? null : receiptRow!.slice(start + receipt.length).trimEnd()
    const wholeRow = after === '' || (after !== null && after.startsWith(' ') && after.trimStart() === keyHintLabel('⇧← sessions'))
    check(`${tag}: the receipt stands whole on one row at ${COLS} columns, followed only by the optional sessions hint — "${receipt}"`, wholeRow, flat(afterReceipt))
    check(`${tag}: the receipt fits the footer toast at ${COLS} columns (${receipt.length} ≤ ${TOAST_BUDGET})`, receipt.length <= TOAST_BUDGET)
    const [final] = grabScreens(run, COLS, ROWS, [-1])
    check(`${tag}: the session is alive afterwards — a prompt still answers (${ANSWER})`, words(final!.rows).includes(ANSWER) && words(final!.rows).includes('say hello'), flat(final!.rows))
    const ended = run.outcome.report?.ended
    check(`${tag}: the product never exited on its own during the drive`, ended === 'deadline' || ended === 'walked', JSON.stringify(run.outcome))
    const handovers = debugLines(run, /suspendStdin: removed/)
    const refused = debugLines(run, /editor refused before any spawn|is not an editor|is not on PATH/)
    if (refusedBeforeSpawn) {
      check(`${tag}: the terminal was never handed to a child (no stdin handover in the log) — the refusal came before any spawn`, handovers.length === 0, handovers.join(' | '))
      void refused
    } else {
      check(`${tag}: the editor really ran (one stdin handover in the log)`, handovers.length >= 1, handovers.join(' | '))
      const fault = env.MERCURY_EDITOR_HANDOVER_FAULT
      const raised = debugLines(run, new RegExp(`MERCURY_EDITOR_HANDOVER_FAULT=${fault}: raising`))
      check(`${tag}: the seam raised the simulated console fault after the hand-back`, raised.length === 1, raised.join(' | '))
      const notHangup = debugLines(run, /while the terminal was lent to an editor — the terminal is still here/)
      check(`${tag}: the stdin fault was read as the hand-off's doing, never as a hangup (the session stayed)`, notHangup.length >= 1, debugLines(run, /terminal gone|stdin/).join(' | '))
      const gone = debugLines(run, /terminal gone: stdin read/)
      check(`${tag}: no "terminal gone" line — the hangup shutdown never ran`, gone.length === 0, gone.join(' | '))
      const recovered = debugLines(run, fault === 'read' ? /stdin recovery after read EIO: the reader was destroyed by the hand-off — a fresh reader on the same terminal takes over/ : /stdin recovery after setRawMode EIO: input re-armed/)
      check(`${tag}: input was re-armed (${fault === 'read' ? 'a fresh reader took over the destroyed one' : 'raw mode re-armed on the same reader'})`, recovered.length >= 1, debugLines(run, /stdin recovery|stdin reader moved/).join(' | '))
      check(`${tag}: keys typed ${AFTER_TERMINAL_WATCH_MS / 1000} s in, after the terminal watch has looked once, reach the composer`, words(final!.rows).includes(LATE_KEYS), flat(final!.rows))
    }
  } finally {
    run.cleanup()
  }
  return lines
}
const say = (lines: string[]): void => {
  for (const line of lines) console.log(line)
}

say(await leg('§1 VISUAL=true — the value Mercury\'s own tool shell hands to every child, the Windows box\'s F39W-14C-12: refused in words before any spawn; the session lives on', 'true', { VISUAL: 'true', EDITOR: 'true' }, 'VISUAL=true is not an editor — set VISUAL to an editor'))

say(await leg('§2 EDITOR names an executable that is nowhere — refused in words before any spawn', 'missing', { EDITOR: 'nosuch-editor-9000' }, 'EDITOR=nosuch-edito… is not on PATH — set EDITOR to an editor'))

say(await leg('§3 EDITOR and VISUAL empty, no editor on PATH — read as unset; the by-hand road is named, nothing is spawned', 'empty', { EDITOR: '', VISUAL: '', PATH: searchPath(emptyBin, dirname(nodeBinPath())) }, 'EDITOR is unset — edit ~/.mercury/keybindings.json by hand'))

for (const lines of await Promise.all([
  leg('§4 a script that exits at once (the Windows shape of a lent console: the child returns and the stdin reader dies with a read error) — the receipt names it; the session survives the fault and a fresh reader takes the next keys', 'quick-read-fault', { EDITOR: 'qedit', PATH: searchPath('/usr/bin', '/bin', dirname(nodeBinPath()), scratchBin), MERCURY_EDITOR_HANDOVER_FAULT: 'read' }, 'EDITOR=qedit returned at once; set an editor that waits'),
  leg('§5 the same script, the other fault shape (the raw-mode re-arm fails on the console after the hand-back) — the session survives and re-arms', 'quick-mode-fault', { EDITOR: 'qedit', PATH: searchPath('/usr/bin', '/bin', dirname(nodeBinPath()), scratchBin), MERCURY_EDITOR_HANDOVER_FAULT: 'mode' }, 'EDITOR=qedit returned at once; set an editor that waits'),
])) say(lines)

console.log(`\n${failures === 0 ? '✅ keybindings-editor-safe PROVEN' : `❌ ${failures} FAILURE(S)`}`)
process.exit(failures === 0 ? 0 : 1)
