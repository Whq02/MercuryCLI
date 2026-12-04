import { writeFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { check, finish, scratchDir, section } from './computerProofKit.ts'
import { allowEverything, ownerOf, resultOf, toolContext, toolUseTurn } from './computerToolKit.ts'
import type { DesktopDriver } from '../../src/integrations/desktop/driver.ts'

const { ComputerTool } = await import('../../src/tools/computer/ComputerTool.ts')
const { resolveDesktopDriver, resetDesktopDriverForTest } = await import('../../src/integrations/desktop/resolveDriver.ts')
const { forgetDesktopOwner } = await import('../../src/integrations/desktop/desktopSession.ts')
const { getImageProcessor } = await import('../../src/platform/images/imageProcessor.ts')
const sharp = await getImageProcessor()
const scratch = scratchDir('latency')
const scene = join(scratch, 'scene.json')
writeFileSync(scene, JSON.stringify({ displays: [{ index: 0, id: 'latency', originX: 0, originY: 0, width: 400, height: 300, scale: 1, primary: true }], frontmost: { identity: 'com.example.Browser', name: 'Browser', pid: 456, title: 'Page', windowId: 'page', bounds: { x: 0, y: 0, width: 400, height: 300 } }, tree: [{ role: 'AXButton', title: 'Save', frame: { x: 180, y: 150, width: 40, height: 20 } }] }))
process.env.MERCURY_DESKTOP_FAKE_SCENE = scene
resetDesktopDriverForTest()
const resolution = resolveDesktopDriver()
if (resolution.state !== 'ok') throw new Error(resolution.note)
const driver = resolution.driver as DesktopDriver
const context = toolContext()
forgetDesktopOwner(ownerOf(context))
let serial = 0
const call = async (input: Record<string, unknown>) => resultOf(await ComputerTool.call(input as never, context, allowEverything, toolUseTurn(`latency-${++serial}`, 'Computer', input) as never))
const rows: { operation: string; medianMs: number; minMs: number; maxMs: number; samples: number }[] = []
async function measure(operation: string, input: Record<string, unknown>) {
  await call(input)
  const ms: number[] = []
  for (let n = 0; n < 5; n++) {
    const started = performance.now()
    const result = await call(input)
    check(`${operation} sample ${n + 1} succeeds`, result.outcome === 'succeeded', result.result)
    ms.push(performance.now() - started)
  }
  ms.sort((a, b) => a - b)
  rows.push({ operation, medianMs: +ms[2]!.toFixed(2), minMs: +ms[0]!.toFixed(2), maxMs: +ms[4]!.toFixed(2), samples: 5 })
  check(`${operation} completes below the five-second ceiling`, ms[4]! < 5000, JSON.stringify(ms))
}
section('isolated fake-driver round trips, warm median of five')
await measure('screenshot', { action: 'screenshot' })
await measure('tree', { action: 'tree' })
await measure('click-no-capture', { action: 'click', target: { name: 'Save' }, capture: false })
await measure('click-settle', { action: 'click', target: { name: 'Save' }, capture: true, settleMs: 300 })

section('animation outside the target does not consume the settle cap')
const original = driver.capture.bind(driver)
const captured = await original(0, context.abortController.signal)
if (!captured.ok) throw new Error(captured.error.note)
const frames = await Promise.all([20, 220].map(async value => {
  const rgba = Buffer.alloc(400 * 300 * 4, 255)
  for (let y = 0; y < 30; y++) for (let x = 0; x < 400; x++) rgba[(y * 400 + x) * 4] = value
  return sharp(rgba, { raw: { width: 400, height: 300, channels: 4 } }).png().toBuffer()
}))
let reads = 0
driver.capture = async () => ({ ok: true, value: { ...captured.value, png: frames[reads++ % 2]!, capturedAt: Date.now() } })
const started = performance.now()
const result = await call({ action: 'click', target: { name: 'Save' }, capture: true, settleMs: 1000 })
const elapsed = performance.now() - started
check('settle reports the after-state without target-stability prose', result.outcome === 'succeeded' && result.result.includes('unchanged · now: window "Page"') && !result.result.includes('target region stable'), result.result)
check('target settle uses two captures instead of the animation cap', reads === 2 && elapsed < 900, `${reads} captures, ${elapsed.toFixed(2)} ms`)
check('local settling keeps the whole window at its default of one pixel a point', result.screen?.pointWidth === 400 && result.screen?.pointHeight === 300 && result.screen?.imageWidth === 400 && result.screen?.imageHeight === 300, JSON.stringify(result.screen))
rows.push({ operation: 'animated-target-settle', medianMs: +elapsed.toFixed(2), minMs: +elapsed.toFixed(2), maxMs: +elapsed.toFixed(2), samples: 1 })
driver.capture = original

section('E1: a sequence asks which application is in front once a step and once more before each input, and every guard still reads after the last act')
{
  const { createAssistantMessage } = await import('../../src/engine/messages/messages.ts')
  type ComputerInput = import('../../src/tools/computer/ComputerTool.ts').Input
  type DesktopApp = import('../../src/integrations/desktop/driver.ts').DesktopApplication
  const runTyped = async (input: ComputerInput, ctx = context, door = allowEverything) => {
    const id = `latency-e1-${++serial}`
    const parent = createAssistantMessage({ content: [{ type: 'tool_use', id, name: 'Computer', input }] })
    return resultOf(await ComputerTool.call(input, ctx, door, parent))
  }
  const origFront = driver.frontmostApplication.bind(driver)
  const origTree = driver.accessibilityTree.bind(driver)
  const origDisplays = driver.displays.bind(driver)
  const origOwn = driver.ownTerminalApplication.bind(driver)
  const origPerms = driver.permissions.bind(driver)
  const origKeyTap = driver.keyTap.bind(driver)
  const origType = driver.typeText.bind(driver)
  const counts = { front: 0, tree: 0, displays: 0, own: 0, perms: 0, keyTaps: 0, typed: 0 }
  const reset = () => { for (const k of Object.keys(counts) as Array<keyof typeof counts>) counts[k] = 0 }
  const browser: DesktopApp = { identity: 'com.example.Browser', name: 'Browser', pid: 456, title: 'Page', windowId: 'page', bounds: { x: 0, y: 0, width: 400, height: 300 } }
  const editor: DesktopApp = { identity: 'com.example.Editor', name: 'Editor', pid: 789, title: 'Doc', windowId: 'doc', bounds: { x: 0, y: 0, width: 400, height: 300 } }
  let injectChallengeOnKey = 0
  let standInReads = 0
  let frontNow: DesktopApp = browser
  let afterFirstKey: DesktopApp | null = null
  let duringSecondTree: DesktopApp | null = null
  let duringFirstWindowRead: DesktopApp | null = null
  driver.frontmostApplication = async () => {
    if (standInReads === 0) counts.front++
    return { ok: true, value: { ...frontNow } }
  }
  driver.accessibilityTree = async (...args) => {
    counts.tree++
    standInReads++
    const res = await origTree(...args).finally(() => { standInReads-- })
    if (duringSecondTree !== null && counts.keyTaps === 1 && args[1].observation !== true) {
      frontNow = duringSecondTree
      duringSecondTree = null
    }
    if (duringFirstWindowRead !== null && counts.keyTaps === 0 && args[1].observation === true) {
      frontNow = duringFirstWindowRead
      duringFirstWindowRead = null
    }
    if (res.ok && injectChallengeOnKey > 0 && counts.keyTaps >= injectChallengeOnKey) {
      return {
        ok: true,
        value: {
          ...res.value,
          elements: [...res.value.elements, { depth: 1, role: 'AXCheckBox', title: "I'm not a robot", value: null, frame: { x: 40, y: 40, width: 200, height: 60 } }],
        },
      }
    }
    return res
  }
  driver.displays = async () => { counts.displays++; return origDisplays() }
  driver.ownTerminalApplication = async (...args) => { counts.own++; return origOwn(...args) }
  driver.permissions = async () => { counts.perms++; return origPerms() }
  driver.keyTap = async (...args) => {
    counts.keyTaps++
    const res = await origKeyTap(...args)
    if (afterFirstKey !== null && counts.keyTaps === 1) {
      frontNow = afterFirstKey
      afterFirstKey = null
    }
    return res
  }
  driver.typeText = async (...args) => { counts.typed++; return origType(...args) }
  const facts = (app: DesktopApp, cursor = 'cursor (200, 160) pt on display 0') => `${cursor} · frontmost ${app.name} — ${app.title}`
  const mapped = 'cursor (200, 160)'
  const twoKeys: ComputerInput = { action: 'sequence', steps: [{ action: 'key', key: 'Enter' }, { action: 'key', key: 'Tab' }], capture: false, settleMs: 0 }

  const seqInput: ComputerInput = {
    action: 'sequence',
    steps: [
      { action: 'key', key: 'cmd+l' },
      { action: 'type', text: 'hello' },
      { action: 'key', key: 'Enter' },
      { action: 'key', key: 'Tab' },
      { action: 'key', key: 'PageDown' },
    ],
    capture: false,
    settleMs: 0,
  }
  const seq = await runTyped(seqInput)
  check('a 5-step sequence of keys answers as before', seq.outcome === 'succeeded' && seq.result === ['sequence 5/5 completed', 'unchanged · now: window "Page" · focus none', `key cmd+l · ${facts(browser, mapped)}`, `type 5 chars · ${facts(browser, mapped)}`, `key Enter · ${facts(browser, mapped)}`, `key Tab · ${facts(browser, mapped)}`, `key PageDown · ${facts(browser, mapped)}`].join('\n'), seq.result)
  check('it asks which application is in front 13 times (one a step, one before each input, one after each of its two window reads and one at the end) and reads the own-terminal guard 15 times (the step\'s permission, before its wait and tree read, before its input); 7 tree reads, no display read, one permission read', counts.front === 13 && counts.own === 15 && counts.tree === 7 && counts.displays === 0 && counts.perms === 1 && counts.keyTaps === 4 && counts.typed === 1, JSON.stringify(counts))

  reset()
  const verified = await runTyped({
    action: 'sequence',
    steps: [{ action: 'key', key: 'Enter', verify: true }, { action: 'key', key: 'Tab' }],
    capture: false,
    settleMs: 0,
  })
  check('explicit step verify:true inside sequence still runs its post-act observation and tree diff', verified.outcome === 'succeeded' && verified.result.includes('no observed change in the tree') && counts.tree === 5, `counts=${JSON.stringify(counts)}\n${verified.result}`)

  reset()
  injectChallengeOnKey = 1
  const denyCaptcha = toolContext({ deny: ['Computer(captcha)'] })
  const challenged = await runTyped(twoKeys, denyCaptcha)
  injectChallengeOnKey = 0
  check('challenge appearing mid-sequence under an unchanged title is still caught before the next step acts', challenged.outcome === 'failed' && challenged.result.includes('Computer(captcha)') && counts.keyTaps === 1, `keyTaps=${counts.keyTaps}\n${challenged.result}`)
  forgetDesktopOwner(ownerOf(denyCaptcha))

  reset()
  const own = await origOwn()
  if (!own.ok || own.value === null) throw new Error('the stand-in names no own terminal')
  const terminal = own.value
  afterFirstKey = terminal
  const intoTerminal = await runTyped({ action: 'sequence', steps: [{ action: 'key', key: 'Enter' }, { action: 'type', text: 'hello' }], capture: false, settleMs: 0 })
  check('a step that leaves the operator\'s own terminal in front: its line names the terminal and the next step is refused before it types', intoTerminal.outcome === 'failed' && intoTerminal.result === ['sequence 1/2 completed · type refused: the application in front is the terminal running this session — a keystroke there would land in this conversation; switch to the target application first; nothing further done', `key Enter · ${facts(terminal)}`].join('\n') && counts.keyTaps === 1 && counts.typed === 0, `${JSON.stringify(counts)}\n${intoTerminal.result}`)

  reset()
  frontNow = browser
  afterFirstKey = terminal
  driver.ownTerminalApplication = async () => ({ ok: true, value: { ...terminal, tty: '/dev/ttys001' } })
  const byTty = await runTyped({ action: 'sequence', steps: [{ action: 'key', key: 'Enter' }, { action: 'type', text: 'hello' }], capture: false, settleMs: 0 })
  driver.ownTerminalApplication = async (...args) => { counts.own++; return origOwn(...args) }
  check("the same where the terminal's window is told by its tty: the refusal's sentence ends before the tty line, which keeps a line of its own", byTty.outcome === 'failed' && byTty.result === ['sequence 1/2 completed · type refused: the application in front is the terminal running this session — a keystroke there would land in this conversation; switch to the target application first; nothing further done', 'Window ownership checked by tty.', `key Enter · ${facts(terminal)}`].join('\n') && counts.typed === 0, `${byTty.result} — the closing words join the refusal's first line: sequenceRoad in src/tools/computer/roads/sequence.ts`)
  reset()
  frontNow = browser
  const doorWords = 'Blocked by the review policy:\n- no typing into Notes\n- ask the owner first'
  let asked = 0
  const door = (async (_tool: unknown, input: unknown) => (++asked === 2 ? { behavior: 'deny', message: doorWords, decisionReason: { type: 'other', reason: doorWords } } : { behavior: 'allow', updatedInput: input })) as unknown as typeof allowEverything
  const byDoor = await runTyped(twoKeys, context, door)
  check("a refusal of several lines that are the door's own words stays whole, the closing words after its last line", byDoor.outcome === 'failed' && byDoor.result === [`sequence 1/2 completed · ${doorWords}; nothing further done`, `key Enter · ${facts(browser)}`].join('\n'), `${byDoor.result} — only the tool's own tty line is set after the closing words: sequenceRoad in src/tools/computer/roads/sequence.ts`)

  reset()
  frontNow = browser
  afterFirstKey = editor
  const denyEditor = toolContext({ deny: ['Computer(app:com.example.Editor)'] })
  const tookFront = await runTyped(twoKeys, denyEditor)
  check('an application that comes to the front by itself after a step: that step\'s line names it and the next step\'s permission judges it, not the one before', tookFront.outcome === 'failed' && tookFront.result.startsWith('sequence 1/2 completed · Driving Editor (com.example.Editor) is denied by the rule Computer(app:com.example.Editor)') && tookFront.result.endsWith(`; nothing further done\nkey Enter · ${facts(editor)}`) && counts.keyTaps === 1, `${JSON.stringify(counts)}\n${tookFront.result}`)

  reset()
  frontNow = browser
  afterFirstKey = editor
  const asksNothing = (async () => ({ behavior: 'allow' as const })) as never
  const unjudged = await runTyped({ action: 'sequence', steps: [{ action: 'key', key: 'Enter' }, { action: 'type', text: 'secret words' }], capture: false, settleMs: 0 }, denyEditor, asksNothing)
  check('a door that answers allow and never asks the tool: each step is still judged by the tool itself, so an application a deny rule names gets nothing typed', unjudged.outcome === 'failed' && unjudged.result.startsWith('sequence 1/2 completed · Driving Editor (com.example.Editor) is denied by the rule Computer(app:com.example.Editor)') && unjudged.result.endsWith(`; nothing further done\nkey Enter · ${facts(editor)}`) && counts.keyTaps === 1 && counts.typed === 0, `${JSON.stringify(counts)}\n${unjudged.result}`)
  forgetDesktopOwner(ownerOf(denyEditor))

  reset()
  frontNow = browser
  duringSecondTree = editor
  const movedUnderRead = await runTyped(twoKeys)
  check('an application that takes the front while a step reads the window\'s tree: the step is refused before its input', movedUnderRead.outcome === 'failed' && movedUnderRead.result === ['sequence 1/2 completed', `key Enter · ${facts(browser)}`, 'key refused: the front window changed before the act — nothing done; take a screenshot and re-issue'].join('\n') && counts.keyTaps === 1, `${JSON.stringify(counts)}\n${movedUnderRead.result}`)

  reset()
  frontNow = browser
  let cards = 0
  const cardBeforeSecond = (async (_tool: unknown, input: ComputerInput) => {
    const verdict = await ComputerTool.checkPermissions(input, context)
    if (verdict.behavior === 'deny') return verdict
    if (++cards === 2) frontNow = terminal
    return { behavior: 'allow' as const, decisionReason: { type: 'permissionPromptTool' as const } }
  }) as never
  const carded = await runTyped(twoKeys, context, cardBeforeSecond)
  check('a card the door itself shows before the second step, answered in the terminal: the first step\'s line names what was in front before the card, and the second step is refused in a lone act\'s words', carded.outcome === 'failed' && carded.result === ['sequence 1/2 completed', `key Enter · ${facts(browser)}`, 'key refused: the screen moved from Browser (com.example.Browser) to Terminal (com.example.Terminal) between the permission check and the act — nothing done; take a screenshot and re-issue'].join('\n') && counts.keyTaps === 1, `${JSON.stringify(counts)}\n${carded.result}`)

  reset()
  frontNow = { ...browser, windowId: 'earlier' }
  await ComputerTool.checkPermissions({ action: 'key', key: 'Tab' }, context)
  frontNow = browser
  const afterLeftover = await runTyped({ action: 'sequence', steps: [{ action: 'wait', durationMs: 0 }, { action: 'key', key: 'Enter' }], capture: false, settleMs: 0 })
  check('a permission check left from a call that never ran does not speak for a step: the sequence reads the window in front itself', afterLeftover.outcome === 'succeeded' && afterLeftover.result === ['sequence 2/2 completed', 'unchanged · now: window "Page" · focus none', `wait 0ms · ${facts(browser)}`, `key Enter · ${facts(browser)}`].join('\n'), afterLeftover.result)

  reset()
  duringFirstWindowRead = { ...browser, windowId: 'second' }
  const secondWindow = await runTyped({ action: 'sequence', steps: [{ action: 'key', key: 'Enter' }], capture: false, settleMs: 0 })
  check('another window of the same application in front by the time the sequence has read the first: the first step acts on the window in front, as a lone act does', secondWindow.outcome === 'succeeded' && secondWindow.result === ['sequence 1/1 completed', 'title unchanged, focus not read · now: window "Page" · focus none', `key Enter · ${facts(browser)}`].join('\n') && counts.keyTaps === 1, `${JSON.stringify(counts)}\n${secondWindow.result}`)

  reset()
  frontNow = browser
  const loneInput: ComputerInput = { action: 'key', key: 'Tab', capture: false, settleMs: 0 }
  await ComputerTool.checkPermissions(loneInput, context)
  const lone = await runTyped(loneInput)
  check('a single act outside a sequence reads what it read before: 7 front reads, 3 own-terminal reads, 2 tree reads, and the same two lines', lone.outcome === 'succeeded' && lone.result === [`key Tab · ${facts(browser)}`, 'unchanged · now: window "Page" · focus none'].join('\n') && counts.front === 7 && counts.own === 3 && counts.tree === 2 && counts.keyTaps === 1, `${JSON.stringify(counts)}\n${lone.result}`)

  driver.frontmostApplication = origFront
  driver.accessibilityTree = origTree
  driver.displays = origDisplays
  driver.ownTerminalApplication = origOwn
  driver.permissions = origPerms
  driver.keyTap = origKeyTap
  driver.typeText = origType
}

section('E2: focusApp skips activation for a proven already-front no-op while preserving switches, grants, capture and cancellation')
{
  const { createAssistantMessage } = await import('../../src/engine/messages/messages.ts')
  const { appApproved } = await import('../../src/integrations/desktop/desktopSession.ts')
  const { WEB_CONTENT_NOTICE } = await import('../../src/tools/shell/webContent.ts')
  type ComputerInput = import('../../src/tools/computer/ComputerTool.ts').Input
  const origFront = driver.frontmostApplication.bind(driver)
  const origFind = driver.findApplication
  const origActivate = driver.activateApplication
  const browser = { identity: 'com.example.Browser', name: 'Browser', pid: 456, title: 'Page', windowId: 'page', bounds: { x: 0, y: 0, width: 400, height: 300 } }
  const editor = { identity: 'com.example.Editor', name: 'Editor', pid: 789, title: 'Doc', windowId: 'doc', bounds: { x: 0, y: 0, width: 400, height: 300 } }
  type DesktopApp = import('../../src/integrations/desktop/driver.ts').DesktopApplication
  let frontApp: DesktopApp = { ...browser }
  let foundApp: DesktopApp = { ...browser }
  let frontCalls = 0
  let activateCalls = 0
  driver.frontmostApplication = async () => { frontCalls++; return { ok: true, value: { ...frontApp } } }
  driver.findApplication = async () => ({ ok: true, value: { ...foundApp } })
  driver.activateApplication = async target => {
    activateCalls++
    frontApp = { ...target }
    return { ok: true, value: { ...target } }
  }
  const runFocus = async (input: ComputerInput, ctx = context) => {
    const id = `latency-e2-${++serial}`
    const parent = createAssistantMessage({ content: [{ type: 'tool_use', id, name: 'Computer', input }] })
    return resultOf(await ComputerTool.call(input, ctx, allowEverything, parent))
  }

  forgetDesktopOwner(ownerOf(context))
  frontCalls = 0
  activateCalls = 0
  const noop = await runFocus({ action: 'focusApp', focusApp: { name: 'Browser' } })
  check('already-front focusApp (same identity, pid, windowId) skips activation and redundant frontmost checks while granting the destination', noop.outcome === 'succeeded' && noop.result === 'focusApp: Browser — Page' && activateCalls === 0 && frontCalls === 1 && appApproved(ownerOf(context), browser.identity), `activate=${activateCalls} front=${frontCalls} result=${noop.result}`)

  frontCalls = 0
  activateCalls = 0
  const noopCaptureStart = performance.now()
  const noopCap = await runFocus({ action: 'focusApp', focusApp: { name: 'Browser' }, capture: true })
  const noopCapMs = performance.now() - noopCaptureStart
  check('already-front focusApp with capture:true skips activation and default switch settle while returning screenshot and untrusted notice', noopCap.outcome === 'succeeded' && noopCap.imagePath !== undefined && noopCap.result.startsWith(WEB_CONTENT_NOTICE) && activateCalls === 0 && noopCapMs < 250, `activate=${activateCalls} ms=${noopCapMs.toFixed(1)} result=${noopCap.result.slice(0, 120)}`)

  frontCalls = 0
  activateCalls = 0
  foundApp = { ...browser, pid: 999 }
  const swappedPid = await runFocus({ action: 'focusApp', focusApp: { name: 'Browser' } })
  check('swapped pid takes the full activation path', swappedPid.outcome === 'succeeded' && activateCalls === 1, `activate=${activateCalls} ${swappedPid.result}`)

  frontCalls = 0
  activateCalls = 0
  frontApp = { ...browser, windowId: 'win-a' }
  foundApp = { ...browser, windowId: 'win-b' }
  const swappedWin = await runFocus({ action: 'focusApp', focusApp: { name: 'Browser' } })
  check('swapped windowId takes the full activation path', swappedWin.outcome === 'succeeded' && activateCalls === 1, `activate=${activateCalls} ${swappedWin.result}`)

  frontCalls = 0
  activateCalls = 0
  frontApp = { ...browser }
  foundApp = { ...editor }
  const realSwitch = await runFocus({ action: 'focusApp', focusApp: { name: 'Editor' } })
  check('switching to another app activates it', realSwitch.outcome === 'succeeded' && activateCalls === 1 && realSwitch.result === 'focusApp: Editor — Doc', `activate=${activateCalls} ${realSwitch.result}`)

  const cancelController = new AbortController()
  cancelController.abort()
  const cancelCtx = toolContext({ controller: cancelController })
  frontApp = { ...browser }
  foundApp = { ...browser }
  activateCalls = 0
  const cancelled = await runFocus({ action: 'focusApp', focusApp: { name: 'Browser' } }, cancelCtx)
  check('cancelled already-front focusApp still fails as interrupted', cancelled.outcome === 'failed' && cancelled.result.includes('interrupted by the operator') && activateCalls === 0, cancelled.result)

  const checkCtx = toolContext()
  frontApp = { ...browser }
  foundApp = { ...browser }
  await ComputerTool.checkPermissions({ action: 'focusApp', focusApp: { name: 'Browser' } }, checkCtx)
  foundApp = { ...editor }
  activateCalls = 0
  const driftedDest = await runFocus({ action: 'focusApp', focusApp: { name: 'Browser' } }, checkCtx)
  check('destination identity drift since checkPermissions still refuses', driftedDest.outcome === 'failed' && driftedDest.result.includes('destination application changed') && activateCalls === 0, driftedDest.result)
  forgetDesktopOwner(ownerOf(checkCtx))

  driver.frontmostApplication = origFront
  driver.findApplication = origFind
  driver.activateApplication = origActivate
}

const { nativePackDirFor, readNativeManifest } = await import('../../src/platform/native/pack.ts')
const packDir = nativePackDirFor(fileURLToPath(new URL('../..', import.meta.url)))
const manifest = readNativeManifest(packDir)
const desktopFile = manifest?.files.find(entry => entry.packs.includes('desktop'))
if (!manifest || !desktopFile) {
  console.log(`  [SKIP] the pack-load rows measure the real desktop pack and this host has none (${packDir}) — the hosted gate builds no desktop pack; the Mac pool and the release road read them`)
  finish('prove-computer-latency')
}
const loads: number[] = []
for (let n = 0; n < 5; n++) {
  const measured = spawnSync('node', ['-e', 'const t=performance.now();const a=require(process.argv[1]);a.desktop.packVersion();console.log(performance.now()-t)', join(packDir, desktopFile.file)], { encoding: 'utf8', env: process.env })
  const ms = Number(measured.stdout.trim())
  check(`native load/version sample ${n + 1} is measured without desktop input`, measured.status === 0 && Number.isFinite(ms) && ms < 5000, measured.stderr)
  loads.push(ms)
}
loads.sort((a, b) => a - b)
console.log(JSON.stringify({ fakeDriver: rows, nativePack: { sourceTreeDigest: manifest.sourceTreeDigest, loadAndVersionMedianMs: +loads[2]!.toFixed(2), minMs: +loads[0]!.toFixed(2), maxMs: +loads[4]!.toFixed(2) }, realDesktop: 'not run: no live desktop driving authorized' }, null, 2))
forgetDesktopOwner(ownerOf(context))
finish('prove-computer-latency')
