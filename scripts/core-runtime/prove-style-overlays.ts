#!/usr/bin/env bun
import { join } from 'node:path'

const SRC = process.env.PROVE_SRC ?? join(import.meta.dir, '../../src')
const { StylePool, HyperlinkPool, CharPool, createScreen, setCellAt, cellAt, screenStyles } = await import(join(SRC, 'screen/renderer/cell-grid.ts'))
const { OverlayRecord } = await import(join(SRC, 'screen/renderer/geometry/selectionOverlay.ts'))

let failures = 0
const check = (label: string, ok: boolean, detail = ''): void => {
  if (!ok) failures++
  const hint = 'change the StylePool or HyperlinkPool method this label names in src/screen/renderer/cell-grid.ts (withCurrentMatch, withSelectionBg, setSelectionBg, transition, intern, reclaim, HyperlinkPool.intern)'
  console.log(`  [${ok ? 'PASS' : 'FAIL'}] ${label}${!ok ? ` — ${detail ? `${detail}; ` : ''}${hint}` : ''}`)
}
type Code = { type: 'ansi'; code: string; endCode: string }
const sgr = (open: number, close: number): Code => ({ type: 'ansi', code: `\x1b[${open}m`, endCode: `\x1b[${close}m` })
const red = sgr(31, 39)
const blue = sgr(44, 49)
const bold = sgr(1, 22)
const underline = sgr(4, 24)
const inverse = sgr(7, 27)
const ends = (pool: InstanceType<typeof StylePool>, id: number) => pool.get(id).map((c: Code) => c.endCode).join(' ')

const pool = new StylePool()
const coloured = pool.intern([red, blue, bold])
const match = pool.withCurrentMatch(coloured)
check('the current-match style drops both colours, adds yellow, inverse and underline, and keeps the base bold once', ends(pool, match) === '\x1b[22m \x1b[39m \x1b[27m \x1b[24m' && pool.get(match)[1].code === '\x1b[33m', ends(pool, match))
check('the current-match derivation is memoised per base', pool.withCurrentMatch(coloured) === match)
const dressed = pool.intern([inverse, underline])
check('a base already inverse and underlined gains only yellow and bold', ends(pool, pool.withCurrentMatch(dressed)) === '\x1b[27m \x1b[24m \x1b[39m \x1b[22m', ends(pool, pool.withCurrentMatch(dressed)))

check('without a selection background the selection style is the inverse of the base', pool.withSelectionBg(coloured) === pool.withInverse(coloured))
const selectionBg = sgr(104, 49)
pool.setSelectionBg(selectionBg)
const selected = pool.withSelectionBg(pool.intern([red, blue, inverse, bold]))
check('with a selection background the base loses its background and inverse and gains the selection background', ends(pool, selected) === '\x1b[39m \x1b[22m \x1b[49m' && pool.get(selected).at(-1)?.code === '\x1b[104m', ends(pool, selected))
check('the selection derivation is memoised per base', pool.withSelectionBg(pool.intern([red, blue, inverse, bold])) === selected)
pool.setSelectionBg({ type: 'ansi', code: '\x1b[104m', endCode: '\x1b[49m' })
check('setting the same selection code again keeps the derived styles', pool.withSelectionBg(pool.intern([red, blue, inverse, bold])) === selected)
pool.setSelectionBg(sgr(105, 49))
const reselected = pool.withSelectionBg(pool.intern([red, blue, inverse, bold]))
check('a new selection code re-derives the selection styles', reselected !== selected && pool.get(reselected).at(-1)?.code === '\x1b[105m')
pool.setSelectionBg(null)
check('clearing the selection background returns to the inverse fallback', pool.withSelectionBg(coloured) === pool.withInverse(coloured))

const a = pool.intern([red])
const b = pool.intern([blue])
check('a transition between equal styles is empty', pool.transition(a, a) === '')
check('a transition is memoised and ordered pairs differ', pool.transition(a, b) === pool.transition(a, b) && pool.transition(a, b) !== pool.transition(b, a) && pool.transition(a, b).length > 0)

const links = new HyperlinkPool()
check('no link is id 0 and reads back as undefined', links.intern(undefined) === 0 && links.intern('') === 0 && links.get(0) === undefined)
const first = links.intern('https://m.example/one')
const second = links.intern('https://m.example/two')
check('new links take dense ids from 1 and read back', first === 1 && second === 2 && links.get(1) === 'https://m.example/one' && links.get(2) === 'https://m.example/two')
check('a known link keeps its id', links.intern('https://m.example/one') === first && links.intern('https://m.example/three') === 3)

const shade = (n: number): Code => ({ type: 'ansi', code: `\x1b[38;2;${n & 255};${(n >> 8) & 255};${n >> 16}m`, endCode: '\x1b[39m' })
const codesOf = (styles: InstanceType<typeof StylePool>, id: number): string => styles.get(id).map((c: Code) => c.code).join('')

const full = new StylePool()
const grid = createScreen(4, 1, full, new CharPool(), new HyperlinkPool())
const ids: number[] = []
for (let n = 0; n < 16383; n++) ids.push(full.intern([shade(n), underline]))
check('16383 styles beside the plain one take 16383 ids, none above the 15 bits a cell holds', new Set(ids).size === 16383 && Math.max(...ids) === 32767, `${new Set(ids).size} ids, the highest ${Math.max(...ids)}`)
setCellAt(grid, 0, 0, { char: 'a', styleId: ids[16382]!, width: 0, hyperlink: undefined })
check('the last style a cell can hold reads back from the cell with its own codes', codesOf(full, cellAt(grid, 0, 0)!.styleId) === shade(16382).code + underline.code, JSON.stringify(codesOf(full, cellAt(grid, 0, 0)!.styleId)))
const past = [full.intern([shade(70000)]), full.intern([shade(70001), bold])]
check('a style past the pool is drawn plain, and is never another style\'s id', past.every(id => id === full.none) && full.get(past[0]!).length === 0, `ids ${past.join(',')}`)
check('a style the full pool already holds keeps its id', full.intern([shade(5), underline]) === ids[5])
check('the full pool says it is crowded', full.crowded === true)

setCellAt(grid, 1, 0, { char: 'b', styleId: ids[7]!, width: 0, hyperlink: 'https://m.example/kept' })
check('a style derived while the pool is full is drawn plain', full.withInverse(ids[7]!) === full.none)
const glass = new OverlayRecord(4)
glass.restyle(grid, 1, 0, ids[9]!)
const epoch = full.epoch
full.reclaim([screenStyles(grid), glass])
const keptA = cellAt(grid, 0, 0)!
const keptB = cellAt(grid, 1, 0)!
check('after a reclaim each cell holds the codes it held, and its link', codesOf(full, keptA.styleId) === shade(16382).code + underline.code && codesOf(full, keptB.styleId) === shade(9).code + underline.code && keptB.hyperlink === 'https://m.example/kept', `${JSON.stringify(codesOf(full, keptA.styleId))} ${JSON.stringify(codesOf(full, keptB.styleId))} ${keptB.hyperlink}`)
glass.revert(grid)
check('after a reclaim an overlay record gives the cell back the style it covered', codesOf(full, cellAt(grid, 1, 0)!.styleId) === shade(7).code + underline.code, JSON.stringify(codesOf(full, cellAt(grid, 1, 0)!.styleId)))
glass.restore(grid)
check('after a reclaim an overlay record puts its own style back', codesOf(full, cellAt(grid, 1, 0)!.styleId) === shade(9).code + underline.code)
check('a reclaim keeps only the styles a holder still shows, so the pool has room again', full.crowded === false && full.intern([shade(70000)]) !== full.none && codesOf(full, full.intern([shade(70000)])) === shade(70000).code)
check('a style that stood through the reclaim is found again under its codes', full.intern([shade(16382), underline]) === keptA.styleId && full.intern([shade(9), underline]) === keptB.styleId)
check('a style derived plain while the pool was full is derived whole once there is room', codesOf(full, full.withInverse(full.intern([shade(7), underline]))) === shade(7).code + underline.code + inverse.code, JSON.stringify(codesOf(full, full.withInverse(full.intern([shade(7), underline])))))
check('a reclaim moves the epoch, so a cache of style ids knows to drop them', full.epoch === epoch + 1)
check('the plain style is id 0 before and after', full.none === 0 && full.intern([]) === 0)

const manyLinks = new HyperlinkPool()
const linked = createScreen(2, 1, full, new CharPool(), manyLinks)
for (let n = 1; n <= 32767; n++) manyLinks.intern(`https://m.example/${n}`)
check('32767 links take the ids a cell can hold, and the pool says it is crowded', manyLinks.get(32767) === 'https://m.example/32767' && manyLinks.crowded === true)
const styled = full.intern([shade(123), bold])
setCellAt(linked, 0, 0, { char: 'c', styleId: styled, width: 0, hyperlink: 'https://m.example/32767' })
check('the last link a cell can hold reads back, and leaves the cell its style', cellAt(linked, 0, 0)!.hyperlink === 'https://m.example/32767' && cellAt(linked, 0, 0)!.styleId === styled)
setCellAt(linked, 1, 0, { char: 'd', styleId: styled, width: 0, hyperlink: 'https://m.example/one-too-many' })
check('a link past the pool is drawn as plain text, and never as another link or another style', manyLinks.intern('https://m.example/one-too-many') === 0 && cellAt(linked, 1, 0)!.hyperlink === undefined && cellAt(linked, 1, 0)!.styleId === styled, `${cellAt(linked, 1, 0)!.hyperlink} style ${cellAt(linked, 1, 0)!.styleId}`)

console.log(failures ? `FAIL style overlays: ${failures} failures` : 'PASS style overlays')
process.exit(failures ? 1 : 0)
