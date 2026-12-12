#!/usr/bin/env bun
import { spawn } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { BOOT_FACE_READY } from '../lib/bootFace.ts'
import { builtDist } from '../lib/builtProduct.ts'
import { captureDriverOrExit, captureEngineEntry, resolveCaptureArgv0, vshotBudgetMs } from '../lib/captureDriver.ts'
import { handoffTurn, startFixtureApi } from '../lib/fixtureApi.ts'
import { nodeBinPath } from '../lib/nodeBin.ts'
import { removeScratch } from '../lib/removeScratch.ts'
import { personEnv, place } from '../lib/windowDrive.ts'

const driver = captureDriverOrExit()
const ROOT = resolve(import.meta.dir, '../..')
const WINDOWS = process.platform === 'win32'
const MOUSE_ON = ['1000h', '1002h', '1003h', '1006h']
const MOUSE_OFF = ['1006l', '1003l', '1002l', '1000l']
const ARM = WINDOWS ? ['1007l', ...MOUSE_ON] : [...MOUSE_ON, '1007h']
const SWITCH_OFF = WINDOWS ? [...MOUSE_OFF, '1007h'] : MOUSE_OFF
const SWITCH_ON = WINDOWS ? ['1007l', ...MOUSE_ON] : MOUSE_ON
const TRACKING_ON = WINDOWS ? ['1000', '1002', '1003', '1006', '1049'] : ['1000', '1002', '1003', '1006', '1007', '1049']
const TRACKING_OFF = ['1007', '1049']
const MODES_HINT = 'the modes come from armScrollInput and switchScrollInput in src/screen/renderer/termio/dec.ts, which the entry (src/screen/renderer/elements/AlternateScreen.tsx), the re-entries (src/screen/renderer/root/screen-session.ts) and the switch of mouse tracking (setMouseTrackingEnabled in src/screen/renderer/instance/alt-screen.ts) write'
const KEYS_HINT = 'Up and Down become wheel notches only by resolveAlternateScrollIntent in src/screen/renderer/termio/alternateScrollPolicy.ts, and only while mouse tracking is off; while it is on they reach the composer as keys'
const ROWS = 70
const PROMPT = 'show seventy rows'
const REPLY = Array.from({ length: ROWS }, (_, index) => `- row ${String(index + 1).padStart(2, '0')} of ${ROWS}`).join('\n')
const LAST_ROW = `row ${ROWS} of ${ROWS}`
const UP = '\x1b[A'
const DOWN = '\x1b[B'
const wheel = (button: 64 | 65, notches: number): string => `\x1b[<${button};60;10M`.repeat(notches)

type Send = { awaitText?: string; awaitPattern?: string; requireAwait?: boolean; awaitSettleTicks?: number; afterPrevTicks?: number; data: string; mark?: string }
type Grid = Array<Array<{ c?: string }>>
type Capture = { grid?: Grid; marks?: Array<{ label: string; grid: Grid }>; sendReceipts?: Array<{ atTick: number }>; endReason?: string }

const STEPS: Array<[string, Send]> = [
  ['face', { awaitText: '↑↓', awaitPattern: BOOT_FACE_READY, requireAwait: true, awaitSettleTicks: 2, data: '\r' }],
  ['prompt', { awaitText: 'Type a prompt', requireAwait: true, awaitSettleTicks: 2, data: PROMPT }],
  ['send', { awaitText: PROMPT, requireAwait: true, awaitSettleTicks: 1, data: '\r' }],
  ['answered', { awaitText: LAST_ROW, requireAwait: true, awaitSettleTicks: 4, data: 'aaa\\' }],
  ['newline', { awaitText: 'aaa\\', requireAwait: true, awaitSettleTicks: 1, data: '\r' }],
  ['second line', { afterPrevTicks: 3, data: 'bbb' }],
  ['draft', { awaitText: 'bbb', requireAwait: true, awaitSettleTicks: 2, data: UP }],
  ['letter', { afterPrevTicks: 3, data: 'Q' }],
  ['draft up', { awaitText: 'Q', awaitPattern: '(aaa|bbb)Q', requireAwait: true, awaitSettleTicks: 2, data: '\x03', mark: 'draft-up' }],
  ['empty', { awaitText: 'Type a prompt', requireAwait: true, awaitSettleTicks: 18, data: UP, mark: 'empty' }],
  ['recalled', { afterPrevTicks: 4, data: '\x03', mark: 'recalled' }],
  ['wheel up', { awaitText: 'Type a prompt', requireAwait: true, awaitSettleTicks: 18, data: wheel(64, 4), mark: 'before-wheel' }],
  ['wheel down', { afterPrevTicks: 6, data: wheel(65, 12), mark: 'wheeled' }],
  ['mouse off', { afterPrevTicks: 6, data: '/mouse off' }],
  ['switch off', { awaitText: '/mouse off', requireAwait: true, awaitSettleTicks: 2, data: '\r' }],
  ['arrows up', { awaitText: 'mouse capture OFF', requireAwait: true, awaitSettleTicks: 4, data: UP.repeat(4), mark: 'tracking-off' }],
  ['arrows down', { afterPrevTicks: 6, data: DOWN.repeat(12), mark: 'arrowed' }],
  ['mouse on', { afterPrevTicks: 6, data: '/mouse on' }],
  ['switch on', { awaitText: '/mouse on', requireAwait: true, awaitSettleTicks: 2, data: '\r' }],
  ['resize', { awaitText: 'mouse capture ON', requireAwait: true, awaitSettleTicks: 4, data: '', mark: 'resize' }],
  ['editor draft', { afterPrevTicks: 15, data: 'ccc' }],
  ['chord', { awaitText: 'ccc', requireAwait: true, awaitSettleTicks: 2, data: '\x18' }],
  ['editor', { afterPrevTicks: 1, data: '\x05' }],
  ['editor back', { afterPrevTicks: 15, data: '\x03', mark: 'editor-back' }],
  ['exit', { awaitText: 'press ctrl+c again to close Mercury', requireAwait: true, awaitSettleTicks: 1, data: '\x03' }],
]

const screenText = (grid: Grid | undefined): string => (grid ?? []).map(row => row.map(cell => cell.c ?? ' ').join('').trimEnd()).join('\n')
const tail = (screen: string): string => screen.split('\n').filter(Boolean).slice(-6).join(' / ')
const topRow = (screen: string): number => Math.min(...[...screen.matchAll(new RegExp(`row (\\d+) of ${ROWS}`, 'g'))].map(found => Number(found[1])))
const words = (tokens: readonly string[]): string => (tokens.length === 0 ? 'nothing' : tokens.map(token => `?${token}`).join(' '))
const same = (got: readonly string[], want: readonly string[]): boolean => got.length === want.length && got.every((token, index) => token === want[index])
const holds = (tokens: readonly string[], run: readonly string[]): boolean => tokens.some((_, at) => same(tokens.slice(at, at + run.length), run))

function composer(screen: string): string {
  const lines = screen.split('\n')
  const top = lines.findIndex(line => line.startsWith('│❯'))
  if (top < 0) return ''
  const end = lines.findIndex((line, index) => index > top && line.startsWith('╰'))
  return lines.slice(top, end < 0 ? undefined : end).map(line => line.replace(/^│/, '').replace(/│$/, '').trimEnd()).join(' / ')
}

function modesSet(tokens: readonly string[]): string[] {
  const set = new Set<string>()
  for (const token of tokens) {
    if (token.endsWith('h')) set.add(token.slice(0, -1))
    else set.delete(token.slice(0, -1))
  }
  return [...set].sort()
}

function modeTokens(bytes: string): string[] {
  return [...bytes.matchAll(/\x1b\[\?([\d;]+)([hl])/g)]
    .flatMap(found => found[1]!.split(';').map(mode => `${mode}${found[2]}`))
    .filter(token => /^(1000|1002|1003|1006|1007|1049)[hl]$/.test(token))
}

function teeFrames(path: string): Array<{ tick: number; bytes: Buffer }> {
  const frames: Array<{ tick: number; bytes: Buffer }> = []
  if (!existsSync(path)) return frames
  const all = readFileSync(path)
  for (let at = 0; at + 8 <= all.length; ) {
    const length = all.readUInt32BE(at + 4)
    frames.push({ tick: all.readUInt32BE(at), bytes: all.subarray(at + 8, at + 8 + length) })
    at += 8 + length
  }
  return frames
}

function afterLast(tokens: readonly string[], token: string): string[] {
  const at = tokens.lastIndexOf(token)
  return at < 0 ? [] : tokens.slice(at + 1)
}

const SCRATCH = realpathSync(mkdtempSync(join(tmpdir(), 'up-and-down-stay-keys-')))
let failures = 0
const check = (label: string, ok: boolean, detail = ''): void => {
  if (!ok) failures++
  console.log(`  [${ok ? 'PASS' : 'FAIL'}] ${label}${!ok && detail ? ` — ${detail}` : ''}`)
}

try {
  const at = place(SCRATCH, 'window')
  const editorRan = join(SCRATCH, 'editor-ran')
  const editorScript = join(SCRATCH, 'editor.cjs')
  writeFileSync(editorScript, `require('node:fs').writeFileSync(${JSON.stringify(editorRan)}, 'ran')\n`)
  const editor = `"${nodeBinPath()}" "${editorScript}"`
  const capturePath = join(SCRATCH, 'capture.json')
  const configPath = join(SCRATCH, 'config.json')
  const teePath = join(SCRATCH, 'tee.bin')
  const api = await startFixtureApi([{ kind: 'text', text: REPLY }, handoffTurn()])
  writeFileSync(configPath, JSON.stringify({
    argv: [resolveCaptureArgv0(nodeBinPath(), driver), builtDist()],
    cwd: at.work,
    cols: 120,
    rows: 40,
    total: 900,
    out: capturePath,
    sends: STEPS.map(([, send]) => send),
    resizes: [{ afterMark: 'resize', afterMs: 400, cols: 110, rows: 40 }],
  }))
  const said = await new Promise<string>(done => {
    const child = spawn(driver.python, [captureEngineEntry(driver, ROOT), configPath], {
      cwd: ROOT,
      env: personEnv(at.home, { ANTHROPIC_BASE_URL: api.url, EDITOR: editor, VISUAL: editor, VSHOT_TEE: teePath }),
      windowsHide: true,
    })
    let out = ''
    child.stdout.on('data', chunk => (out += String(chunk)))
    child.stderr.on('data', chunk => (out += String(chunk)))
    const timer = setTimeout(() => child.kill('SIGKILL'), vshotBudgetMs(240_000))
    child.on('close', () => {
      clearTimeout(timer)
      done(out)
    })
  })
  await api.close()

  const capture: Capture = existsSync(capturePath) ? JSON.parse(readFileSync(capturePath, 'utf8')) : {}
  const receipts = capture.sendReceipts ?? []
  const frame = (label: string): string => screenText(capture.marks?.find(mark => mark.label === label)?.grid)
  const last = screenText(capture.grid)
  const tickOf = (step: string): number => receipts[STEPS.findIndex(([name]) => name === step)]?.atTick ?? Number.POSITIVE_INFINITY
  const frames = teeFrames(teePath)
  const modesBetween = (from: string | null, to: string | null): string[] =>
    modeTokens(Buffer.concat(frames.filter(read => (from === null || read.tick >= tickOf(from)) && (to === null || read.tick < tickOf(to))).map(read => read.bytes)).toString('latin1'))
  const setBefore = (step: string): string[] => modesSet(modesBetween(null, step))
  const setWords = (modes: readonly string[]): string => (modes.length === 0 ? 'none' : modes.map(mode => `?${mode}`).join(' '))

  console.log(`§0 the drive: a chat longer than the pane in a ${driver.kind} window, on ${process.platform}`)
  const unsent = STEPS[receipts.length]?.[0]
  check(`every step was sent (${receipts.length} of ${STEPS.length}) and Mercury ended`, unsent === undefined && capture.endReason === 'eof', `${unsent === undefined ? '' : `the step "${unsent}" waited for its screen in vain; `}end ${capture.endReason} · screen: ${tail(last)} · ${said.slice(-300)}`)

  console.log('§1 the entry')
  const entry = modesBetween(null, 'prompt')
  check(`Mercury's screen comes up asking ${words(ARM)}${WINDOWS ? ': it takes back the alternate scroll the splash asked for, and asks for the mouse modes' : ', the bytes it has always written off Windows'}`, holds(entry, ARM), `until the composer it asked ${words(entry)} — ${MODES_HINT}`)
  check(`while mouse tracking is on, the terminal is left with ${setWords(TRACKING_ON)} set${WINDOWS ? ': the mouse modes without alternate scroll' : ''}`, same(setBefore('draft'), TRACKING_ON), `it has ${setWords(setBefore('draft'))} set — ${MODES_HINT}`)

  console.log('§2 Up and Down while mouse tracking is on')
  check('Up in a draft of two lines moves into its first line: the letter typed next lands there', composer(frame('draft-up')).includes('aaaQ') && !composer(frame('draft-up')).includes('bbbQ'), `the composer reads "${composer(frame('draft-up'))}" — ${KEYS_HINT}`)
  check('Up in an empty composer brings the last prompt back', !composer(frame('empty')).includes(PROMPT) && composer(frame('recalled')).includes(PROMPT), `after Up the composer reads "${composer(frame('recalled'))}" — ${KEYS_HINT}`)
  check('a wheel report scrolls the transcript', topRow(frame('wheeled')) < topRow(frame('before-wheel')), `the top row on screen was ${topRow(frame('before-wheel'))} before the wheel and ${topRow(frame('wheeled'))} after it`)

  console.log('§3 the switch of mouse tracking, off and on again')
  const off = modesBetween('switch off', 'arrows up')
  check(`/mouse off asks ${words(SWITCH_OFF)}, which leaves ${setWords(TRACKING_OFF)} set`, same(off, SWITCH_OFF) && same(setBefore('arrows up'), TRACKING_OFF), `it asked ${words(off)}, which left ${setWords(setBefore('arrows up'))} set — ${MODES_HINT}`)
  check('with mouse tracking off, Up scrolls the transcript', topRow(frame('arrowed')) < topRow(frame('tracking-off')), `the top row on screen was ${topRow(frame('tracking-off'))} before Up and ${topRow(frame('arrowed'))} after it — ${KEYS_HINT}`)
  const on = modesBetween('switch on', 'resize')
  check(`/mouse on asks ${words(SWITCH_ON)}, which leaves ${setWords(TRACKING_ON)} set`, same(on, SWITCH_ON) && same(setBefore('resize'), TRACKING_ON), `it asked ${words(on)}, which left ${setWords(setBefore('resize'))} set — ${MODES_HINT}`)

  console.log('§4 the re-entries ask what the entry asked')
  const resized = modesBetween('resize', 'editor draft')
  check(`a resize asks ${words(ARM)} again`, same(resized, ARM), `it asked ${words(resized)} — ${MODES_HINT}`)
  const handOff = modesBetween('editor', 'editor back')
  const leftFor = handOff.lastIndexOf('1049h') < 0 ? handOff : handOff.slice(0, handOff.lastIndexOf('1049h'))
  check('the editor ran', existsSync(editorRan), `ctrl+x ctrl+e with EDITOR=${editor} · the composer reads "${composer(frame('editor-back'))}" · screen: ${tail(frame('editor-back'))}`)
  check(`the hand-off to the editor resets alternate scroll and the mouse modes, and the return asks ${words(ARM)}`, ['1007l', ...MOUSE_OFF].every(token => leftFor.includes(token)) && same(afterLast(handOff, '1049h'), ARM), `around the editor it asked ${words(handOff)} — ${MODES_HINT}`)

  console.log('§5 the way out')
  const leaving = modesBetween('exit', null)
  const leftSet = modesSet(modesBetween(null, null))
  check('leaving resets alternate scroll and the mouse modes, and no mode is left set', ['1007l', ...MOUSE_OFF].every(token => leaving.includes(token)) && leftSet.length === 0, `on the way out it asked ${words(leaving)}; left set: ${setWords(leftSet)} — src/screen/renderer/elements/AlternateScreen.tsx and src/screen/renderer/root/teardown.ts write the resets`)
} finally {
  if (process.argv.includes('--keep')) console.log(`scratch kept at ${SCRATCH}`)
  else removeScratch(SCRATCH)
}

console.log(failures === 0 ? 'prove-slow-up-and-down-stay-keys-drive: ALL HOLD' : `prove-slow-up-and-down-stay-keys-drive: ${failures} FAILURE(S)`)
process.exit(failures === 0 ? 0 : 1)
