#!/usr/bin/env bun
import { join, resolve } from 'node:path'

const ROOT = resolve(import.meta.dir, '../..')
process.chdir(ROOT)

let failures = 0
let checks = 0
function check(label: string, ok: boolean, detail = ''): void {
  checks++
  console.log(`  [${ok ? 'PASS' : 'FAIL'}] ${label}${detail && !ok ? ` — ${detail}` : ''}`)
  if (!ok) failures++
}

const ComposeBuffer = (await import(join(ROOT, 'src/screen/renderer/compose-buffer.ts'))).default
const { createScreen, cellAt } = await import(join(ROOT, 'src/screen/renderer/cell-grid.ts'))
const { makeContext } = await import(join(ROOT, 'scripts/ink-runtime/frameHarness.ts'))

type Clip = { x1: number | undefined; x2: number | undefined; y1: number | undefined; y2: number | undefined }
const ctx = makeContext()
const W = 48
const H = 2
const MEMO_HINT = 'the slice memo is sliceCache in clipLine, called from applyWrite of ComposeBuffer in src/screen/renderer/compose-buffer.ts; its key must hold the clip bounds'
const LINE = '\x1b[31mred abcdefghijklmnop\x1b[39m 日本語 tail \x1b[1mbold\x1b[22m end'

function signature(screen: { width: number }, y: number): string {
  const out: string[] = []
  for (let x = 0; x < screen.width; x++) {
    const cell = cellAt(screen as never, x, y)
    out.push(cell ? `${cell.char}#${cell.styleId}#${cell.width}` : '·')
  }
  return out.join(' ')
}

function composeWith(buffer: InstanceType<typeof ComposeBuffer>, clip: Clip, x: number): string {
  const screen = createScreen(W, H, ctx.stylePool, ctx.charPool, ctx.hyperlinkPool)
  buffer.reset(W, H, screen)
  buffer.clip(clip)
  buffer.write(x, 0, LINE)
  buffer.unclip()
  return signature(buffer.get(), 0)
}

function fresh(): InstanceType<typeof ComposeBuffer> {
  const screen = createScreen(W, H, ctx.stylePool, ctx.charPool, ctx.hyperlinkPool)
  return new ComposeBuffer({ width: W, height: H, stylePool: ctx.stylePool, screen })
}

const clipA: Clip = { x1: 4, x2: 20, y1: undefined, y2: undefined }
const clipB: Clip = { x1: 0, x2: 30, y1: undefined, y2: undefined }
const clipEdge: Clip = { x1: 2, x2: 27, y1: undefined, y2: undefined }
const clipWhole: Clip = { x1: 0, x2: W, y1: undefined, y2: undefined }

console.log('─'.repeat(76))
console.log('· the clip slice memo: same clip ⇒ same cells; another clip ⇒ its own cells')
console.log('─'.repeat(76))

const reused = fresh()
const firstA = composeWith(reused, clipA, 0)
check('fixture: the clipped line lands cells', firstA.includes('a#') && !firstA.includes('r#'), `${firstA}\n   the fixture clip should drop the leading cells; check ComposeBuffer.clip and write in src/screen/renderer/compose-buffer.ts`)
const oracleB = composeWith(fresh(), clipB, 0)
const reusedB = composeWith(reused, clipB, 0)
check('another clip on the remembered line composes that clip, not the first', reusedB === oracleB, `reused=${reusedB}\n   oracle=${oracleB}\n  ${MEMO_HINT}`)
const reusedA = composeWith(reused, clipA, 0)
check('the first clip again reproduces the first cells', reusedA === firstA, `again=${reusedA}\n   first=${firstA}\n  ${MEMO_HINT}`)
const oracleEdge = composeWith(fresh(), clipEdge, 0)
const reusedEdge = composeWith(reused, clipEdge, 0)
check('a wide glyph on the clip edge takes the same retry from the memo as from a fresh buffer', reusedEdge === oracleEdge, `reused=${reusedEdge}\n   oracle=${oracleEdge}\n  ${MEMO_HINT}`)
check('the edge clip never places a wide head in its last column', !reusedEdge.split(' ')[26]!.startsWith('日') && !reusedEdge.split(' ')[26]!.startsWith('本'), `${reusedEdge}\n   clipLine in src/screen/renderer/compose-buffer.ts must retry with to - 1 when the slice is wider than the clip`)
const oracleShift = composeWith(fresh(), clipA, 3)
const reusedShift = composeWith(reused, clipA, 3)
check('the same clip with the line moved right is its own slice', reusedShift === oracleShift, `reused=${reusedShift}\n   oracle=${oracleShift}\n  ${MEMO_HINT}`)
const oracleWhole = composeWith(fresh(), clipWhole, 0)
const reusedWhole = composeWith(reused, clipWhole, 0)
check('a clip wider than the line keeps every cell', reusedWhole === oracleWhole && reusedWhole.includes('r#'), `${reusedWhole}\n  ${MEMO_HINT}`)

console.log('─'.repeat(76))
console.log('· the memos stay bounded: a long session of distinct lines does not grow them without end')
console.log('─'.repeat(76))

const BOUND_HINT = 'the memos are clusterCache and sliceCache of ComposeBuffer in src/screen/renderer/compose-buffer.ts; each is a RecentCache (src/screen/renderer/recent-cache.ts) of two generations, bounded by CLUSTERED_LINES and SLICED_LINES entries and by their unit bounds'
const long = fresh()
const memos = long as unknown as { clusterCache: { size: number }; sliceCache: { size: number } }
const before = composeWith(long, clipA, 0)
const DISTINCT = 6000
const BOUND = 2048
const screen = createScreen(W, H, ctx.stylePool, ctx.charPool, ctx.hyperlinkPool)
let mostClustered = 0
let mostSliced = 0
for (let n = 0; n < DISTINCT; n++) {
  long.reset(W, H, screen)
  long.clip(clipA)
  long.write(0, 0, `\x1b[3${n % 8}mline ${n} of a long session\x1b[39m`)
  long.unclip()
  long.get()
  mostClustered = Math.max(mostClustered, memos.clusterCache.size)
  mostSliced = Math.max(mostSliced, memos.sliceCache.size)
}
check(`${DISTINCT} distinct lines never leave more than ${BOUND} clustered lines remembered (most: ${mostClustered})`, mostClustered > 0 && mostClustered <= BOUND, BOUND_HINT)
check(`…nor more than ${BOUND} sliced lines (most: ${mostSliced})`, mostSliced > 0 && mostSliced <= BOUND, BOUND_HINT)
const after = composeWith(long, clipA, 0)
check('a line the memos have let go composes the cells it composed before, the cells of a fresh buffer', after === before && after === firstA, `after=${after}\n   before=${before}\n  ${BOUND_HINT}`)

if (failures > 0) {
  console.log(`\ncompose clip memo: RED (${failures}/${checks} checks failed)`)
  process.exit(1)
}
console.log(`\ncompose clip memo: green (${checks} checks)`)
