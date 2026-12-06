#!/usr/bin/env bun
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { captureEngineEntry, posixPtyDriverOrSkip, vshotBudgetMs } from '../lib/captureDriver.ts'
import { captureExitDetail, spawnCaptureSync } from '../lib/spawnCapture.ts'

const ROOT = resolve(import.meta.dir, '..', '..')
const driver = posixPtyDriverOrSkip('scripts/ui/prove-capture-end-text.ts')
const VSHOT = captureEngineEntry(driver, ROOT)
const PTYDRIVE = join(ROOT, 'scripts', 'streaming', 'ptydrive.py')
const VSHOT_HINT = 'change the endText gate in scripts/ui/vshot.py (end_texts, end_at, the END-TEXT-ALONE refusal)'
const PTYDRIVE_HINT = 'change the --end-text gate in scripts/streaming/ptydrive.py (end, delivered(), the end-text break)'
const work = mkdtempSync(join(tmpdir(), 'capture-end-text-'))
let failures = 0
const check = (label: string, cond: boolean, detail: string): void => {
  console.log(`  [${cond ? 'PASS' : 'FAIL'}] ${label}${cond ? '' : ` — ${detail}`}`)
  if (!cond) failures++
}

const CHILD = ['python3', '-u', '-c', 'import sys,time;print("BOOT");sys.stdin.readline();print("DONE-SENTINEL");time.sleep(60)']
const EARLY = ['python3', '-u', '-c', 'import sys,time;print("EARLY-SENTINEL");sys.stdin.readline();print("AFTER");time.sleep(60)']

type Shot = { status: number | null; detail: string; endReason?: string; endedAtTick?: number; endTextAt?: number | null; refusals?: unknown[] }
let n = 0
function shot(cfg: Record<string, unknown>): Shot {
  const cfgPath = join(work, `vshot-${++n}.json`)
  const out = `${cfgPath}.out.json`
  writeFileSync(cfgPath, JSON.stringify({ cols: 60, rows: 8, argv: CHILD, out, ...cfg }))
  const r = spawnCaptureSync(driver.python, [VSHOT, cfgPath], { encoding: 'utf8', timeout: vshotBudgetMs(60_000) })
  let payload: Omit<Shot, 'status' | 'detail'> = {}
  try {
    payload = JSON.parse(readFileSync(out, 'utf8'))
  } catch {}
  return { status: r.status, detail: captureExitDetail(r), ...payload }
}

type Drive = { status: number | null; detail: string; ended?: string; unfired?: string[]; end_text?: { paintAt: number | null } | null }
function drive(seconds: number, args: string[], child: string[]): Drive {
  const r = spawnCaptureSync(driver.python, [PTYDRIVE, '--cols', '60', '--rows', '8', '--seconds', String(seconds), ...args, '--', ...child], {
    encoding: 'utf8',
    timeout: vshotBudgetMs(seconds * 1000) + 30_000,
  })
  const report = String(r.stdout ?? '').trim().split('\n').reverse().find(line => line.startsWith('{'))
  let parsed: Omit<Drive, 'status' | 'detail'> = {}
  try {
    parsed = JSON.parse(report ?? '')
  } catch {}
  return { status: r.status, detail: `${captureExitDetail(r)} · ${report ?? 'no closing report'}`, ...parsed }
}

console.log('§1 vshot: endText')
{
  const seen = shot({ total: 50, sends: [{ atTick: 3, data: 'x\r' }], endText: 'DONE-SENTINEL' })
  check('the text shows after the last send: the capture ends on it before its window and exits 0', seen.status === 0 && seen.endReason === 'endText' && typeof seen.endTextAt === 'number', `${seen.detail} · endReason=${seen.endReason}; ${VSHOT_HINT}`)
  const unseen = shot({ total: 15, sends: [{ atTick: 3, data: 'x\r' }], endText: 'NEVER-THERE' })
  check('the text never shows: the capture runs its window and exits 0, with no refusal', unseen.status === 0 && unseen.endReason === 'budget' && unseen.endTextAt === null && (unseen.refusals ?? []).length === 0, `${unseen.detail} · endReason=${unseen.endReason}; ${VSHOT_HINT}`)
  const ready = shot({ total: 15, sends: [{ atTick: 3, data: 'x\r' }], readyText: 'NEVER-THERE' })
  check('readyText unseen still exits 3', ready.status === 3 && ready.endReason === 'budget', `${ready.detail}; the readyText gate in scripts/ui/vshot.py must keep its exit 3`)
  const both = shot({ total: 15, sends: [{ atTick: 3, data: 'x\r' }], readyText: 'DONE-SENTINEL', endText: 'DONE-SENTINEL' })
  check('endText beside readyText is refused before the child starts (exit 9, END-TEXT-ALONE)', both.status === 9 && both.detail.includes('END-TEXT-ALONE'), `${both.detail}; ${VSHOT_HINT}`)
}

console.log('§2 ptydrive: --end-text')
{
  const seen = drive(20, ['--send', '300:x\\r', '--end-text', 'DONE-SENTINEL'], CHILD)
  check('the text paints after the last send: the capture ends on it before its deadline and exits 0', seen.status === 0 && seen.ended === 'end-text' && typeof seen.end_text?.paintAt === 'number' && (seen.unfired ?? []).length === 0, `${seen.detail}; ${PTYDRIVE_HINT}`)
  const unseen = drive(3, ['--send', '300:x\\r', '--end-text', 'NEVER-THERE'], CHILD)
  check('the text never paints: the capture runs to its deadline and exits 0', unseen.status === 0 && unseen.ended === 'deadline' && unseen.end_text?.paintAt === null, `${unseen.detail}; ${PTYDRIVE_HINT}`)
  const early = drive(6, ['--send', 'after:EARLY-SENTINEL:300:x\\r', '--end-text', 'EARLY-SENTINEL'], EARLY)
  check('a text painted only before the last send is no end: the capture runs to its deadline', early.status === 0 && early.ended === 'deadline' && early.end_text?.paintAt === null && (early.unfired ?? []).length === 0, `${early.detail}; ${PTYDRIVE_HINT}`)
}

rmSync(work, { recursive: true, force: true })
console.log(failures === 0 ? '✅ capture-end-text: all checks pass' : `❌ capture-end-text: ${failures} failed`)
process.exit(failures === 0 ? 0 : 1)
