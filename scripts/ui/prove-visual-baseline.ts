#!/usr/bin/env bun

;(globalThis as Record<string, unknown>).MACRO = { VERSION: '1.0.0' }

import { spawnSync } from 'node:child_process'
import { SESSIONS_STOP } from '../lib/bootFace.ts'

const FULL = process.env.UI_RENDER === '1'
const SPOTS = [
  'frame--120x40--dark--256--full',
  'frame--120x40--dark--ansi--full',
  'frame--120x40--dark--none--full',
  'frame--120x40--true-black--truecolor--full',
]

let fail = 0
const fixHint = (ok: boolean, text: string): string => (ok ? '' : ' — ' + text)

{
  const { DEFAULT_MASKS, neutralizeGrid } = await import('./visualBaseline.ts')
  const oneRow = (text: string) => ({ schema: 1, cols: text.length, rows: 1, text: [text], styles: [[]] })
  const here = '◐ first task · mercury · ready' + ' '.repeat(82) + '⇧← back '
  const there = '◐ first task · a-much-longer-checkout-name · ready' + ' '.repeat(60) + '⇧← back '
  const same =
    neutralizeGrid(oneRow(here), DEFAULT_MASKS).text[0] === neutralizeGrid(oneRow(there), DEFAULT_MASKS).text[0]
  console.log(`  [${same ? 'PASS' : 'FAIL'}] the session tag bar canonicalizes across checkout basenames${fixHint(same, 'fix DEFAULT_MASKS and neutralizeGrid in scripts/ui/visualBaseline.ts')}`)
  if (!same) fail = 1
  const composer = '│❯ Type a prompt, start a slash command, or Tab to focus the rails' + ' '.repeat(52) + '│'
  const kept = neutralizeGrid(oneRow(composer), DEFAULT_MASKS).text[0] === composer
  console.log(`  [${kept ? 'PASS' : 'FAIL'}] the composer row is not a tag-bar row (no mask fires)${fixHint(kept, 'a mask in DEFAULT_MASKS in scripts/ui/visualBaseline.ts matches the composer row; narrow it')}`)
  if (!kept) fail = 1

  const { canonicalizeCheckoutRows } = await import('./visualBaseline.ts')
  type StoredGrid = import('./visualBaseline.ts').StoredGrid
  const band = '│ ▚▛▀▜▞ │ Opus 5 · ● high │ some-worktree ⌥fix/some-lane │ ⤳2' + ' '.repeat(56) + '│'
  const tag = '◐ first task · some-worktree · ready' + ' '.repeat(76) + '⇧← back '
  const grid = { schema: 1, cols: band.length, rows: 2, text: [band, tag], styles: [[], []] }
  const canon = canonicalizeCheckoutRows(grid, { basename: 'some-worktree', branch: 'fix/some-lane' })
  const spelled =
    canon.text[0].includes('│ mercury ⌥main │ ⤳2') && canon.text[1].startsWith('◐ first task · mercury · ready  ')
  const widths = canon.text[0].length === band.length && canon.text[1].length === tag.length
  const named = !canon.text.some(r => r.includes('some-worktree') || r.includes('some-lane'))
  console.log(`  [${spelled && widths && named ? 'PASS' : 'FAIL'}] the checkout rows store one fixed spelling at the captured width${fixHint(spelled && widths && named, 'fix canonicalizeCheckoutRows in scripts/ui/visualBaseline.ts')}`)
  if (!(spelled && widths && named)) fail = 1
  const tight = { schema: 1, cols: 30, rows: 1, text: ['◐ t · m · ready' + ' '.repeat(7) + '⇧← back '], styles: [[]] }
  const left = canonicalizeCheckoutRows(tight, { basename: 'm', branch: 'x' }).text[0] === tight.text[0]
  console.log(`  [${left ? 'PASS' : 'FAIL'}] a name the fixed spelling would not fit is left as captured${fixHint(left, 'fix canonicalizeCheckoutRows in scripts/ui/visualBaseline.ts')}`)
  if (!left) fail = 1
  const bandNow = '│ ▚▛▀▜▞ │ Opus 5 · ● high │ some-worktree ⌥ fix/some-lane │ ⤳2' + ' '.repeat(55) + '│'
  const tagNow = ' some-worktree · ready' + ' '.repeat(90) + '⇧← back '
  const canonNow = canonicalizeCheckoutRows({ schema: 1, cols: bandNow.length, rows: 2, text: [bandNow, tagNow], styles: [[], []] }, { basename: 'some-worktree', branch: 'fix/some-lane' })
  const nowOk =
    canonNow.text[0].includes('│ mercury ⌥ main │ ⤳2') &&
    canonNow.text[1].startsWith(' mercury · ready  ') &&
    canonNow.text[0].length === bandNow.length &&
    canonNow.text[1].length === tagNow.length &&
    !canonNow.text.some(r => r.includes('some-worktree') || r.includes('some-lane'))
  console.log(`  [${nowOk ? 'PASS' : 'FAIL'}] the checkout rows as painted today (a space after ⌥, the tag bar leading with the checkout) store the fixed spelling too${fixHint(nowOk, 'fix canonicalizeCheckoutRows in scripts/ui/visualBaseline.ts')}`)
  if (!nowOk) fail = 1
  const tagThere = ' a-much-longer-checkout-name · ready' + ' '.repeat(76) + '⇧← back '
  const sameNow = neutralizeGrid(oneRow(tagNow), DEFAULT_MASKS).text[0] === neutralizeGrid(oneRow(tagThere), DEFAULT_MASKS).text[0]
  console.log(`  [${sameNow ? 'PASS' : 'FAIL'}] the session tag bar as painted today canonicalizes across checkout basenames${fixHint(sameNow, 'fix DEFAULT_MASKS in scripts/ui/visualBaseline.ts')}`)
  if (!sameNow) fail = 1

  const noFlipMask = !DEFAULT_MASKS.some(m => m.includes('←→ flip'))
  console.log(`  [${noFlipMask ? 'PASS' : 'FAIL'}] no mask names the sessions strip's flip hint (the strip is gone; a mask for a row that never paints is a dead tooth)${fixHint(noFlipMask, 'remove the mask naming the flip hint from DEFAULT_MASKS in scripts/ui/visualBaseline.ts')}`)
  if (!noFlipMask) fail = 1

  const tagMac = ' mercury · ready' + ' '.repeat(96) + '⇧← back '
  const tagLinux = ' mercury · ready' + ' '.repeat(92) + 'shift+← back '
  const taskMac = '◐ first task · mercury · ready' + ' '.repeat(82) + '⇧← back '
  const taskLinux = '◐ first task · mercury · ready' + ' '.repeat(78) + 'shift+← back '
  const rowOf = (text: string, masks: string[]) => neutralizeGrid(oneRow(text), masks).text[0]
  const backSame = rowOf(tagMac, DEFAULT_MASKS) === rowOf(tagLinux, DEFAULT_MASKS) && rowOf(taskMac, DEFAULT_MASKS) === rowOf(taskLinux, DEFAULT_MASKS)
  console.log(`  [${backSame ? 'PASS' : 'FAIL'}] the session tag bar canonicalizes across the back hint's host spellings (⇧← back · shift+← back) in both of its shapes — ${JSON.stringify(rowOf(tagLinux, DEFAULT_MASKS))} · ${JSON.stringify(rowOf(taskLinux, DEFAULT_MASKS))}${fixHint(backSame, 'fix the back-hint mask in DEFAULT_MASKS in scripts/ui/visualBaseline.ts')}`)
  if (!backSame) fail = 1
  const withoutBackMask = DEFAULT_MASKS.filter(m => !m.includes('← back'))
  const backDiverged = rowOf(tagMac, withoutBackMask) !== rowOf(tagLinux, withoutBackMask)
  console.log(`  [${backDiverged ? 'PASS' : 'FAIL'}] without the back hint's mask the two hosts diverge on that row (the one-spelling mask left the Linux row raw) — the reason the old vocabulary was false`)
  if (!backDiverged) fail = 1
  const restingMac = ' ready · Opus 5 · high' + ' '.repeat(90) + '⇧← back '
  const restingLinux = ' ready · Opus 5 · high' + ' '.repeat(86) + 'shift+← back '
  const restingSame = rowOf(restingMac, DEFAULT_MASKS) === rowOf(restingLinux, DEFAULT_MASKS) && rowOf(restingMac, DEFAULT_MASKS) === '⟪row⟫'
  console.log(`  [${restingSame ? 'PASS' : 'FAIL'}] the resting status row (ready · the model · the effort) canonicalizes across the back hint's host spellings as one row — ${JSON.stringify(rowOf(restingLinux, DEFAULT_MASKS))}${fixHint(restingSame, 'fix the resting-row mask in DEFAULT_MASKS in scripts/ui/visualBaseline.ts')}`)
  if (!restingSame) fail = 1
  const restingDiverged = rowOf(restingMac, withoutBackMask) !== rowOf(restingLinux, withoutBackMask)
  console.log(`  [${restingDiverged ? 'PASS' : 'FAIL'}] without the back hint's masks the two hosts diverge on the resting row — the reason the resting row has a mask of its own`)
  if (!restingDiverged) fail = 1
  const restingNamed = canonicalizeCheckoutRows(oneRow(restingMac), { basename: 'some-worktree', branch: 'x' }).text[0] === restingMac
  const clippedChip = '✶ Mercury · ● ready · Opus 5.5 · effort high · ctx — · some…'
  const clippedCanon = canonicalizeCheckoutRows(oneRow(clippedChip), { basename: 'some-worktree', branch: 'x' }).text[0]
  const clippedOk =
    clippedCanon === '✶ Mercury · ● ready · Opus 5.5 · effort high · ctx — · merc…' &&
    canonicalizeCheckoutRows(oneRow(clippedChip), { basename: 'mercury', branch: 'x' }).text[0] === clippedChip &&
    canonicalizeCheckoutRows(oneRow('│  · /mission — some…││'), { basename: 'some-worktree', branch: 'x' }).text[0] === '│  · /mission — some…││' &&
    canonicalizeCheckoutRows(oneRow('✶ Mercury · ctx — · some-worktree-…'), { basename: 'some-worktree-name', branch: 'x' }).text[0] === '✶ Mercury · ctx — · some-worktree-…'
  const recorded = (name: string, branch: string) => {
    const popup = `│ │ ${name} ▸` + ' '.repeat(28 - name.length) + '│'
    const status = ` ready · Opus 5 · high` + ' '.repeat(60 - name.length - branch.length) + `${name} ⌥ ${branch}  ⇧← back `
    const styles: StoredGrid['styles'] = [
      [[0, 1, '5e6e68', 'default', 0], [2, 1, 'dd4444', 'default', 0], [4, name.length, 'dd4444', 'default', 1], [4 + name.length + 1, 1, '3fbfa0', 'default', 0], [popup.length - 1, 1, 'dd4444', 'default', 0]],
      [[1, 5, 'b0c4c8', 'default', 0], [82 - name.length - branch.length, name.length, '71807b', 'default', 0], [83 - branch.length, branch.length + 2, '9fb3b8', 'default', 0], [status.length - 9, 9, '71807b', 'default', 0]],
    ]
    return canonicalizeCheckoutRows({ schema: 1, cols: popup.length, rows: 2, text: [popup, status], styles }, { basename: name, branch })
  }
  const inlineBand = (name: string, branch: string) => canonicalizeCheckoutRows(oneRow(`  ▄▄▄▄▄▄▄▄▄   ${name} ⌥ ${branch} · ⤳2` + ' '.repeat(60 - name.length - branch.length)), { basename: name, branch }).text[0]
  const inlineKept = inlineBand('agent-ayc8z8g2', 'lane/beta28-rail') === inlineBand('mercury-28', 'working-28') && inlineBand('mercury-28', 'working-28')!.startsWith('  ▄▄▄▄▄▄▄▄▄   mercury ⌥ main · ⤳2   ')
  console.log(`  [${inlineKept ? 'PASS' : 'FAIL'}] the inline band's left chip stays where it paints (the freed cells go to the trailing run, not the gap after the sprite) — ${JSON.stringify(inlineBand('agent-ayc8z8g2', 'lane/beta28-rail'))}${fixHint(inlineKept, 'fix canonicalizeCheckoutRows in scripts/ui/visualBaseline.ts')}`)
  if (!inlineKept) fail = 1
  const fromLong = recorded('agent-ayc8z8g2', 'lane/beta28-rail')
  const fromShort = recorded('mercury-28', 'working-28')
  const stylesSame = JSON.stringify(fromLong) === JSON.stringify(fromShort)
  const nameRun = fromLong.styles[0]!.some(([startCol, len, , , flags]) => startCol === 4 && len === 'mercury'.length && flags === 1)
  const statusRuns = JSON.stringify(fromLong.styles[1]) === JSON.stringify([[1, 5, 'b0c4c8', 'default', 0], [71, 7, '71807b', 'default', 0], [79, 6, '9fb3b8', 'default', 0], [86, 9, '71807b', 'default', 0]])
  const widthsKept = fromLong.text[0]!.length === 35 && fromLong.text[1]!.length === recorded('mercury-28', 'working-28').text[1]!.length && fromLong.text[0]!.startsWith('│ │ mercury ▸') && fromLong.text[1]!.includes('mercury ⌥ main  ⇧← back')
  console.log(`  [${stylesSame && nameRun && statusRuns && widthsKept ? 'PASS' : 'FAIL'}] two checkouts of different name lengths store byte-identical rows, styles included: the checkout words' runs take the fixed spelling's widths (the folder's dim run, the branch's run) and the freed cells join the longer neighbouring padding run, so a right-aligned chip stays right-aligned — ${JSON.stringify(fromLong.styles)}${fixHint(stylesSame && nameRun && statusRuns && widthsKept, 'fix the style-run rewrite in canonicalizeCheckoutRows in scripts/ui/visualBaseline.ts')}`)
  if (!(stylesSame && nameRun && statusRuns && widthsKept)) fail = 1
  const fromLane = recorded('d4', 'd4-d4')
  const rail = (name: string) => canonicalizeCheckoutRows(oneRow(`files · ${name}` + ' '.repeat(16 - name.length) + '│ transcript'), { basename: name, branch: 'x' }).text[0]
  const narrowChip = (name: string, shown: string) => canonicalizeCheckoutRows(oneRow('✶ Mercury · ready · Opus 5.5 · effort high · ctx ≈0% · ' + shown), { basename: name, branch: `${name}-${name}` }).text[0]
  const shortSame =
    JSON.stringify(fromLane) === JSON.stringify(fromLong) &&
    inlineBand('d4', 'd4-d4') === inlineBand('mercury-28', 'working-28') &&
    rail('d4') === rail('some-worktree') &&
    rail('d4') === 'files · mercury' + ' '.repeat(9) + '│ transcript' &&
    narrowChip('dz', 'dz ⌥…') === narrowChip('some-worktree', 'some…') &&
    narrowChip('dz', 'dz ⌥…')!.endsWith('ctx ≈0% · merc…')
  console.log(`  [${shortSame ? 'PASS' : 'FAIL'}] a checkout named shorter than the fixed spelling stores the same bytes as a longer one, styles included: the cells the longer spelling needs come out of the padding run that holds the slack — ${JSON.stringify([fromLane.text, rail('d4')])}${fixHint(shortSame, 'fix widen in canonicalizeCheckoutRows in scripts/ui/visualBaseline.ts')}`)
  if (!shortSame) fail = 1
  console.log(`  [${clippedOk ? 'PASS' : 'FAIL'}] the narrow statusline's clipped checkout chip (ctx — · some…) stores the fixed spelling's prefix at the same width; a clipped word elsewhere and a clip longer than the fixed spelling are left as captured — ${JSON.stringify(clippedCanon)}${fixHint(clippedOk, 'fix canonicalizeCheckoutRows in scripts/ui/visualBaseline.ts')}`)
  if (!clippedOk) fail = 1
  console.log(`  [${restingNamed ? 'PASS' : 'FAIL'}] the resting row names no checkout, so the canonical spelling leaves it as captured${fixHint(restingNamed, 'fix canonicalizeCheckoutRows in scripts/ui/visualBaseline.ts')}`)
  if (!restingNamed) fail = 1

  const hintMac = `shift + ↵ for a new line · ⇧← ${SESSIONS_STOP}`.padEnd(120)
  const hintLinux = `shift + ↵ for a new line · shift+← ${SESSIONS_STOP}`.padEnd(120)
  const countsMac = '1 session on · 0 monitors here · 0 crewmates here' + ' '.repeat(20) + `⇧← ${SESSIONS_STOP}`
  const countsLinux = '1 session on · 0 monitors here · 0 crewmates here' + ' '.repeat(15) + `shift+← ${SESSIONS_STOP}`
  const concourseSame = rowOf(hintMac, DEFAULT_MASKS) === rowOf(hintLinux, DEFAULT_MASKS) && rowOf(countsMac, DEFAULT_MASKS) === rowOf(countsLinux, DEFAULT_MASKS)
  const concourseKeepsWords = rowOf(hintLinux, DEFAULT_MASKS).startsWith('shift + ↵ for a new line ·') && rowOf(countsLinux, DEFAULT_MASKS).startsWith('1 session on · 0 monitors here · 0 crewmates here')
  console.log(`  [${concourseSame && concourseKeepsWords ? 'PASS' : 'FAIL'}] the composer hint row and the compact count row canonicalize across the concourse hint's host spellings (⇧← · shift+←) and keep their words — ${JSON.stringify(rowOf(hintLinux, DEFAULT_MASKS))} · ${JSON.stringify(rowOf(countsLinux, DEFAULT_MASKS))}${fixHint(concourseSame && concourseKeepsWords, 'fix the concourse-hint masks in DEFAULT_MASKS in scripts/ui/visualBaseline.ts')}`)
  if (!(concourseSame && concourseKeepsWords)) fail = 1
  const withoutConcourseMask = DEFAULT_MASKS.filter(m => !m.includes(`← ${SESSIONS_STOP}`))
  const concourseDiverged = rowOf(hintMac, withoutConcourseMask) !== rowOf(hintLinux, withoutConcourseMask)
  console.log(`  [${concourseDiverged ? 'PASS' : 'FAIL'}] without the concourse hint's mask the two hosts diverge on that row (no mask read the composer's hint) — the reason the old vocabulary was false`)
  if (!concourseDiverged) fail = 1

  const bandHere = '✶ Mercury · ● ready · Opus 5 · effort high · ctx — · tree ⌥…'
  const bandThere = '✶ Mercury · ● ready · Opus 5 · effort high · ctx — · mercur…'
  const bandHosted = '✶ Mercury · ● ready · Opus 5 · effort high · ctx — · PreRel…'
  const bandSame = rowOf(bandHere, DEFAULT_MASKS) === rowOf(bandThere, DEFAULT_MASKS) && rowOf(bandThere, DEFAULT_MASKS) === rowOf(bandHosted, DEFAULT_MASKS)
  const bandKeepsWords = rowOf(bandThere, DEFAULT_MASKS).startsWith('✶ Mercury · ● ready · Opus 5 · effort high · ctx — ·')
  const chipRowsStillMasked = rowOf('  ▀▀▀▀▀▀▀▀▀   tree ⌥ HEAD · ⤳2', DEFAULT_MASKS) === '⟪row⟫' && rowOf('  ▀▀▀▀▀▀▀▀▀   a-much-longer-checkout-name ⌥lane/x · ⤳2', DEFAULT_MASKS) === '⟪row⟫'
  const railCtxUntouched = rowOf('  · ctx — · 1000k       │', DEFAULT_MASKS) === '  · ctx — · 1000k       │'
  console.log(`  [${bandSame && bandKeepsWords && chipRowsStillMasked && railCtxUntouched ? 'PASS' : 'FAIL'}] the compact band's checkout chip canonicalizes across checkout names cut before the branch glyph, the band's words kept, the wide chip rows still row-masked and the rail's ctx row untouched — ${JSON.stringify(rowOf(bandThere, DEFAULT_MASKS))}${fixHint(bandSame && bandKeepsWords && chipRowsStillMasked && railCtxUntouched, 'fix the checkout-chip masks in DEFAULT_MASKS in scripts/ui/visualBaseline.ts')}`)
  if (!(bandSame && bandKeepsWords && chipRowsStillMasked && railCtxUntouched)) fail = 1
  const glyphOnly = ['row:\\S+ ⌥ ?\\S+']
  const bandDiverged = rowOf(bandHere, glyphOnly) !== rowOf(bandThere, glyphOnly)
  console.log(`  [${bandDiverged ? 'PASS' : 'FAIL'}] keyed on the branch glyph alone the two checkouts diverge on that row (the glyph is cut with the name at 60 columns) — the reason the old vocabulary was false`)
  if (!bandDiverged) fail = 1
}

{
  const { DEFAULT_MASKS, neutralizeGrid } = await import('./visualBaseline.ts')
  const { compactWorkSummaryText } = await import('../../src/screen/tasks/useFocusedWork.ts')
  const { stringWidth } = await import('../../src/screen/renderer/stringWidth.ts')
  const counts = { sessionsOn: 1, monitorsHere: 0, agentsHere: 0, samples: 0 }
  const countRow = (columns: number, hint: string): string => {
    const words = compactWorkSummaryText(counts, Math.max(0, columns - (stringWidth(hint) + 1)))
    return `${words.padEnd(columns - stringWidth(hint) - 1)} ${hint}`
  }
  const oneRow = (text: string) => ({ schema: 1, cols: text.length, rows: 1, text: [text], styles: [[]] })
  const canon = (text: string, masks: string[]): string => neutralizeGrid(oneRow(text), masks).text[0]
  const mac60 = countRow(60, `⇧← ${SESSIONS_STOP}`)
  const linux60 = countRow(60, `shift+← ${SESSIONS_STOP}`)
  const mac80 = countRow(80, `⇧← ${SESSIONS_STOP}`)
  const linux80 = countRow(80, `shift+← ${SESSIONS_STOP}`)
  const mac62 = countRow(62, `⇧← ${SESSIONS_STOP}`)
  const squeezed = mac62.startsWith('1 session on · 0 monitors here · 0 crewmates here') && mac60.startsWith('S:1 · M:0 · C:0') && linux60.startsWith('S:1 · M:0 · C:0')
  console.log(`  [${squeezed ? 'PASS' : 'FAIL'}] at 62 columns the count row keeps its words under the glyph; at 60 it drops to its short form under either hint (the product's own budget: the words take 49 cells beside the glyph hint's 13) — ${JSON.stringify([mac62.trim(), mac60.trim(), linux60.trim()])}${fixHint(squeezed, 'fix compactWorkSummaryText in src/screen/tasks/useFocusedWork.ts, or this proof if its budget changed')}`)
  if (!squeezed) fail = 1
  const rowMasked = canon(mac60, DEFAULT_MASKS) === canon(linux60, DEFAULT_MASKS) && canon(mac60, DEFAULT_MASKS) === '⟪row⟫'
  console.log(`  [${rowMasked ? 'PASS' : 'FAIL'}] the squeezed count row canonicalizes across the hosts as one row${fixHint(rowMasked, 'fix the count-row mask in DEFAULT_MASKS in scripts/ui/visualBaseline.ts')}`)
  if (!rowMasked) fail = 1
  const wide = canon(mac80, DEFAULT_MASKS)
  const wideKept = wide === canon(linux80, DEFAULT_MASKS) && wide.includes('1 session on · 0 monitors here · 0 crewmates here') && !wide.includes(`← ${SESSIONS_STOP}`)
  console.log(`  [${wideKept ? 'PASS' : 'FAIL'}] at 80 columns the count row keeps its words on both hosts and only the hint is masked — ${wide.trim()}${fixHint(wideKept, 'fix the count-row and concourse masks in DEFAULT_MASKS in scripts/ui/visualBaseline.ts')}`)
  if (!wideKept) fail = 1
  const withoutRowMask = DEFAULT_MASKS.filter(m => !m.includes('sessions? on'))
  const linux62 = countRow(62, `shift+← ${SESSIONS_STOP}`)
  const diverged = canon(mac62, withoutRowMask) !== canon(linux62, withoutRowMask)
  console.log(`  [${diverged ? 'PASS' : 'FAIL'}] without the count row's mask the two hosts diverge at 62 columns (the hint's span mask cannot restore the words the spelling squeezed) — the reason the old vocabulary was false`)
  if (!diverged) fail = 1
}

const run = (only?: string): void => {
  const args = ['run', 'scripts/ui/generate-visual-baseline.ts', '--check']
  if (only) args.push('--only', only)
  const r = spawnSync(process.env.BUN ?? `${process.env.HOME}/.bun/bin/bun`, args, {
    encoding: 'utf8',
    timeout: FULL ? 1_800_000 : 300_000,
  })
  const tail = (r.stdout + r.stderr).split('\n').filter(Boolean).slice(-3).join(' · ')
  const ok = r.status === 0
  console.log(`  [${ok ? 'PASS' : 'FAIL'}] baseline check ${only ?? 'FULL MATRIX'} — ${tail}${fixHint(ok, 'run bun run scripts/ui/generate-visual-baseline.ts --check' + (only ? ' --only ' + only : '') + ' and read the first divergence it prints; fix the rendering that changed')}`)
  if (!ok) fail = 1
}

console.log('visual baseline — the committed grids match the live product')
if (FULL) {
  run()
} else {
  for (const id of SPOTS) run(id)
}

{
  const { mkdtempSync, existsSync, readFileSync, rmSync } = await import('node:fs')
  const { tmpdir } = await import('node:os')
  const { join } = await import('node:path')
  const out = mkdtempSync(join(tmpdir(), 'visual-baseline-stamped-'))
  try {
    const r = spawnSync(process.env.BUN ?? `${process.env.HOME}/.bun/bin/bun`, ['run', 'scripts/ui/generate-visual-baseline.ts', '--only', 'frame--100x30--dark--truecolor', '--out', out, '--jobs', '1'], {
      encoding: 'utf8',
      env: { ...process.env, NO_COLOR: '1', FORCE_COLOR: '0' },
      timeout: 300_000,
    })
    const file = join(out, 'grids', 'frame--100x30--dark--truecolor--full.grid.json')
    const grid = existsSync(file) ? (JSON.parse(readFileSync(file, 'utf8')) as { text: string[]; styles: unknown[][] }) : null
    const styled = grid?.styles.reduce((n, row) => n + row.length, 0) ?? 0
    const painted = r.status === 0 && grid !== null && grid.text.some(row => row.trim() !== '')
    console.log(`  [${painted && styled > 0 ? 'PASS' : 'FAIL'}] the truecolor capture launched under an inherited NO_COLOR=1 FORCE_COLOR=0 (a seat's tool shell stamps every command it runs) still carries styled cells — ${styled} style spans, rc=${r.status}${fixHint(painted && styled > 0, 'scripts/ui/generate-visual-baseline.ts must capture styled cells whatever NO_COLOR and FORCE_COLOR the shell inherited; run it with --only frame--100x30--dark--truecolor --out <dir> --jobs 1')}`)
    if (!(painted && styled > 0)) fail = 1
  } finally {
    rmSync(out, { recursive: true, force: true })
  }
}

if (fail) {
  console.log('❌ visual-baseline comparison RED')
  process.exit(1)
}
console.log('✅ visual-baseline comparison green')
