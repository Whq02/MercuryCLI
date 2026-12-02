import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { check, finish, scratchDir, section } from './computerProofKit.ts'
import { allowEverything, ownerOf, pixelOfPointOn, resultOf, toolContext, toolUseTurn, withScreenshot } from './computerToolKit.ts'
import type { DesktopDriver, DesktopTreeElement } from '../../src/integrations/desktop/driver.ts'
import { FILE_CLOSE_MS } from '../../src/tools/computer/call/schema.ts'
const { ComputerTool } = await import('../../src/tools/computer/ComputerTool.ts')
const { resolveDesktopDriver, resetDesktopDriverForTest } = await import('../../src/integrations/desktop/resolveDriver.ts')
const session = await import('../../src/integrations/desktop/desktopSession.ts')
const scratch = scratchDir('file-fill')
const bounds = { x: 0, y: 30, width: 1920, height: 956 }
const app = { identity: 'com.example.Browser', name: 'Browser', pid: 4242, windowId: 'form', title: 'Job application — Example Careers', bounds }
const control = (role: string, title: string, y: number, extra: Record<string, unknown> = {}) => ({ role, title, frame: { x: 400, y, width: 500, height: 32 }, ...extra })
const resume = join(scratch, 'resume.pdf')
writeFileSync(resume, '%PDF-1.4\n')
const scene = join(scratch, 'scene.json')
writeFileSync(scene, JSON.stringify({
  displays: [{ index: 0, id: 'form', originX: 0, originY: 0, width: 1920, height: 1080, scale: 2, primary: true }],
  frontmost: app,
  cursor: { x: 50, y: 50 },
  lines: ['Careers'],
  tree: [{ role: 'AXWindow', title: app.title, focused: true, frame: bounds, children: [
    { role: 'AXWebArea', title: app.title, frame: { x: 0, y: 120, width: 1920, height: 866 }, children: [
      { role: 'AXStaticText', value: 'Tell us about yourself', frame: { x: 400, y: 200, width: 500, height: 20 } },
      control('AXTextField', 'First Name', 300),
      control('AXTextArea', 'Why us', 360, { value: 'old answer' }),
      control('AXTextField', 'Legacy', 420, { settable: false }),
      control('AXSecureTextField', 'Password', 480, { settable: true }),
      control('AXCheckBox', 'Agree', 540, { value: '0' }),
      control('AXPopUpButton', 'Country', 600, { value: 'United Kingdom' }),
      { role: 'AXGroup', title: 'Resume', frame: { x: 400, y: 660, width: 500, height: 80 }, children: [control('AXButton', 'Upload File', 680)] },
      control('AXTextArea', 'Below the fold', 985, { frame: { x: 400, y: 985, width: 500, height: 1 }, visibleFrame: { x: 400, y: 760, width: 500, height: 32 } }),
      control('AXTextArea', 'Collapsed', 985, { frame: { x: 400, y: 985, width: 500, height: 1 } }),
    ] },
  ] }],
}))
process.env.MERCURY_DESKTOP_FAKE_SCENE = scene
resetDesktopDriverForTest()
const resolved = resolveDesktopDriver()
if (resolved.state !== 'ok') throw new Error(resolved.note)
const driver = resolved.driver as DesktopDriver & { acts: { act: string; detail: Record<string, unknown> }[] }
const context = toolContext()
session.forgetDesktopOwner(ownerOf(context))
let serial = 0
const call = async (input: Record<string, unknown>, ctx = context) => resultOf(await ComputerTool.call(input as never, ctx, allowEverything, toolUseTurn(`file-fill-${++serial}`, 'Computer', input) as never))
const validate = async (input: Record<string, unknown>) => ComputerTool.validateInput!(input as never, context)
const acts = (from: number) => driver.acts.slice(from).filter(a => a.act !== 'accessibilityTree' && a.act !== 'capture' && a.act !== 'releaseAll').map(a => a.act === 'keyTap' ? `keyTap ${[...(a.detail.modifiers as string[]), a.detail.key].join('+')}` : a.act)
const upload = { role: 'AXButton', name: 'Upload File' }
const hostPlatform = process.platform
const asPlatform = (platform: NodeJS.Platform) => Object.defineProperty(process, 'platform', { value: platform, configurable: true })
const goToChord = (platform: string) => (platform === 'darwin' ? 'keyTap super+shift+g,' : platform === 'win32' ? '' : 'keyTap control+l,')
const selectAllChord = (platform: string) => (platform === 'darwin' ? 'keyTap super+a' : 'keyTap control+a')

section('§1 file: one step through the native dialog, with words when the dialog never opened')
{
  for (const [label, input, needle] of [
    ['no path', { action: 'file', target: upload }, 'path'],
    ['a relative path', { action: 'file', target: upload, path: 'resume.pdf' }, 'absolute'],
    ['a path that is not a file', { action: 'file', target: upload, path: join(scratch, 'missing.pdf') }, 'not a file'],
    ['a directory', { action: 'file', target: upload, path: scratch }, 'not a file'],
    ['no control', { action: 'file', path: resume }, 'requires x and y'],
  ] as const) {
    const verdict = await validate(input)
    check(`${label} is refused naming the fault`, verdict.result === false && verdict.message.includes(needle), JSON.stringify(verdict))
  }
  check('a control and an existing absolute path are accepted', (await validate({ action: 'file', target: upload, path: resume })).result === true)
  const originalTree = driver.accessibilityTree.bind(driver)
  let dialog: 'never' | 'opens' | 'stays' | 'one-enter' | 'unreadable' = 'opens'
  const sheet: DesktopTreeElement = { depth: 2, role: 'AXSheet', title: 'Open', value: null, frame: { x: 500, y: 200, width: 900, height: 600 } }
  driver.accessibilityTree = async (...args) => {
    const answer = await originalTree(...args)
    if (!answer.ok || dialog === 'never') return answer
    const clicked = driver.acts.findIndex(a => a.act === 'click' && (a.detail.at as { y: number }).y === 696)
    if (clicked < 0) return answer
    if (dialog === 'unreadable') return { ok: false, error: { kind: 'unavailable', note: 'this platform reads no tree' } }
    const enters = driver.acts.slice(clicked).filter(a => a.act === 'keyTap' && a.detail.key === 'enter').length
    const typed = driver.acts.slice(clicked).some(a => a.act === 'typeText')
    if (dialog === 'opens' && typed && enters >= 2) return answer
    if (dialog === 'one-enter' && typed && enters >= 1) return answer
    return { ...answer, value: { ...answer.value, elements: [...answer.value.elements, sheet] } }
  }
  let from = driver.acts.length
  for (const platform of ['darwin', 'linux', 'win32'] as const) {
    asPlatform(platform)
    dialog = 'opens'
    driver.acts.length = 0
    from = driver.acts.length
    const uploaded = await call({ action: 'file', target: upload, path: resume, capture: false })
    check(`${platform}: the upload goes click → dialog → the platform's road to the path → Enter → Enter → dialog gone`, uploaded.outcome === 'succeeded' && uploaded.result.includes('the dialog opened and closed') && uploaded.result.includes('resume.pdf') && acts(from).join(',') === `click,${goToChord(platform)}typeText,keyTap enter,keyTap enter`, `${uploaded.result}\n${acts(from).join(',')}`)
    check(`${platform}: the typed text is the path and nothing else`, driver.acts.slice(from).filter(a => a.act === 'typeText').map(a => a.detail.text).join('|') === resume)
    dialog = 'one-enter'
    driver.acts.length = 0
    from = driver.acts.length
    const oneEnter = await call({ action: 'file', target: upload, path: resume, capture: false })
    check(`${platform}: a dialog that closes on the first Enter gets exactly one Enter, so no key lands on the page behind`, oneEnter.outcome === 'succeeded' && acts(from).join(',') === `click,${goToChord(platform)}typeText,keyTap enter`, `${oneEnter.result}\n${acts(from).join(',')}`)
  }
  asPlatform(hostPlatform)
  driver.acts.length = 0
  dialog = 'never'
  from = driver.acts.length
  const lost = await call({ action: 'file', target: upload, path: resume, durationMs: 200, capture: false })
  check('a click that opens no dialog fails with words and types nothing (the lost upload click)', lost.outcome === 'failed' && lost.result.includes('opened no file dialog within 200ms') && lost.result.includes('nothing typed') && acts(from).join(',') === 'click', `${lost.result}\n${acts(from).join(',')}`)
  from = driver.acts.length
  const stopped = await call({ action: 'sequence', steps: [{ action: 'file', target: upload, path: resume, durationMs: 200 }, { action: 'type', text: 'next field' }], capture: false, settleMs: 0 })
  check('inside a sequence the failed upload stops the sequence before the next keys', stopped.outcome === 'failed' && stopped.result.includes('0/2') && !acts(from).includes('typeText'), stopped.result)
  driver.acts.length = 0
  dialog = 'stays'
  from = driver.acts.length
  const stuck = await call({ action: 'file', target: upload, path: resume, capture: false })
  check('a dialog that stays open after the path fails with words naming it', stuck.outcome === 'failed' && stuck.result.includes('still open') && stuck.result.includes('resume.pdf'), stuck.result)
  driver.acts.length = 0
  dialog = 'unreadable'
  from = driver.acts.length
  const unread = await call({ action: 'file', target: upload, path: resume, durationMs: 200, capture: false })
  check('a tree that cannot be read after the click is unknown, not "no dialog": the words say so and nothing is typed', unread.outcome === 'failed' && unread.result.includes('could not be read') && unread.result.includes('unknown') && !unread.result.includes('opened no file dialog') && acts(from).join(',') === 'click', `${unread.result}\n${acts(from).join(',')}`)
  driver.accessibilityTree = originalTree
  driver.acts.length = 0
  const ownTerminal = driver.ownTerminalApplication.bind(driver)
  driver.ownTerminalApplication = async () => ({ ok: true, value: { ...app } })
  from = driver.acts.length
  const guardedFill = await call({ action: 'fill', target: { role: 'AXTextField', name: 'First Name' }, text: 'never', capture: false })
  const guardedFile = await call({ action: 'file', target: upload, path: resume, capture: false })
  check('fill and file are keystroke acts to the own-terminal guard: both refused in the terminal running this session, nothing sent', guardedFill.outcome === 'failed' && guardedFile.outcome === 'failed' && guardedFill.result.includes('terminal running this session') && guardedFile.result.includes('terminal running this session') && acts(from).length === 0, `${guardedFill.result}\n${guardedFile.result}`)
  driver.ownTerminalApplication = ownTerminal
}

section('§2 fill: the value set through the accessibility API, keystrokes when the element refuses, the value read back')
{
  for (const [label, input, needle] of [
    ['no target', { action: 'fill', text: 'Jane' }, 'target or ref'],
    ['a point instead of a target', { action: 'fill', x: 1, y: 1, text: 'Jane' }, 'fill does not take x'],
    ['no text', { action: 'fill', target: { role: 'AXTextField', name: 'First Name' } }, 'text'],
  ] as const) {
    const verdict = await validate(input)
    check(`${label} is refused naming the fault`, verdict.result === false && verdict.message.includes(needle), JSON.stringify(verdict))
  }
  let from = driver.acts.length
  const filled = await call({ action: 'fill', target: { role: 'AXTextField', name: 'First Name' }, text: 'Jane', capture: false })
  check('a text field takes its value without a click or a keystroke and reads it back', filled.outcome === 'succeeded' && filled.result.includes('value "Jane"') && acts(from).join(',') === 'setValue', `${filled.result}\n${acts(from).join(',')}`)
  const replaced = await call({ action: 'fill', target: { role: 'AXTextArea', name: 'Why us' }, text: 'A long answer\nwith two lines', capture: false })
  check('a text area is replaced, not appended to', replaced.outcome === 'succeeded' && replaced.result.includes('value "A long answer\\nwith two lines"'), replaced.result)
  for (const platform of ['darwin', 'linux'] as const) {
    asPlatform(platform)
    from = driver.acts.length
    const typed = await call({ action: 'fill', target: { role: 'AXTextField', name: 'Legacy' }, text: `typed on ${platform}`, capture: false })
    check(`${platform}: an element that refuses a value is clicked, selected with the platform's chord and typed into, says so and reads the typed value back`, typed.outcome === 'succeeded' && typed.result.includes('by keystrokes') && typed.result.includes(`value "typed on ${platform}"`) && acts(from).join(',') === `setValue,click,${selectAllChord(platform)},typeText`, `${typed.result}\n${acts(from).join(',')}`)
  }
  asPlatform(hostPlatform)
  const secret = await call({ action: 'fill', target: { role: 'AXSecureTextField', name: 'Password' }, text: 'hunter2', capture: false })
  check('a secure field is set and never read back', secret.outcome === 'succeeded' && secret.result.includes('value not read back') && secret.result.includes('secure field') && !secret.result.includes('hunter2'), secret.result)
  from = driver.acts.length
  const clamped = await call({ action: 'fill', target: { role: 'AXTextArea', name: 'Below the fold' }, text: 'scrolled in', capture: false })
  check('an edge-clamped field is scrolled into view and filled in one act, and the words say so', clamped.outcome === 'succeeded' && clamped.result.includes('value "scrolled in"') && clamped.result.includes('scrolled into view first (action)') && acts(from).join(',') === 'scrollToVisible,setValue', `${clamped.result} · ${acts(from).join(',')}`)
  from = driver.acts.length
  const collapsed = await call({ action: 'fill', target: { role: 'AXTextArea', name: 'Collapsed' }, text: 'never', capture: false })
  check('a field that stays a strip after the scroll is refused honestly before anything is set', collapsed.outcome === 'failed' && collapsed.result.includes('was scrolled (action) and is still clipped: the target is squashed to a strip') && collapsed.result.includes('collapsed or covered') && acts(from).join(',') === 'scrollToVisible', `${collapsed.result} · ${acts(from).join(',')}`)
  const settable = driver.setValue
  driver.setValue = async () => ({ ok: true, value: { set: true, value: 'A long answer\nwith two lines', note: null } })
  from = driver.acts.length
  const kept = await call({ action: 'fill', target: { role: 'AXTextArea', name: 'Why us' }, text: 'kept its own', capture: false })
  check('an editor that takes the value but keeps its own text is typed into, and the answer reads the typed text back', kept.outcome === 'succeeded' && kept.result.includes('by keystrokes') && kept.result.includes('value "kept its own"'), `${kept.result}\n${acts(from).join(',')}`)
  driver.setValue = settable
  const setValue = driver.setValue
  driver.setValue = undefined as never
  for (const platform of ['darwin', 'linux'] as const) {
    asPlatform(platform)
    from = driver.acts.length
    const without = await call({ action: 'fill', target: { role: 'AXTextField', name: 'First Name' }, text: 'Janet', capture: false })
    check(`${platform}: a driver without setValue takes the keystroke road with the platform's chord and reads the value back`, without.outcome === 'succeeded' && without.result.includes('by keystrokes') && without.result.includes('value "Janet"') && acts(from).join(',') === `click,${selectAllChord(platform)},typeText`, `${without.result}\n${acts(from).join(',')}`)
  }
  asPlatform(hostPlatform)
  driver.setValue = setValue
}

section('§3 fields: the controls of a form with role, name and value, sized for forms')
{
  const read = await call({ action: 'fields' })
  const rows = read.result.split('\n').filter(line => /^\[\d+\]/.test(line))
  check('fields lists every control once, flat, with its value', read.outcome === 'succeeded' && read.result.includes('fields: Browser — 8 controls') && rows.length === 8, read.result)
  check('a text field carries the value fill set last, by keystrokes or by the API', rows.some(row => /^\[\d+\] AXTextField "First Name" "Janet"$/.test(row)) && rows.some(row => /^\[\d+\] AXTextField "Legacy" "typed on linux"$/.test(row)), read.result)
  check('an empty field reads as an empty value, not as missing', rows.some(row => /^\[\d+\] AXTextArea "Collapsed" ""$/.test(row)), read.result)
  check('a secure field shows no value', rows.some(row => /^\[\d+\] AXSecureTextField "Password" \(secure\)$/.test(row)) && !read.result.includes('hunter2'), read.result)
  check('choice controls carry their state', rows.some(row => /^\[\d+\] AXCheckBox "Agree" "0"$/.test(row)) && rows.some(row => /^\[\d+\] AXPopUpButton "Country" "United Kingdom"$/.test(row)), read.result)
  check('buttons, static text and groups are not controls of the form', !read.result.includes('Upload File') && !read.result.includes('Tell us') && !read.result.includes('AXGroup'), read.result)
  const ref = Number(/\[(\d+)\] AXTextArea "Why us"/.exec(read.result)?.[1])
  const byRef = await call({ action: 'fill', ref, text: 'by ref', capture: false })
  check('a fields row number is a ref fill can take', byRef.outcome === 'succeeded' && byRef.result.includes('value "by ref"'), byRef.result)
  const capped = await call({ action: 'fields', limit: 2 })
  check('limit caps the rows and says the list goes on', capped.outcome === 'succeeded' && capped.result.split('\n').filter(line => /^\[\d+\]/.test(line)).length === 2 && capped.result.includes('truncated: more controls'), capped.result)
  const rooted = await call({ action: 'fields', root: { role: 'AXGroup', name: 'Resume' } })
  check('root narrows the read to that subtree', rooted.outcome === 'succeeded' && rooted.result.includes('0 controls'), rooted.result)
  session.forgetDesktopOwner(ownerOf(context))
  const permission = await ComputerTool.checkPermissions({ action: 'fields' } as never, context)
  check('fields asks like tree and is a read', permission.behavior === 'ask' && ComputerTool.isReadOnly({ action: 'fields' } as never) === true, JSON.stringify(permission))
}

section('§4 file on a page that already holds a dialog of its own (e.g. a modal composer)')
{
  const originalTree = driver.accessibilityTree.bind(driver)
  let sheetMode: 'one-enter' | 'two-enter' | 'never' = 'one-enter'
  let dialogDepth = 3
  const sheet: DesktopTreeElement = { depth: 2, role: 'AXSheet', title: 'Open', value: null, frame: { x: 500, y: 200, width: 900, height: 600 } }
  driver.accessibilityTree = async (targetApp, limits, signal) => {
    const answer = await originalTree(targetApp, limits, signal)
    if (!answer.ok) return answer
    const clicked = driver.acts.findIndex(a => a.act === 'click' && (a.detail.at as { y: number }).y === 696)
    const typed = clicked >= 0 && driver.acts.slice(clicked).some(a => a.act === 'typeText')
    const enters = clicked >= 0 ? driver.acts.slice(clicked).filter(a => a.act === 'keyTap' && a.detail.key === 'enter').length : 0
    const sheetClosed = (sheetMode === 'one-enter' && typed && enters >= 1) || (sheetMode === 'two-enter' && typed && enters >= 2)
    const sheetOpen = clicked >= 0 && sheetMode !== 'never' && !sheetClosed
    const elements = [...answer.value.elements]
    let focused = answer.value.focused ?? null
    if (limits.depth >= dialogDepth) {
      const pageDialog: DesktopTreeElement = {
        depth: dialogDepth,
        role: 'AXGroup (AXApplicationDialog)',
        title: 'Compose post',
        value: null,
        frame: sheetClosed ? { x: 350, y: 120, width: 600, height: 720 } : { x: 350, y: 180, width: 600, height: 600 },
        focused: clicked >= 0 && !sheetOpen,
      }
      const webArea = elements.findIndex(row => row.role === 'AXWebArea')
      elements.splice(webArea + 1, 0, pageDialog)
      if (pageDialog.focused) focused = { ...pageDialog, depth: 0 }
    }
    if (sheetOpen) elements.push(sheet)
    return { ...answer, value: { ...answer.value, elements, focused } }
  }
  const shot = await withScreenshot(ComputerTool, context, 'file-page-dialog-shot', { action: 'screenshot', full: true })
  const uploadPixel = pixelOfPointOn(shot.screen, 650, 696)
  for (const platform of ['darwin', 'linux', 'win32'] as const) {
    asPlatform(platform)
    dialogDepth = 3
    sheetMode = 'one-enter'
    driver.acts.length = 0
    const from = driver.acts.length
    const started = Date.now()
    const uploaded = await call({ action: 'file', target: upload, path: resume, settleMs: 0, capture: false })
    const elapsed = Date.now() - started
    check(
      `${platform}: with a page dialog already open, a file sheet that closes on the first Enter succeeds with exact path keys, no stray Enter, and does not wait out FILE_CLOSE_MS`,
      uploaded.outcome === 'succeeded' && uploaded.result.includes('the dialog opened and closed') && uploaded.result.includes('resume.pdf') && acts(from).join(',') === `click,${goToChord(platform)}typeText,keyTap enter` && driver.acts.slice(from).filter(a => a.act === 'typeText').map(a => a.detail.text).join('|') === resume && elapsed < FILE_CLOSE_MS / 2,
      `${uploaded.outcome} (${elapsed}ms): ${uploaded.result}\n${acts(from).join(',')}`,
    )
  }
  asPlatform('darwin')
  dialogDepth = 15
  sheetMode = 'one-enter'
  driver.acts.length = 0
  let from = driver.acts.length
  let started = Date.now()
  const byPixels = await call({ action: 'file', x: uploadPixel.x, y: uploadPixel.y, path: resume, settleMs: 0, capture: false }, shot.context)
  let elapsed = Date.now() - started
  check(
    'by x/y with a deep page dialog past TREE_DEPTH_DEFAULT, the file sheet closes cleanly without a stray Enter or waiting out FILE_CLOSE_MS',
    byPixels.outcome === 'succeeded' && byPixels.result.includes('the dialog opened and closed') && acts(from).join(',') === `click,${goToChord('darwin')}typeText,keyTap enter` && elapsed < FILE_CLOSE_MS / 2,
    `${byPixels.outcome} (${elapsed}ms): ${byPixels.result}\n${acts(from).join(',')}`,
  )
  dialogDepth = 3
  sheetMode = 'two-enter'
  driver.acts.length = 0
  from = driver.acts.length
  started = Date.now()
  const twoEnter = await call({ action: 'file', target: upload, path: resume, settleMs: 0, capture: false })
  elapsed = Date.now() - started
  check(
    'with a page dialog already open, a file sheet that needs a second Enter still gets it and closes cleanly',
    twoEnter.outcome === 'succeeded' && twoEnter.result.includes('the dialog opened and closed') && acts(from).join(',') === `click,${goToChord('darwin')}typeText,keyTap enter,keyTap enter` && elapsed < FILE_CLOSE_MS / 2,
    `${twoEnter.outcome} (${elapsed}ms): ${twoEnter.result}\n${acts(from).join(',')}`,
  )
  sheetMode = 'never'
  driver.acts.length = 0
  from = driver.acts.length
  const noSheet = await call({ action: 'file', target: upload, path: resume, durationMs: 200, settleMs: 0, capture: false })
  check(
    'with a page dialog already open and no file sheet opening, file fails naming no file dialog and types nothing',
    noSheet.outcome === 'failed' && noSheet.result.includes('file failed:') && noSheet.result.includes('opened no file dialog within 200ms') && noSheet.result.includes('nothing typed') && acts(from).join(',') === 'click',
    `${noSheet.outcome}: ${noSheet.result}\n${acts(from).join(',')}`,
  )
  asPlatform(hostPlatform)
  driver.accessibilityTree = originalTree
}

section('§5 file on macOS: the panel is read before any key, and Open is confirmed once the go-to sheet has closed')
{
  const readTree = driver.accessibilityTree.bind(driver)
  const tapKey = driver.keyTap.bind(driver)
  const typeKeys = driver.typeText.bind(driver)
  const clickAt = driver.click.bind(driver)
  type Opens = { kind: 'open' | 'save' | 'menu' | 'windows'; shell: string; underDialog: boolean; goToCloseMs: number; selectMs: number; glimpse: boolean }
  type Panel = { up: boolean; shownAt: number; menu: boolean; goTo: boolean; closesAt: number; glimpsed: boolean; path: string; chosen: string; saved: boolean; lost: number; stray: string[] }
  const openSheet: Opens = { kind: 'open', shell: 'AXSheet', underDialog: false, goToCloseMs: 0, selectMs: 600, glimpse: false }
  const SAVE_FOCUS_MS = 200
  const closedPanel = (): Panel => ({ up: false, shownAt: 0, menu: false, goTo: false, closesAt: 0, glimpsed: false, path: '', chosen: '', saved: false, lost: 0, stray: [] })
  let opens = openSheet
  let panel = closedPanel()
  const row = (depth: number, role: string, extra: Partial<DesktopTreeElement> = {}): DesktopTreeElement => ({ depth, role, title: null, value: null, frame: null, ...extra })
  const goToShown = () => panel.goTo && (panel.closesAt === 0 || Date.now() < panel.closesAt)
  const pageHoldsFocus = () => opens.underDialog && !panel.goTo
  const panelRows = (): DesktopTreeElement[] => {
    if (opens.kind === 'windows') return [row(1, 'AXWindow (AXDialog)', { title: 'Open' }), row(2, 'AXComboBox', { title: 'File name:', value: panel.path || null, focused: true }), row(2, 'AXButton', { title: 'Open' }), row(2, 'AXButton', { title: 'Cancel' })]
    const goTo = [row(1, 'AXSheet'), row(2, 'AXTextField', { value: panel.path || null, focused: true })]
    if (goToShown()) return opens.underDialog ? [row(1, opens.shell), ...goTo.map(inner => ({ ...inner, depth: inner.depth + 1 }))] : goTo
    if (opens.kind === 'save') return [row(1, opens.shell), row(2, 'AXSplitGroup'), row(3, 'AXTextField', { value: 'Untitled', focused: Date.now() - panel.shownAt >= SAVE_FOCUS_MS }), row(2, 'AXButton', { title: 'Cancel' }), row(2, 'AXButton', { title: 'Save' })]
    return [row(1, opens.shell), row(2, 'AXSplitGroup'), row(3, 'AXSplitGroup'), row(4, 'AXBrowser'), row(5, 'AXScrollArea'), row(6, 'AXScrollArea'), row(7, 'AXList', { focused: !pageHoldsFocus() }), row(2, 'AXButton', { title: 'Cancel' }), row(2, 'AXButton', { title: 'Open' })]
  }
  const enter = (): void => {
    const now = Date.now()
    if (opens.kind === 'windows') {
      panel.chosen = panel.path
      panel.up = false
    } else if (panel.goTo && panel.closesAt === 0) panel.closesAt = now + opens.goToCloseMs
    else if (panel.goTo && now < panel.closesAt) panel.lost += 1
    else if (opens.kind === 'save') {
      panel.saved = true
      panel.up = false
    } else if (panel.goTo && now >= panel.closesAt + opens.selectMs) {
      panel.chosen = panel.path
      panel.up = false
    } else panel.lost += 1
  }
  driver.click = async (at, button, count, signal) => {
    const done = await clickAt(at, button, count, signal)
    if (!done.ok || at.y !== 696) return done
    if (opens.kind === 'menu') panel.menu = true
    else {
      panel.up = true
      panel.shownAt = Date.now()
    }
    return done
  }
  driver.keyTap = async (key, modifiers, signal) => {
    const done = await tapKey(key, modifiers, signal)
    if (!done.ok) return done
    const chord = [...modifiers, key].join('+')
    if (!panel.up) {
      panel.stray.push(chord)
      panel.menu = false
    } else if (chord === 'super+shift+g') panel.goTo = true
    else if (key === 'enter') enter()
    return done
  }
  driver.typeText = async (text, options, signal) => {
    const done = await typeKeys(text, options, signal)
    if (!done.ok) return done
    if (panel.up && (opens.kind === 'windows' || (panel.goTo && panel.closesAt === 0))) panel.path += text
    else {
      panel.stray.push(text)
      panel.menu = false
    }
    return done
  }
  driver.accessibilityTree = async (targetApp, limits, signal) => {
    const answer = await readTree(targetApp, limits, signal)
    if (!answer.ok) return answer
    const page = answer.value.elements.map(element => (element.title === 'Why us' ? { ...element, focused: pageHoldsFocus() } : opens.underDialog && element.role === 'AXWindow' ? { ...element, role: 'AXWindow (AXDialog)' } : element))
    if (panel.menu) page.splice(page.findIndex(element => element.role === 'AXWebArea') + 1, 0, row(3, 'AXGroup (AXApplicationDialog)', { title: 'Media' }), row(4, 'AXMenuItem', { title: 'Upload' }))
    if (!panel.up) return { ...answer, value: { ...answer.value, elements: page } }
    if (opens.glimpse && panel.closesAt > 0 && Date.now() >= panel.closesAt && !panel.glimpsed) {
      panel.glimpsed = true
      return { ...answer, value: { ...answer.value, elements: page } }
    }
    const rows = panelRows()
    const focus = pageHoldsFocus() ? page.find(element => element.focused === true) : rows.find(element => element.focused === true)
    const elements = opens.kind === 'windows' ? [...page, ...rows] : opens.underDialog ? [...page, ...rows.map(inner => ({ ...inner, depth: inner.depth + 1 }))] : [page[0]!, ...rows]
    return { ...answer, value: { ...answer.value, elements, focused: focus ? { ...focus, depth: 0 } : null } }
  }
  const fileOn = async (platform: NodeJS.Platform, scene: Partial<Opens>, input: Record<string, unknown> = {}) => {
    asPlatform(platform)
    opens = { ...openSheet, ...scene }
    panel = closedPanel()
    driver.acts.length = 0
    const answer = await call({ action: 'file', target: upload, path: resume, settleMs: 0, capture: false, ...input })
    return { ...answer, keys: acts(0).join(','), panel }
  }
  const told = (answer: Awaited<ReturnType<typeof fileOn>>) => `${answer.outcome}: ${answer.result}\n${answer.keys}\nopened ${JSON.stringify(answer.panel.chosen)} · saved ${answer.panel.saved} · Enters lost ${answer.panel.lost} · keys the page took: ${answer.panel.stray.join(' | ') || 'none'}`
  const menu = await fileOn('darwin', { kind: 'menu' }, { durationMs: 200 })
  check('darwin: a button that opens a dialog of the page, not a native panel, gets no key: the answer says no file dialog opened and nothing was typed', menu.outcome === 'failed' && menu.result.includes('opened no file dialog within 200ms') && menu.result.includes('nothing typed') && menu.keys === 'click' && menu.panel.stray.length === 0, told(menu))
  for (const [label, scene] of [
    ['an Open sheet takes the go-to chord, the path and Enter, then one Enter more on Open once the file is selected', {}],
    ['an Open panel in a window of its own is driven the same', { shell: 'AXWindow (AXDialog)' }],
    ['an Open sheet read under a dialog window that was already up, whose own text box still holds the focus, is not taken for a panel that wants text', { underDialog: true }],
    ['a read that shows only the page\'s window while the go-to sheet closes does not end the upload: Open still gets its Enter', { glimpse: true }],
    ['a go-to sheet that takes 1.5 s to close gets no Enter while it stands: Open gets it after', { goToCloseMs: 1500, selectMs: 200 }],
  ] as const) {
    const answer = await fileOn('darwin', scene)
    check(`darwin: ${label}`, answer.outcome === 'succeeded' && answer.result.includes('the dialog opened and closed') && answer.keys === 'click,keyTap super+shift+g,typeText,keyTap enter,keyTap enter' && answer.panel.chosen === resume && answer.panel.lost === 0 && answer.panel.stray.length === 0, told(answer))
  }
  const save = await fileOn('darwin', { kind: 'save' })
  check('darwin: a Save panel gets no key, and the answer says it is no file-open dialog and nothing was typed', save.outcome === 'failed' && save.result.includes('not a file-open dialog') && save.result.includes('nothing typed') && save.keys === 'click' && !save.panel.saved, told(save))
  const windows = await fileOn('win32', { kind: 'windows' })
  check('win32: a dialog that starts in its File name box takes the path and one Enter, as on 1.1.1', windows.outcome === 'succeeded' && windows.result.includes('the dialog opened and closed') && windows.keys === 'click,typeText,keyTap enter' && windows.panel.chosen === resume && windows.panel.stray.length === 0, told(windows))
  asPlatform(hostPlatform)
  driver.accessibilityTree = readTree
  driver.keyTap = tapKey
  driver.typeText = typeKeys
  driver.click = clickAt
}
finish('prove-computer-file-fill')
