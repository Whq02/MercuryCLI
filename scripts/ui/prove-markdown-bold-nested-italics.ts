#!/usr/bin/env bun
import * as React from 'react'
import { pinScratchHome, pinSourceRef, releaseScratchHome } from '../lib/settingsPopupHarness.ts'

pinSourceRef()
const home = pinScratchHome('markdown-bold')

const { default: chalk } = await import('chalk')
const { enableConfigs } = await import('../../src/platform/config/globalConfig.ts')
const { applyMarkdown } = await import('../../src/screen/messages/markdownText.ts')
const { Markdown } = await import('../../src/screen/messages/Markdown.tsx')
const { AppStateProvider } = await import('../../src/screen/app-state/AppState.tsx')
const { getDefaultAppState } = await import('../../src/screen/app-state/AppStateStore.ts')
const { renderToAnsiString } = await import('../../src/screen/renderer/staticRender.tsx')
const { color } = await import('../../src/screen/theme/color.ts')

enableConfigs()
const HINT = 'change pairStrong in src/screen/messages/markdownText.ts, which renderChildren runs over every list of inline tokens before they are formatted'
let failures = 0
let checks = 0
function check(label: string, good: boolean, detail = ''): void {
  checks++
  if (!good) failures++
  console.log(`  [${good ? 'PASS' : 'FAIL'}] ${label}${good ? '' : ` — ${detail} — ${HINT}`}`)
}
const section = (title: string): void => console.log(`\n${'─'.repeat(76)}\n${title}`)
const j = (value: unknown): string => JSON.stringify(value)

type Painted = { text: string; bold: string; italic: string; tinted: string }
function paint(ansi: string): Painted {
  const on = { bold: false, italic: false, tinted: false }
  const cells: Array<{ ch: string; bold: boolean; italic: boolean; tinted: boolean }> = []
  let at = 0
  for (const sgr of ansi.matchAll(/\x1b\[([0-9;]*)m/g)) {
    for (const ch of ansi.slice(at, sgr.index)) cells.push({ ch, ...on })
    at = sgr.index + sgr[0].length
    const codes = sgr[1] === '' ? [0] : sgr[1]!.split(';').map(Number)
    for (let i = 0; i < codes.length; i++) {
      const code = codes[i]!
      if (code === 38 || code === 48) {
        if (code === 38) on.tinted = true
        i += codes[i + 1] === 2 ? 4 : 2
      } else if (code === 0) Object.assign(on, { bold: false, italic: false, tinted: false })
      else if (code === 1) on.bold = true
      else if (code === 22) on.bold = false
      else if (code === 3) on.italic = true
      else if (code === 23) on.italic = false
      else if (code === 39) on.tinted = false
      else if ((code >= 30 && code <= 37) || (code >= 90 && code <= 97)) on.tinted = true
    }
  }
  for (const ch of ansi.slice(at)) cells.push({ ch, ...on })
  const runs = (flag: 'bold' | 'italic' | 'tinted'): string => {
    const found: string[] = []
    let open = false
    for (const cell of cells) {
      if (!cell[flag]) open = false
      else if (open) found[found.length - 1] += cell.ch
      else {
        found.push(cell.ch)
        open = true
      }
    }
    return found.join(' | ')
  }
  return { text: cells.map(cell => cell.ch).join(''), bold: runs('bold'), italic: runs('italic'), tinted: runs('tinted') }
}
const md = (source: string): Painted => paint(applyMarkdown(source, 'dark', null, 100))
const bytes = (source: string): string => applyMarkdown(source, 'dark', null, 100)

section('§1 a bold label that holds a nested italic and ends in punctuation is bold to its last mark')
{
  const landed = md('- **Better code reading *(landed)*:** text')
  check('a bold label with an italic note before its colon: bold from "Better" to the colon, "(landed)" italic inside it, no asterisk left on screen', landed.text === '- Better code reading (landed): text' && landed.bold === 'Better code reading (landed):' && landed.italic === '(landed)', j(landed))
  for (const mark of [':', '.', ',', ';', '!', '?']) {
    const shown = md(`**a *(b)*${mark}** c`)
    check(`a nested italic that ends in a bracket, then ${j(mark)}, then the closing run`, shown.text === `a (b)${mark} c` && shown.bold === `a (b)${mark}` && shown.italic === '(b)', j(shown))
  }
  const quoted = md('**a *"b"*:** c')
  check('a nested italic that ends in a quotation mark', quoted.text === 'a "b": c' && quoted.bold === 'a "b":' && quoted.italic === '"b"', j(quoted))
  const twice = md('**a *(b)*:** c **d *(e)*;** f')
  check('two such labels on one line are two bold runs', twice.text === 'a (b): c d (e); f' && twice.bold === 'a (b): | d (e);' && twice.italic === '(b) | (e)', j(twice))
  const nearest = md('**a **b *(c)*:** d')
  check('the closing run takes the nearest run that can open, and the run before it stays as typed', nearest.text === '**a b (c): d' && nearest.bold === 'b (c):', j(nearest))
  const nearestPiece = md('**a `x` **b *(c)*:** d')
  check('with inline code between two runs that can open, the later one is taken', nearestPiece.text === '**a x b (c): d' && nearestPiece.bold === 'b (c):' && nearestPiece.tinted === 'x', j(nearestPiece))
  const stray = md('x *(y)*:** a **b *(c)*:** d')
  check('a closing run with nothing to open it stays as typed, and the label after it is still bold', stray.text === 'x (y):** a b (c): d' && stray.bold === 'b (c):' && stray.italic === '(y) | (c)', j(stray))
}

section('§2 inline code and the nested italic both keep their own paint inside the bold')
{
  const edit = md('- **1-call `Edit` on unread files *(local)*:** text')
  check('a bold label that holds inline code and an italic note: bold to the colon, `Edit` in the code colour, "(local)" italic', edit.text === '- 1-call Edit on unread files (local): text' && edit.bold === '1-call Edit on unread files (local):' && edit.italic === '(local)' && edit.tinted === 'Edit', j(edit))
  const leading = md('**`Edit` first *(x)*:** y')
  check('inline code straight after the opening run', leading.text === 'Edit first (x): y' && leading.bold === 'Edit first (x):' && leading.tinted === 'Edit', j(leading))
  const trailing = md('**a *(b)*,`c`** d')
  check('inline code straight before the closing run', trailing.text === 'a (b),c d' && trailing.bold === 'a (b),c' && trailing.tinted === 'c', j(trailing))
  const heading = md('## **Better *(x)*:** y')
  check('in a heading no asterisk is left on screen', heading.text === 'Better (x): y' && heading.italic === '(x)', j(heading))
  const quote = md('> **a *(b)*:** c')
  check('in a quotation the label is bold', quote.text.endsWith('a (b): c') && quote.bold === 'a (b):', j(quote))
  const numbered = md('1. **a *(b)*:** c\n\n2. **d *(e)*.** f')
  check('in a numbered list with blank lines between its items', numbered.text === '1. a (b): c\n2. d (e). f' && numbered.bold === 'a (b): | d (e).', j(numbered))
  const table = md('| k | v |\n|---|---|\n| **a *(b)*:** | c |')
  check('in a table cell', table.text.includes('a (b):') && !table.text.includes('*') && table.bold === 'a (b):', j(table))
}

section('§3 what is not bold stays as typed: code, escapes, spaced runs, globs, pointers')
{
  for (const [label, source, text, italic] of [
    ['a fenced code block', '```\n**a *(b)*:** c\n```', '**a *(b)*:** c', ''],
    ['an inline code span', '`**a *(b)*:**` c', '**a *(b)*:** c', ''],
    ['escaped asterisks', '\\*\\*a *(b)*:\\*\\* c', '**a (b):** c', '(b)'],
    ['arithmetic', '2 ** 3 *(x)*, 4 ** 5', '2 ** 3 (x), 4 ** 5', '(x)'],
    ['runs with a space on both sides', 'a ** b *(c)*: ** d', 'a ** b (c): ** d', '(c)'],
    ['one glob', 'match **/*.ts *(all)*, done', 'match **/*.ts (all), done', '(all)'],
    ['two globs that each start a word', '**/*.ts *(all)*, **/*.js', '**/*.ts (all), **/*.js', '(all)'],
    ['pointers', 'char **argv *(x)*, char **envp', 'char **argv (x), char **envp', '(x)'],
    ['a closing run with a letter straight after it', '**a *(b)*:**c', '**a (b):**c', '(b)'],
    ['an opening run with a letter straight before it', 'x**a *(b)*:** c', 'x**a (b):** c', '(b)'],
    ['a closing run with a slash straight after it', '**a *(b)*:**/c', '**a (b):**/c', '(b)'],
    ['a closing run with a space before it', '**a *(b)*: ** c', '**a (b): ** c', '(b)'],
    ['an opening run with a space after it', '** a *(b)*:** c', '** a (b):** c', '(b)'],
    ['an opening run with a slash straight before it', 'x/**a *(b)*:** c', 'x/**a (b):** c', '(b)'],
    ['an opening run of three', '***a *(b)*:** c', '***a (b):** c', '(b)'],
  ] as const) {
    const shown = md(source)
    check(`${label}: nothing is bold and every asterisk that was on screen still is`, shown.text === text && shown.bold === '' && shown.italic === italic, j(shown))
  }
  const paths = md('src/**/*.ts *(all)*, lib/**/*.js')
  check('globs inside paths: nothing is bold and both double runs are still on screen', paths.bold === '' && paths.text.includes('src/**/') && paths.text.includes('lib/**/'), j(paths))
}

section('§4 bold and italic that already paired are painted byte for byte as before')
{
  const tint = color('info', 'dark')
  for (const [source, painted] of [
    ['**bold** and *italic*', `${chalk.bold('bold')} and ${chalk.italic('italic')}`],
    ['**a *b* c** d', `${chalk.bold(`a ${chalk.italic('b')} c`)} d`],
    ['**a *b*:** c', `${chalk.bold(`a ${chalk.italic('b')}:`)} c`],
    ['**a `x`:** c', `${chalk.bold(`a ${tint('x')}:`)} c`],
    ['__a *(b)*:__ c', `${chalk.bold(`a ${chalk.italic('(b)')}:`)} c`],
    ['- **Better code reading (landed):** text', `- ${chalk.bold('Better code reading (landed):')} text`],
  ] as const) {
    check(`${j(source)} is the same bytes`, bytes(source) === painted, `${j(bytes(source))} where ${j(painted)} was painted`)
  }
  check('the mended label is painted as the same label is when marked pairs it itself (an underscore italic)', bytes('**a *(b)*:** c') === bytes('**a _(b)_:** c'), `${j(bytes('**a *(b)*:** c'))} against ${j(bytes('**a _(b)_:** c'))}`)
}

section('§5 the transcript: the Markdown row itself')
{
  for (const [source, bold, italic] of [
    ['- **Better code reading *(landed)*:** text', 'Better code reading (landed):', '(landed)'],
    ['- **1-call `Edit` on unread files *(local)*:** text', '1-call Edit on unread files (local):', '(local)'],
  ] as const) {
    const frame = await renderToAnsiString(React.createElement(AppStateProvider, { initialState: getDefaultAppState(), children: React.createElement(Markdown, { children: source }) }), 100)
    const shown = paint(frame)
    check(`${j(source)} on the row: bold to the colon, the italic inside it, no asterisk on screen`, !shown.text.includes('*') && shown.bold === bold && shown.italic === italic, j({ frame, ...shown }))
    console.log(`      the row's bytes: ${j(frame.trimEnd())}`)
  }
}

await releaseScratchHome(home)
console.log(failures === 0 ? `\nPASS bold with a nested italic is paired (${checks} checks)` : `\nFAIL ${failures} of ${checks} checks`)
process.exit(failures === 0 ? 0 : 1)
