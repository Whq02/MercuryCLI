import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { spawnSync } from 'node:child_process'
import { check, finish, scratchDir, section, sourceText } from './computerProofKit.ts'

const { DESKTOP_ADDON_EXPORTS } = await import('../../src/integrations/desktop/pack.ts')
const { resolveNativeDesktopDriver, resetNativeDesktopDriverForTest } = await import('../../src/integrations/desktop/nativeDriver.ts')
const scratch = scratchDir('browser-tree')
const trace = join(scratch, 'trace.jsonl')
const addon = join(scratch, 'fixture.cjs')
const app = { identity: 'com.google.Chrome', name: 'Chrome', pid: 2468, title: 'Page', windowId: 'front', bounds: { x: 0, y: 0, width: 800, height: 600 }, webEngine: true }
writeFileSync(addon, `const fs=require('node:fs'); const trace=${JSON.stringify(trace)}; const staged=${JSON.stringify(scratch)}; const out={}; for(const key of ${JSON.stringify(DESKTOP_ADDON_EXPORTS)}) out[key]=()=>{throw new Error('unexpected live-shaped call '+key)}; out.packVersion=()=>'fixture'; out.permissions=()=>({session:'desktop',screenCapture:'granted',input:'granted'}); out.frontmostApplication=()=>JSON.parse(fs.readFileSync(staged+'/front.json','utf8')); out.accessibilityTree=(pid,depth,count,scope,request)=>{ const page=staged+'/page-'+pid; if(fs.existsSync(page)){ fs.appendFileSync(page.replace('/page-','/asks-'),request===true?'ASK\\n':'read\\n'); const staged=JSON.parse(fs.readFileSync(page,'utf8')); return {elements:staged.elements||[{depth:0,role:'AXWindow',title:'Draft'}],truncated:false,scope:scope||null,webContent:staged.webContent,webSurface:staged.webSurface===true,webAccessibility:staged.accepts===true&&request===true,windowId:staged.windowId||null}; } fs.appendFileSync(trace,JSON.stringify({pid,depth,count,scope,request})+'\\n'); return {elements:[{depth:0,role:'AXTextField',title:'Search',value:'ready',frame:{x:1,y:2,width:80,height:20},focused:true}],truncated:false,scope:scope||null,webContent:request?'pending':'available',webAccessibility:request===true}; }; module.exports=out;`)
writeFileSync(join(scratch, '.vendor-manifest.json'), JSON.stringify({ name: 'mercury-desktop', version: 'fixture', platform: `${process.platform}-${process.arch}`, addon: 'fixture.cjs', addonSha256: '0'.repeat(64), sourceTreeDigest: '0'.repeat(64), treeDigest: '0'.repeat(64), fileCount: 1, cargo: '', crates: [] }))
process.env.MERCURY_DESKTOP_PACK_DIR = scratch
resetNativeDesktopDriverForTest()
const resolution = resolveNativeDesktopDriver()
if (resolution.state !== 'ok') throw new Error(resolution.note)
const driver = resolution.driver
section('native adapter transports scope, focus and web activation asked once of a browser without real desktop calls')
const first = await driver.accessibilityTree(app, { depth: 32, count: 2000, scope: 'window' } as never, new AbortController().signal)
const second = await driver.accessibilityTree(app, { depth: 32, count: 2000, scope: 'window' } as never, new AbortController().signal)
const third = await driver.accessibilityTree({ ...app, pid: 2469 }, { depth: 8, count: 200, scope: 'app' } as never, new AbortController().signal)
const rows = readFileSync(trace, 'utf8').trim().split('\n').map(row => JSON.parse(row))
check('window and app scopes cross the addon boundary unchanged', rows[0]?.scope === 'window' && rows[2]?.scope === 'app', JSON.stringify(rows))
check('activation is requested once per process, not on every poll', rows[0]?.request === true && rows[1]?.request === false && rows[2]?.request === true, JSON.stringify(rows))
check('focus survives the adapter', first.ok && (first.value.elements[0] as { focused?: boolean })?.focused === true, JSON.stringify(first))
check('pending and available page content survive the adapter', first.ok && (first.value as { webContent?: string }).webContent === 'pending' && second.ok && (second.value as { webContent?: string }).webContent === 'available' && third.ok, JSON.stringify([first, second]))
const controller = new AbortController()
controller.abort()
const count = rows.length
await driver.accessibilityTree(app, { depth: 8, count: 200 }, controller.signal)
check('aborted reads never request web activation', readFileSync(trace, 'utf8').trim().split('\n').length === count)

section('native implementation names real AX requests and focuses before traversing')
const native = sourceText('native/desktop/src/mac.rs')
check('both supported web accessibility requests use the app element', native.includes('AXEnhancedUserInterface') && native.includes('AXManualAccessibility') && native.includes('AXUIElementSetAttributeValue(app,'))
check('focus uses the accessibility API, not guessed coordinates', native.includes('ax_attribute(app, "AXFocusedUIElement")') && native.includes('CFEqual(element, focused)'))
check('window scope chooses AXFocusedWindow before walking children', native.includes('ax_attribute(app, "AXFocusedWindow")') && native.includes('tree_child_order('))
check("the Windows driver states the request on every full read, where the read itself is the demand, so the adapter's starting window opens there too", sourceText('native/desktop/src/win.rs').includes('web_accessibility: if observation { None } else { Some(true) }'))
const lib = sourceText('native/desktop/src/lib.rs')
check('native tree order has no-input regression tests', lib.includes('focused_window_precedes_other_windows_and_menus'))
const begin = lib.indexOf('pub fn tree_child_order(')
const end = lib.indexOf('#[napi(object)]\npub struct CursorAnswer', begin)
check('the native ordering source boundaries are present', begin >= 0 && end > begin)
const compiler = Bun.which('rustc')
if (compiler === null) {
  console.log('  [SKIP] native ordering compile and Rust tests need rustc on PATH; install the Rust toolchain to run this leg. Adapter and source checks still ran.')
} else if (begin >= 0 && end > begin) {
  const source = join(scratch, 'tree-order.rs')
  const binary = join(scratch, process.platform === 'win32' ? 'tree-order.exe' : 'tree-order')
  writeFileSync(source, lib.slice(begin, end))
  const built = spawnSync(compiler, ['--edition=2024', '--test', source, '-o', binary], { encoding: 'utf8', env: process.env })
  check('the real native ordering code compiles without desktop APIs', built.status === 0, `${built.error?.message ?? ''} ${built.stderr ?? ''} status=${built.status} signal=${built.signal}`)
  if (built.status === 0) {
    const tested = spawnSync(binary, ['--test-threads=1'], { encoding: 'utf8', env: process.env })
    check('the compiled test binary starts', tested.error === undefined, tested.error?.message ?? '')
    check('focused-window ordering, and which answers leave a child list unread, pass in Rust', tested.status === 0 && tested.stdout.includes('2 passed'), tested.stdout + tested.stderr)
  }
}

section("the adapter states what the application's bundle carries and what the window's tree has shown")
{
  const bundle = (name: string, files: string[]): string => {
    for (const file of files) {
      mkdirSync(dirname(join(scratch, name, file)), { recursive: true })
      writeFileSync(join(scratch, name, file), '')
    }
    return join(scratch, name)
  }
  const carrying = bundle('Shell.app', ['Contents/MacOS/Shell', 'Contents/Frameworks/Shell Framework.framework/Resources/icudtl.dat', 'Contents/Frameworks/Shell Framework.framework/Resources/resources.pak'])
  const plain = bundle('Notes.app', ['Contents/MacOS/Notes'])
  const frontOf = async (record: Record<string, unknown>) => {
    writeFileSync(join(scratch, 'front.json'), JSON.stringify({ ...app, ...record }))
    return driver.frontmostApplication()
  }
  const shell = await frontOf({ identity: 'com.example.shell', name: 'Shell', bundlePath: carrying })
  const notes = await frontOf({ identity: 'com.example.notes', name: 'Notes', bundlePath: plain })
  const bare = await frontOf({ identity: 'com.example.bare', name: 'Bare' })
  const lost = await frontOf({ identity: 'com.example.lost', name: 'Lost', bundlePath: join(scratch, 'Lost.app') })
  check('an engine in the bundle, none in it, no bundle stated and a bundle that cannot be read reach the tool as true, false and unstated', shell.ok && shell.value.webEngine === true && notes.ok && notes.value.webEngine === false && bare.ok && !('webEngine' in bare.value) && lost.ok && !('webEngine' in lost.value), JSON.stringify([shell, notes, bare, lost]))
  const page = (pid: number, state: Record<string, unknown>): void => writeFileSync(join(scratch, `page-${pid}`), JSON.stringify(state))
  const read = async (pid: number, scope: 'window' | 'app' = 'window', webEngine: boolean | undefined = false) => {
    const tree = await driver.accessibilityTree({ ...app, identity: 'com.example.reader', pid, webEngine }, { depth: 32, count: 2000, scope } as never, new AbortController().signal)
    return tree.ok ? tree.value : null
  }
  page(3001, { webContent: 'absent', windowId: 'w1' })
  const before = await read(3001)
  page(3001, { webContent: 'available', windowId: 'w1' })
  const carried = await read(3001)
  page(3001, { webContent: 'absent', windowId: 'w1' })
  const dropped = await read(3001)
  page(3001, { webContent: 'absent', windowId: 'w2' })
  const other = await read(3001)
  check('a window whose tree has carried a web area is stated as one that has shown a page surface from then on, and only that window: the tree read names the window it walked', before?.webContent === 'absent' && before.webSurface === undefined && carried?.webContent === 'available' && carried.webSurface === true && dropped?.webContent === 'absent' && dropped.webSurface === true && other?.webContent === 'absent' && other.webSurface === undefined, JSON.stringify([before, carried, dropped, other]))
  page(3005, { webContent: 'available' })
  const wholeApplication = await read(3005, 'app')
  page(3005, { webContent: 'absent', windowId: 'w1' })
  const nativeWindow = await read(3005)
  page(3005, { webContent: 'absent' })
  const applicationAgain = await read(3005, 'app')
  check("a web area that an application-scope read found in another window marks the application's later application-scope reads, never the focused window's own", wholeApplication?.webContent === 'available' && nativeWindow?.webContent === 'absent' && nativeWindow.webSurface === undefined && applicationAgain?.webContent === 'absent' && applicationAgain.webSurface === true, JSON.stringify([wholeApplication, nativeWindow, applicationAgain]))
  page(3006, { webContent: 'available' })
  const unnamed = await read(3006)
  page(3006, { webContent: 'absent' })
  const unnamedLater = await read(3006)
  check('a window read that names no window keeps no history: a second window cannot inherit the first one\'s page', unnamed?.webContent === 'available' && unnamedLater?.webContent === 'absent' && unnamedLater.webSurface === undefined, JSON.stringify([unnamed, unnamedLater]))
  page(3002, { webContent: 'absent', webSurface: true, windowId: 'w1' })
  const surfaced = await read(3002)
  check("an engine's element the native walk reports reaches the tool on a tree that carries no page", surfaced?.webContent === 'absent' && surfaced.webSurface === true, JSON.stringify(surfaced))
  const emptyPage = [{ depth: 0, role: 'AXApplication', title: 'Reader' }, { depth: 1, role: 'AXWindow', title: 'Draft' }, { depth: 2, role: 'AXWebArea', title: 'Draft' }]
  page(3007, { webContent: 'available', windowId: 'w1', elements: emptyPage })
  const emptyArea = await read(3007)
  page(3007, { webContent: 'absent', windowId: 'w1' })
  const afterEmpty = await read(3007)
  page(3007, { webContent: 'available', windowId: 'w1', elements: [...emptyPage, { depth: 3, role: 'AXStaticText', title: null, value: 'Saving…' }] })
  const filled = await read(3007)
  check('a web area that arrived with no row under it is a page still starting, never a whole page, and marks no history; with a row under it the page is there', emptyArea?.webContent === 'pending' && afterEmpty?.webSurface === undefined && filled?.webContent === 'available' && filled.webSurface === true, JSON.stringify([emptyArea?.webContent, afterEmpty?.webSurface, filled?.webContent, filled?.webSurface]))
  page(3008, { webContent: 'available', windowId: 'w1', elements: emptyPage })
  const cutAtArea = await driver.accessibilityTree({ ...app, identity: 'com.example.reader', pid: 3008 }, { depth: 2, count: 2000, scope: 'window' } as never, new AbortController().signal)
  check('a web area that stands at the depth the read stopped at was not asked for its rows, so the read keeps what the driver said', cutAtArea.ok && cutAtArea.value.webContent === 'available', JSON.stringify(cutAtArea))
  const asks = (pid: number): string => readFileSync(join(scratch, `asks-${pid}`), 'utf8').trim().split('\n').join(' ')
  const clock = Date.now
  const zero = clock()
  const at = (ms: number): void => {
    Date.now = () => zero + ms
  }
  const browser = (pid: number) => read(pid, 'window', true)
  page(3004, { webContent: 'absent', windowId: 'w1' })
  const native = [await read(3004), await read(3004, 'window', undefined)]
  check('an application whose bundle holds no web engine, or states none, is never asked for web accessibility and reads as absent at once', asks(3004) === 'read read' && native.every(tree => tree?.webContent === 'absent'), `${asks(3004)} · ${JSON.stringify(native.map(tree => tree?.webContent))} — only an application with a web engine is asked: nativeAccessibilityTree in src/integrations/desktop/nativeDriver.ts`)
  page(3003, { webContent: 'absent', windowId: 'w1' })
  at(0)
  const first = await browser(3003)
  check('a browser with no page is asked on its first read, and that read says the page is still starting though the pack reports the ask as not made (Chrome answers the write with an error and acts on it)', asks(3003) === 'ASK' && first?.webContent === 'pending', `${asks(3003)} · ${first?.webContent} — the driver records its own ask whatever the pack answered: nativeAccessibilityTree in src/integrations/desktop/nativeDriver.ts`)
  const polled: (string | undefined)[] = []
  for (let ms = 100; ms <= 3000; ms += 100) {
    at(ms)
    polled.push((await browser(3003))?.webContent)
  }
  check('thirty more reads, one every 100 ms for three seconds (a wait with until): no second ask, so the browser\'s two seconds are never started again, and each read says still starting', asks(3003) === ['ASK', ...polled.map(() => 'read')].join(' ') && polled.every(state => state === 'pending'), `${asks(3003).split(' ').filter(word => word === 'ASK').length} asks in ${polled.length + 1} reads · ${[...new Set(polled)].join(' ')}`)
  at(5900)
  const late = await browser(3003)
  check('5.9 s after the ask and still no page: still starting, not asked again (the released driver said absent from 2 s on, where a Windows page comes at 3 to 5 s)', late?.webContent === 'pending' && asks(3003).split(' ').filter(word => word === 'ASK').length === 1, `${late?.webContent} · ${asks(3003).split(' ').filter(word => word === 'ASK').length} asks`)
  at(6100)
  const again = await browser(3003)
  at(9000)
  const between = await browser(3003)
  check('past the six seconds and still no page: asked once more on that read, which says still starting; no further ask inside the second window', again?.webContent === 'pending' && between?.webContent === 'pending' && asks(3003).split(' ').filter(word => word === 'ASK').length === 2 && asks(3003).endsWith('ASK read'), `${again?.webContent} ${between?.webContent} · ${asks(3003).split(' ').slice(-3).join(' ')}`)
  at(12200)
  const given = await browser(3003)
  at(20000)
  const still = await browser(3003)
  check('past the second window with no page: absent, and never asked a third time', given?.webContent === 'absent' && still?.webContent === 'absent' && asks(3003).split(' ').filter(word => word === 'ASK').length === 2, `${given?.webContent} ${still?.webContent} · ${asks(3003).split(' ').filter(word => word === 'ASK').length} asks`)
  page(3009, { webContent: 'absent', windowId: 'w1' })
  at(0)
  await browser(3009)
  page(3009, { webContent: 'available', windowId: 'w1' })
  at(2100)
  const arrived = await browser(3009)
  at(30000)
  const kept = await browser(3009)
  check('the page arrives two seconds after the ask: available, and no read asks again while it stays', arrived?.webContent === 'available' && kept?.webContent === 'available' && asks(3009) === 'ASK read read', `${arrived?.webContent} ${kept?.webContent} · ${asks(3009)}`)
  page(3009, { webContent: 'absent', windowId: 'w1' })
  at(40000)
  const turnedOff = await browser(3009)
  at(40500)
  const askedAgain = await browser(3009)
  check('a page that was there and is gone (something turned the browser\'s accessibility off): the read that finds it gone says absent, the next read asks again and says still starting', turnedOff?.webContent === 'absent' && askedAgain?.webContent === 'pending' && asks(3009) === 'ASK read read read ASK', `${turnedOff?.webContent} ${askedAgain?.webContent} · ${asks(3009)}`)
  page(3010, { webContent: 'absent', accepts: true, windowId: 'w1' })
  at(0)
  const accepted = await browser(3010)
  at(5000)
  const fiveOn = await browser(3010)
  check('a pack that reports the ask as made (Windows, where the read is the ask) gets the same window: still starting five seconds on, one ask', accepted?.webContent === 'pending' && fiveOn?.webContent === 'pending' && asks(3010) === 'ASK read', `${accepted?.webContent} ${fiveOn?.webContent} · ${asks(3010)} — the window is six seconds whatever the pack answered: nativeAccessibilityTree in src/integrations/desktop/nativeDriver.ts`)
  Date.now = clock
}
delete process.env.MERCURY_DESKTOP_PACK_DIR
resetNativeDesktopDriverForTest()
finish('prove-computer-browser-tree')
