#!/usr/bin/env bun
import { existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { type ArenaRun, grabScreens, requireDist, runArtifactArena, sendStamp } from '../streaming/artifactArena.ts'

requireDist()
;(globalThis as Record<string, unknown>).MACRO = { VERSION: '1.0.0' }
const { BrowserTool } = await import('../../src/tools/browser/BrowserTool.ts')
const TOOL_DESC_LEAD = (await BrowserTool.description({} as never, {} as never)).trim().split(/\s+/).slice(0, 6).join(' ')
if (TOOL_DESC_LEAD === '') throw new Error('BrowserTool.description() returned empty text')

const KEEP = process.argv.includes('--keep')
const arg = (key: string): string | undefined => (process.argv.includes(key) ? process.argv[process.argv.indexOf(key) + 1] : undefined)
const FRAMES = arg('--frames')
if (FRAMES) mkdirSync(FRAMES, { recursive: true })

let failures = 0
let checks = 0
function check(label: string, cond: boolean, detail = ''): void {
  checks++
  if (!cond) failures++
  console.log(`  [${cond ? 'PASS' : 'FAIL'}] ${label}${!cond && detail ? ` — ${detail.slice(0, 600)}` : ''}`)
}
function section(t: string): void {
  console.log('\n' + '─'.repeat(76) + '\n' + t)
}
const rowsHaving = (rows: string[], needle: string): boolean => rows.some(r => r.includes(needle))
const rowMatching = (rows: string[], re: RegExp): string | undefined => rows.find(r => re.test(r))
function save(name: string, rows: string[]): void {
  if (FRAMES) writeFileSync(join(FRAMES, `${name}.txt`), rows.map(r => r.replace(/\s+$/, '')).join('\n') + '\n')
}
function printFrame(label: string, rows: string[]): void {
  console.log(`\n┌── ${label} ──`)
  for (const r of rows) console.log(`│${r.replace(/\s+$/, '')}`)
  console.log('└──')
}
const ESC = '\\x1b'
const downloadCardFix = 'the download card is drawn by src/permissions/cards/browser/BrowserPermissionRequest.tsx (title, dim lines, answers) with words from src/integrations/browser/browserWords.ts'
const originCardFix = 'the origin card is drawn by src/permissions/cards/browser/BrowserPermissionRequest.tsx with its scope lines from src/integrations/browser/browserWords.ts'
const cardNotDeliveredFix = 'the card never painted or the escape was not sent; look at the driver output and the Browser tool permission path that opens src/permissions/cards/browser/BrowserPermissionRequest.tsx'
const escSends = (run: ArenaRun): number[] =>
  run.sendLog.filter(s => Buffer.from(s.b64, 'base64').toString('latin1') === '\x1b').map(s => sendStamp(run, s))

section('provision — the card for the one-time browser download names the build, its size and where it lands, and asks for a download')
{
  const QUESTION = 'Download this browser build?'
  const CARD_UP = 'differently'
  const run = await runArtifactArena({
    cols: 120,
    rows: 36,
    turns: [
      { kind: 'tool_use', preText: 'No browser is available yet; asking to set one up.\n', name: 'Browser', input: { op: 'provision' } },
      { kind: 'text', text: 'Understood, nothing was downloaded.' },
    ],
    sends: ['after:Type a prompt:300:hello', 'after:hello:400:\\r', `after:${CARD_UP}:1500:${ESC}`],
    anchor: { needle: CARD_UP, atMs: 9000 },
    seconds: 26,
    endText: 'Understood, nothing was downloaded.',
    keep: true,
  })
  const escs = escSends(run)
  check('a Browser card painted and the decline was delivered', escs.length === 1, `${cardNotDeliveredFix} · esc at ${escs.join(', ')} · driver: ${run.driverOut.slice(-400)}`)
  if (escs.length === 1) {
    const [card] = grabScreens(run, 120, 36, [escs[0]! - 700])
    const rows = card!.rows
    save('provision-card-120x36', rows)
    printFrame('provision card 120x36', rows)
    check('the card is the download card, not the page-driving card', rowsHaving(rows, 'Browser download') && !rowsHaving(rows, 'drive this page'), `${downloadCardFix}; a provision op must open the dialog titled Browser download`)
    check('the card names the build', /Chrome for Testing \d+\.\d+\.\d+\.\d+ \(current stable\)/.test(rows.join('\n')), `${downloadCardFix}; ${rowMatching(rows, /Chrome for Testing/) ?? '(no build row)'}`)
    check('the card names the download size', /a \d+ MB download/.test(rows.join('\n')), `${downloadCardFix}; ${rowMatching(rows, /download/) ?? '(no size row)'}`)
    check('the card says where the build lands', rowsHaving(rows, 'unpacks to roughly twice that on disk, under') && rowsHaving(rows, join(run.paths.home, '.mercury', 'browsers').slice(0, 30)), `${downloadCardFix}; ${rowMatching(rows, /under /) ?? '(no cache row)'}`)
    check('the card says how to remove it', /\/browser remove \d+\.\d+/.test(rows.join('\n')), `${downloadCardFix}; ${rowMatching(rows, /remove/) ?? '(no remove row)'}`)
    check('the card asks for a download and the yes says so', rowsHaving(rows, QUESTION) && rowsHaving(rows, '1. Yes, download it'), `${downloadCardFix}; the question and the first answer (Yes, download it) must both paint`)
    check('the card does not carry the tool description written for page driving', !rowsHaving(rows, TOOL_DESC_LEAD), `${downloadCardFix}; the card must not print the tool description (${TOOL_DESC_LEAD})`)
    check('the card says nothing moves before the yes', rowsHaving(rows, 'Nothing is downloaded until you say yes'), `${downloadCardFix}; the dim line Nothing is downloaded until you say yes is missing`)
    const [final] = grabScreens(run, 120, 36, [-1])
    save('provision-declined-final-120x36', final!.rows)
    check('the decline landed: the model heard the refusal and the turn settled', rowsHaving(final!.rows, 'Understood, nothing was downloaded.'), `declining the card (esc) must return a refusal to the model and let the turn settle, see the Browser permission path in src/permissions/cards/browser/BrowserPermissionRequest.tsx · ${final!.rows.slice(-12).join(' | ')}`)
    check('nothing was downloaded into the arena home', !existsSync(join(run.paths.home, '.mercury', 'browsers', 'chrome')))
  } else {
    const [final] = grabScreens(run, 120, 36, [-1])
    printFrame('final screen (no card needle)', final!.rows)
  }
  if (!KEEP) run.cleanup()
}

section('first visit — the origin card says what a yes covers: the origin for the session, linked pages read without asking, a new address asked')
{
  const ORIGIN = 'http://127.0.0.1:65530'
  const CARD_UP = 'differently'
  const run = await runArtifactArena({
    cols: 120,
    rows: 36,
    turns: [
      { kind: 'tool_use', preText: 'Opening the page.\n', name: 'Browser', input: { op: 'open', url: `${ORIGIN}/index.html` } },
      { kind: 'text', text: 'Understood, the page was not opened.' },
    ],
    sends: ['after:Type a prompt:300:hello', 'after:hello:400:\\r', `after:${CARD_UP}:1500:${ESC}`],
    anchor: { needle: CARD_UP, atMs: 9000 },
    seconds: 26,
    endText: 'Understood, the page was not opened.',
    keep: true,
  })
  const escs = escSends(run)
  check('the first-visit card painted and the decline was delivered', escs.length === 1, `${cardNotDeliveredFix} · esc at ${escs.join(', ')} · driver: ${run.driverOut.slice(-400)}`)
  if (escs.length === 1) {
    const [card] = grabScreens(run, 120, 36, [escs[0]! - 700])
    const rows = card!.rows
    save('first-visit-card-120x36', rows)
    printFrame('first-visit card 120x36', rows)
    const text = rows.join('\n')
    check('the card is the Browser card with the open line', rowsHaving(rows, '│  Browser') && rowsHaving(rows, `open ${ORIGIN}/index.html`), `${originCardFix}; an open op must show the Browser header and the open line`)
    check('the card says the yes approves the origin for the session', text.includes(`Yes approves ${ORIGIN} for this session`), `${originCardFix}; ${rowMatching(rows, /approves/) ?? '(no scope row)'}`)
    check('the card says linked pages are read without asking and the first act on one asks', rowsHaving(rows, 'Pages it links or redirects to are read') && rowsHaving(rows, 'without asking; the first act'), `${originCardFix}; ${rowMatching(rows, /links or redirects/) ?? '(no linked-pages row)'}`)
    check('the card says a new origin opened by address is asked by name', text.includes('A new origin opened by address is asked by name'), `${originCardFix}; ${rowMatching(rows, /new origin/) ?? '(no new-origin row)'}`)
    check('the card no longer carries the page-driving description', !rowsHaving(rows, TOOL_DESC_LEAD), `${originCardFix}; the card must not print the tool description (${TOOL_DESC_LEAD})`)
    check('the three answers stand: yes, yes for this project, no', rowsHaving(rows, '1. Yes') && rowsHaving(rows, `2. Yes, and don't ask again for ${ORIGIN} in this project`) && rowsHaving(rows, '3. No, and tell Mercury what to do differently (esc)'), `${originCardFix}; the options list (Yes, Yes for this project, No) is built there`)
    const [final] = grabScreens(run, 120, 36, [-1])
    save('first-visit-declined-final-120x36', final!.rows)
    check('the decline landed and the turn settled', rowsHaving(final!.rows, 'Understood, the page was not opened.'), `declining the card (esc) must return a refusal to the model and let the turn settle, see the Browser permission path in src/permissions/cards/browser/BrowserPermissionRequest.tsx · ${final!.rows.slice(-12).join(' | ')}`)
  } else {
    const [final] = grabScreens(run, 120, 36, [-1])
    printFrame('final screen (no card)', final!.rows)
  }
  if (!KEEP) run.cleanup()
}

section('attach — the card names the endpoint, says what Mercury will see, and asks to attach')
{
  const ENDPOINT = 'http://127.0.0.1:65531'
  const CARD_UP = 'differently'
  const attachCardFix = 'the attach card is drawn by src/permissions/cards/browser/BrowserPermissionRequest.tsx with words from src/integrations/browser/browserWords.ts'
  const run = await runArtifactArena({
    cols: 120,
    rows: 36,
    turns: [
      { kind: 'tool_use', preText: 'Joining your browser.\n', name: 'Browser', input: { op: 'attach', endpoint: ENDPOINT } },
      { kind: 'text', text: 'Understood, nothing was attached.' },
    ],
    sends: ['after:Type a prompt:300:hello', 'after:hello:400:\\r', `after:${CARD_UP}:1500:${ESC}`],
    anchor: { needle: CARD_UP, atMs: 9000 },
    seconds: 26,
    endText: 'Understood, nothing was attached.',
    keep: true,
  })
  const escs = escSends(run)
  check('the attach card painted and the decline was delivered', escs.length === 1, `${cardNotDeliveredFix} · esc at ${escs.join(', ')} · driver: ${run.driverOut.slice(-400)}`)
  if (escs.length === 1) {
    const [card] = grabScreens(run, 120, 36, [escs[0]! - 700])
    const rows = card!.rows
    save('attach-card-120x36', rows)
    printFrame('attach card 120x36', rows)
    const flat = rows.map(r => r.replace(/[^\x20-\x7e]/g, ' ').trim()).join(' ').replace(/\s+/g, ' ')
    check('the card is the attach card with the endpoint, not the page-driving card', rowsHaving(rows, 'Browser attach') && rowsHaving(rows, `attach ${ENDPOINT}`) && !rowsHaving(rows, 'drive this page'), `${attachCardFix}; an attach op must open the dialog titled Browser attach`)
    check('the card says what Mercury will see', flat.includes("Mercury will see the titles and addresses of that browser's open tabs."), `${attachCardFix}; ${rowMatching(rows, /titles/) ?? '(no row about titles)'}`)
    check('the card says whose browser it is, that each site asks again, and that close detaches', flat.includes('It is your own browser, signed in as you.') && flat.includes('Each site asks again before Mercury first reads it or acts on it') && flat.includes('close detaches without closing the browser or your tabs'), `${attachCardFix}; ${flat.slice(0, 500)}`)
    check('the card asks to attach, with a yes and a no and no standing rule', rowsHaving(rows, 'Attach Mercury to this browser?') && rowsHaving(rows, '1. Yes') && rowsHaving(rows, '2. No, and tell Mercury what to do differently (esc)') && !flat.includes('ask again for'), `${attachCardFix}; the question and its two answers must paint`)
    check('the card does not carry the description written for the isolated browser', !flat.includes('Chrome for Testing'), `${attachCardFix}; the card must not print the tool description`)
    const [final] = grabScreens(run, 120, 36, [-1])
    save('attach-declined-final-120x36', final!.rows)
    check('the decline landed and the turn settled', rowsHaving(final!.rows, 'Understood, nothing was attached.'), `declining the card (esc) must return a refusal to the model and let the turn settle, see the Browser permission path in src/permissions/cards/browser/BrowserPermissionRequest.tsx · ${final!.rows.slice(-12).join(' | ')}`)
  } else {
    const [final] = grabScreens(run, 120, 36, [-1])
    printFrame('final screen (no card)', final!.rows)
  }
  if (!KEEP) run.cleanup()
}

console.log(`\n${checks} checks, ${failures} failures`)
console.log(failures === 0 ? 'prove-browser-cards-drive: ALL LAWS HOLD' : `prove-browser-cards-drive: ${failures} FAILURE(S)`)
process.exit(failures === 0 ? 0 : 1)
