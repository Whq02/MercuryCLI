#!/usr/bin/env bun
import sharp from 'sharp'

let failures = 0
function check(label: string, cond: boolean, detail = '', hint = ''): void {
  if (!cond) failures++
  console.log(`  [${cond ? 'PASS' : 'FAIL'}] ${label}${detail ? ` — ${detail}` : ''}${!cond && hint ? ` — ${hint}` : ''}`)
}
function section(t: string): void {
  console.log('\n' + '─'.repeat(76) + '\n' + t + '\n' + '─'.repeat(76))
}

process.env.FORCE_COLOR = '3'
const { spriteToAnsi } = await import('../../src/screen/image-display/spriteToAnsi.js')
const ESC = String.fromCharCode(27)

const W = 64
const px = Buffer.alloc(W * W * 3)
for (let y = 0; y < W; y++) {
  for (let x = 0; x < W; x++) {
    const i = (y * W + x) * 3
    const dx = x - 32, dy = y - 32
    const d = Math.sqrt(dx * dx + dy * dy)
    let r = 255, g = 255, b = 255
    if (d < 20) { r = 40; g = 30; b = 25 }
    else if (d < 22) { r = 250; g = 242; b = 233 }
    if (x >= 28 && x <= 36 && y >= 36 && y <= 44) { r = 252; g = 250; b = 248 }
    px[i] = r; px[i + 1] = g; px[i + 2] = b
  }
}
const matted = await sharp(px, { raw: { width: W, height: W, channels: 3 } }).png().toBuffer()
const out = await spriteToAnsi(matted, 32)

section('A. no default-foreground upper halves (the speck class)')
let nakedUpper = 0
for (const line of out.lines) {
  const cells = line.split('▀').slice(0, -1)
  let carry = ''
  for (const seg of cells) {
    const s = carry + seg
    const lastFg = s.lastIndexOf('38;2;')
    const lastReset = Math.max(s.lastIndexOf(`${ESC}[0m`), s.lastIndexOf(`${ESC}[m`))
    if (lastFg === -1 || lastReset > lastFg) nakedUpper++
    carry = s
  }
}
check('zero ▀ cells without an explicit fg', nakedUpper === 0, `naked=${nakedUpper}`, 'change spriteToAnsi in src/screen/image-display/spriteToAnsi.ts so every upper half-block cell is preceded by an explicit 38;2 foreground and not a bare reset')
check('top-silhouette cells use ▄ (lower half-block)', out.lines.some(l => l.includes('▄')), '', 'change spriteToAnsi in src/screen/image-display/spriteToAnsi.ts so a transparent top pixel over a painted bottom pixel draws a lower half-block')
check('▄ cells carry a fg and a background: the terminal-bg reset (49) over a transparent top, the top pixel (48;2) over a painted one', out.lines.every(l => !l.includes('▄') || /(\[49m|\[48;2;[0-9;]+m)\x1b\[38;2;[0-9;]+m▄/.test(l)), '', 'change spriteToAnsi in src/screen/image-display/spriteToAnsi.ts so each lower half-block cell is written as a background (49 or 48;2) then a 38;2 foreground then the block')

section('B. flood matte — outside drops, fringe drops, interior white renders')
const joined = out.lines.join('\n')
const colorRe = /\[(?:38|48);2;(\d+);(\d+);(\d+)m/g
let paintedNearWhite = 0
let m: RegExpExecArray | null
while ((m = colorRe.exec(joined)) !== null) {
  const [r, g, b] = [Number(m[1]), Number(m[2]), Number(m[3])]
  const mn = Math.min(r, g, b), mx = Math.max(r, g, b)
  if (mn >= 222 && mx - mn <= 32) paintedNearWhite++
}
check('interior white survives (some near-white IS painted — the chest)', paintedNearWhite > 0, `painted=${paintedNearWhite}`, 'change buildOutsideMask or isNearWhite in src/screen/image-display/spriteToAnsi.ts so near-white pixels enclosed by the figure are painted and not matted out')
check('but bounded — the matte + fringe did NOT paint', paintedNearWhite <= 24, `painted=${paintedNearWhite}`, 'change buildOutsideMask or isNearWhite in src/screen/image-display/spriteToAnsi.ts so the white matte and its light fringe connected to the border are dropped')
const firstLine = out.lines[0] ?? ''
check('first row (pure matte) is all terminal-bg spaces', /^(?:\x1b\[0m )+\x1b\[0m$/.test(firstLine), '', 'change spriteToAnsi in src/screen/image-display/spriteToAnsi.ts so a row of pure matte is written as terminal-background spaces')

section('C. alpha-matte sprite still clean (regression guard)')
const px2 = Buffer.alloc(16 * 16 * 4)
for (let y = 0; y < 16; y++) {
  for (let x = 0; x < 16; x++) {
    const i = (y * 16 + x) * 4
    const on = x >= 4 && x < 12 && y >= 4 && y < 12
    px2[i] = 200; px2[i + 1] = 60; px2[i + 2] = 40; px2[i + 3] = on ? 255 : 0
  }
}
const alphaPng = await sharp(px2, { raw: { width: 16, height: 16, channels: 4 } }).png().toBuffer()
const out2 = await spriteToAnsi(alphaPng, 16)
check('alpha sprite renders body cells', out2.lines.some(l => l.includes('38;2;')), '', 'change spriteToAnsi in src/screen/image-display/spriteToAnsi.ts so an alpha-matte sprite still paints its opaque cells with a 38;2 foreground')
check('alpha sprite has no naked-▀ cells either', out2.lines.every(l => {
  const cells = l.split('▀').slice(0, -1)
  let carry = ''
  for (const seg of cells) {
    const s = carry + seg
    const lastFg = s.lastIndexOf('38;2;')
    const lastReset = Math.max(s.lastIndexOf(`${ESC}[0m`), s.lastIndexOf(`${ESC}[m`))
    if (lastFg === -1 || lastReset > lastFg) return false
    carry = s
  }
  return true
}), '', 'change spriteToAnsi in src/screen/image-display/spriteToAnsi.ts so the alpha-matte sprite writes an explicit 38;2 foreground before every upper half-block')

section('the half-block pairs: two pixels are the lower half-block, the colours swapped; the known ground fills an empty half')
{
  const chalk = (await import('chalk')).default
  const { imageToCells } = await import('../../src/screen/image-display/imageDisplay.js')
  const { rgbToXterm256 } = await import('../../src/screen/renderer/cell-grid.js')
  const { _resetGroundForTest, markOriginalGroundQuerySent, noteOriginalGroundReply, terminalGround } = await import('../../src/screen/cockpit/oasisBg.js')
  const mend = 'fix the half-block cell in spriteToAnsi in src/screen/image-display/spriteToAnsi.ts or imageToCells in src/screen/image-display/imageDisplay.ts (a 256-colour check reads rgbToXterm256 in src/screen/renderer/cell-grid.ts, a ground check reads terminalGround in src/screen/cockpit/oasisBg.ts)'
  const show = (s: string): string => JSON.stringify(s.replace(/\x1b/g, 'ESC'))

  const TOP = { r: 10, g: 20, b: 30 }
  const BOTTOM = { r: 200, g: 210, b: 220 }
  const pair = (rows: number, bottomAlpha = 255, topAlpha = 255): Buffer => {
    const px: number[] = []
    for (let y = 0; y < rows; y++) {
      const top = y % 2 === 0
      const c = top ? TOP : BOTTOM
      px.push(c.r, c.g, c.b, top ? topAlpha : bottomAlpha)
    }
    return Buffer.from(px)
  }
  const png = async (rows: number, bottomAlpha = 255, topAlpha = 255): Promise<Buffer> =>
    sharp(pair(rows, bottomAlpha, topAlpha), { raw: { width: 1, height: rows, channels: 4 } }).png().toBuffer()

  const twoColourCell = `${ESC}[48;2;${TOP.r};${TOP.g};${TOP.b}m${ESC}[38;2;${BOTTOM.r};${BOTTOM.g};${BOTTOM.b}m▄`
  {
    const sprite = await spriteToAnsi(await png(2), 1)
    const row = sprite.lines[0] ?? ''
    check('spriteToAnsi: a top pixel over a bottom pixel goes out as ▄ with the top as the background and the bottom as the glyph', row.includes(twoColourCell), show(row), mend)
    check('…never as ▀ with the bottom as the background', !row.includes('▀'), show(row), mend)
    const topOnly = await spriteToAnsi(await png(2, 0), 1)
    const topRow = topOnly.lines[0] ?? ''
    check('spriteToAnsi: a top pixel over a transparent bottom keeps ▀ on the terminal ground', topRow.includes(`${ESC}[38;2;${TOP.r};${TOP.g};${TOP.b}m${ESC}[49m▀`), show(topRow), mend)
  }
  {
    const cells = await imageToCells(await png(2), 1, 1)
    check('imageToCells: a top pixel over a bottom pixel goes out as ▄ with the top as the background and the bottom as the glyph', cells.includes(twoColourCell), show(cells), mend)
    check('…never as ▀', !cells.includes('▀'), show(cells), mend)
    const odd = await imageToCells(await png(3), 1, 2)
    const lines = odd.split('\n')
    check('imageToCells: an odd last row (a top pixel with nothing under it) keeps ▀ with the pixel as the glyph', lines.length === 2 && lines[1]!.includes(`${ESC}[38;2;${TOP.r};${TOP.g};${TOP.b}m▀`), show(odd), mend)
    chalk.level = 2
    const reduced = await imageToCells(await png(2), 1, 1)
    chalk.level = 3
    check('imageToCells at 256 colours: the same cell, each half at its nearest index', reduced.includes(`${ESC}[48;5;${rgbToXterm256(TOP.r, TOP.g, TOP.b)}m${ESC}[38;5;${rgbToXterm256(BOTTOM.r, BOTTOM.g, BOTTOM.b)}m▄`) && !reduced.includes('[38;2;'), show(reduced), mend)
  }

  console.log('\n the ground KNOWN (the owner painted the canvas): a single-colour cell names the ground in its empty half, never ▀, never the 49 reset')
  {
    _resetGroundForTest()
    check('the owner starts unknown', terminalGround().state === 'unknown', JSON.stringify(terminalGround()), mend)
    markOriginalGroundQuerySent()
    noteOriginalGroundReply('rgb:0000/0000/0000', () => {})
    const ground = terminalGround()
    check('the warm road painted the canvas (NIGHT)', ground.state === 'painted' && ground.color === '#0d181b', JSON.stringify(ground), mend)
    const G = { r: 13, g: 24, b: 27 }
    const topOnly = await spriteToAnsi(await png(2, 0), 1)
    const topRow = topOnly.lines[0] ?? ''
    check('spriteToAnsi: a top pixel over a transparent bottom goes out as ▄ with the pixel as the background and the ground as the glyph', topRow.includes(`${ESC}[48;2;${TOP.r};${TOP.g};${TOP.b}m${ESC}[38;2;${G.r};${G.g};${G.b}m▄`) && !topRow.includes('▀') && !topRow.includes('[49m'), show(topRow), mend)
    const bottomOnly = await spriteToAnsi(await png(2, 255, 0), 1)
    const bottomRow = bottomOnly.lines[0] ?? ''
    check('spriteToAnsi: a transparent top over a bottom pixel goes out as ▄ with the ground named as the background and the pixel as the glyph', bottomRow.includes(`${ESC}[48;2;${G.r};${G.g};${G.b}m${ESC}[38;2;${BOTTOM.r};${BOTTOM.g};${BOTTOM.b}m▄`) && !bottomRow.includes('[49m'), show(bottomRow), mend)
    const both = await spriteToAnsi(await png(2), 1)
    check('spriteToAnsi: a painted pair is unchanged by the ground', (both.lines[0] ?? '').includes(twoColourCell), show(both.lines[0] ?? ''), mend)
    const odd = await imageToCells(await png(3), 1, 2)
    const lines = odd.split('\n')
    check('imageToCells: the odd last row goes out as ▄ with the pixel as the background and the ground as the glyph', lines.length === 2 && lines[1]!.includes(`${ESC}[48;2;${TOP.r};${TOP.g};${TOP.b}m${ESC}[38;2;${G.r};${G.g};${G.b}m▄`) && !odd.includes('▀'), show(odd), mend)
    chalk.level = 2
    const reducedOdd = await imageToCells(await png(3), 1, 2)
    chalk.level = 3
    check('imageToCells at 256 colours: the odd last row carries the pixel and the ground at their nearest indexes', reducedOdd.split('\n')[1]!.includes(`${ESC}[48;5;${rgbToXterm256(TOP.r, TOP.g, TOP.b)}m${ESC}[38;5;${rgbToXterm256(G.r, G.g, G.b)}m▄`) && !reducedOdd.includes('[38;2;'), show(reducedOdd), mend)
    _resetGroundForTest()
    const forgotten = await spriteToAnsi(await png(2, 0), 1)
    check('the ground forgotten: the top-only cell is ▀ on the terminal ground again (never a guessed colour)', (forgotten.lines[0] ?? '').includes(`${ESC}[38;2;${TOP.r};${TOP.g};${TOP.b}m${ESC}[49m▀`), show(forgotten.lines[0] ?? ''), mend)
  }
}

section('the sprite painter: rows, bounds, half-blocks, truecolor, no stray control bytes, the nearest index at 256 colours')
{
  const chalk = (await import('chalk')).default
  const { rgbToXterm256: nearestIndex } = await import('../../src/screen/renderer/cell-grid.js')
  const png = await sharp({
    create: { width: 6, height: 6, channels: 4, background: { r: 222, g: 74, b: 53, alpha: 1 } },
  })
    .png()
    .toBuffer()

  const { lines, cols, rows } = await spriteToAnsi(png, 8)

  check('rows >= 1 and one line per row', rows >= 1 && lines.length === rows, '', 'got rows=' + rows + ' lines=' + lines.length + '; fix spriteToAnsi in src/screen/image-display/spriteToAnsi.ts so it returns one line per row')
  check('cols within the requested bound', cols >= 1 && cols <= 8, '', 'got cols=' + cols + '; fix spriteToAnsi in src/screen/image-display/spriteToAnsi.ts so the width stays within the requested maximum of 8')
  const joined = lines.join('')
  check('uses the half-block glyphs (▄ for a pair, ▀ over an empty bottom)', /[▀▄]/.test(joined), '', 'fix spriteToAnsi in src/screen/image-display/spriteToAnsi.ts so it paints with the half-block glyphs')
  check('uses a truecolor escape', joined.includes(ESC + '[38;2;') || joined.includes(ESC + '[48;2;'), '', 'fix spriteToAnsi in src/screen/image-display/spriteToAnsi.ts so a full-colour terminal gets 24-bit colour escapes')

  let strayControl = false
  for (const ln of lines) {
    for (const ch of ln) {
      const cp = ch.codePointAt(0)!
      if (cp < 0x20 && cp !== 0x1b) {
        strayControl = true
        break
      }
    }
  }
  check('no stray control bytes (only ESC)', !strayControl, '', 'fix spriteToAnsi in src/screen/image-display/spriteToAnsi.ts so its output holds no control byte other than ESC')

  chalk.level = 2
  const reduced = (await spriteToAnsi(png, 8)).lines.join('')
  chalk.level = 3
  check('at 256 colours no 24-bit escape leaves the renderer', !reduced.includes('[38;2;') && !reduced.includes('[48;2;'), '', 'fix spriteToAnsi in src/screen/image-display/spriteToAnsi.ts so it follows the chalk colour level and emits 256-colour escapes at level 2')
  check(
    'at 256 colours the cells carry the nearest index of the pixel',
    reduced.includes(ESC + '[38;5;' + nearestIndex(222, 74, 53) + 'm'),
    '',
    'fix spriteToAnsi in src/screen/image-display/spriteToAnsi.ts to use rgbToXterm256 from src/screen/renderer/cell-grid.ts for the pixel colour',
  )
}

console.log('\n' + '='.repeat(60))
if (failures > 0) {
  console.log(`❌ ${failures} check(s) FAILED`)
  process.exit(1)
}
console.log('✅ white spots — ALL CHECKS PASS')
