#!/usr/bin/env bun
import { spawn, spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, readdirSync, readFileSync, realpathSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { delimiter, join, resolve } from 'node:path'

const ROOT = resolve(import.meta.dir, '..', '..')
const MADE = mkdtempSync(join(tmpdir(), 'desktop-pack-'))
const SCRATCH = realpathSync(MADE)
process.env.MERCURY_CONFIG_DIR = join(SCRATCH, 'home')
process.env.MERCURY_CREDENTIAL_STORE = 'file'
process.env.MERCURY_DAEMON_DIR = join(SCRATCH, 'daemon')
process.env.NODE_ENV = 'test'
process.env.BROWSER = '/usr/bin/true'
const LIVE = (process.env.MERCURY_SUITE_DESKTOP_LIVE ?? '').trim()
for (const key of ['MERCURY_NATIVE_PACK_DIR', 'MERCURY_DESKTOP_DRIVER', 'MERCURY_COMPUTER_USE', 'MERCURY_HOME']) delete process.env[key]
;(globalThis as Record<string, unknown>).MACRO = { VERSION: '1.0.0' }
process.chdir(ROOT)
const { removeOrKeepScratch } = await import('../lib/nativePackFixture.ts')

let failures = 0
const check = (label: string, cond: boolean, detail = ''): void => {
  console.log(`  [${cond ? 'PASS' : 'FAIL'}] ${label}${!cond && detail ? ' — ' + detail.slice(0, 400) : ''}`)
  if (!cond) failures++
}
const BUILD_HINT = 'fix scripts/vendor/build-native.ts, or run bun run scripts/vendor/build-native.ts --pack desktop and read its output'
const PACK_HINT = 'fix src/platform/native/loader.ts or src/platform/native/pack.ts, or rebuild the pack with scripts/vendor/build-native.ts --pack desktop'
const SOURCE_HINT = 'fix the Rust sources under native/desktop/src (its export list is generated into src/platform/native/exports.ts)'
const DRIVER_HINT = 'fix src/integrations/desktop/nativeDriver.ts or the addon under native/desktop/src'
const HEALTH_HINT = 'fix describeDesktopDriver in src/integrations/desktop/nativeDriver.ts or the iface-computer-use row in src/platform/health/sections/interface.ts'
const warn = (line: string): void => console.log(`  [WARN] ${line}`)
const finish = (note: string): never => {
  removeOrKeepScratch(MADE)
  console.log(failures > 0 ? `\nprove-desktop-pack: RED (${failures})` : `\nprove-desktop-pack: green${note ? ` (${note})` : ''}`)
  process.exit(failures > 0 ? 1 : 0)
}

const pack = await import('../../src/platform/native/pack.js')
const nativeLoader = await import('../../src/platform/native/loader.js')
const { NATIVE_EXPORTS } = await import('../../src/platform/native/exports.js')
const native = await import('../../src/integrations/desktop/nativeDriver.js')
const driverContract = await import('../../src/integrations/desktop/driver.js')

const PLATFORM = pack.nativePlatform()
const PACK_DIR = pack.nativePackDirFor(ROOT, PLATFORM)
const NATIVE_DIR = join(ROOT, pack.NATIVE_WORKSPACE_PATH, 'desktop')
const BUN = process.execPath
const SESSION_KINDS = ['desktop', 'no-display', 'wayland', 'locked', 'service', 'unknown']
const GRANTS = ['granted', 'denied', 'not-required', 'unknown']

const cargo = spawnSync('cargo', ['--version'], { encoding: 'utf8', env: process.env })
const hasCargo = !cargo.error && cargo.status === 0
console.log(`cargo: ${hasCargo ? cargo.stdout.trim() : 'absent'} · platform ${PLATFORM} · live: ${LIVE || 'off'}`)

async function healthRow(): Promise<{ evidence: string; status: string; section: string } | null> {
  const report = await import('../../src/platform/health/healthReport.js')
  const cert = await report.runHealthReport({ depth: 'fast' })
  for (const section of cert.sections) {
    const row = section.checks.find(c => c.id === 'iface-computer-use')
    if (row) return { evidence: String(row.evidence), status: String(row.status), section: section.title }
  }
  return null
}

type Front = { name: string; identity: string; pid: number | null; title: string | null; bounds: { x: number; y: number; width: number; height: number } | null }
type OwnWindow = { skip: string | null; at: { x: number; y: number }; awayFrom: () => Promise<string | null>; close: () => void }
type ScratchFacts = { spawned: number | undefined; seen: Front | null; before: ReadonlySet<number> }
type ScratchDecision = { act: boolean; end: number[]; skip: string | null }
const OWN_MARK = 'acts-scratch'
const ours = (app: Front | null): boolean => app !== null && /notepad/i.test(app.identity) && (app.title ?? '').includes(OWN_MARK)
const said = (app: Front | null): string => (app === null ? 'unknown' : `${app.name}${app.title ? ` · ${app.title}` : ''}`)
function scratchDecision({ spawned, seen, before }: ScratchFacts): ScratchDecision {
  const startedHere = (pid: number | null | undefined): pid is number => typeof pid === 'number' && pid > 0 && !before.has(pid)
  const end = [...new Set([spawned, ...(ours(seen) ? [seen?.pid] : [])].filter(startedHere))]
  if (!ours(seen)) return { act: false, end, skip: `the scratch Notepad did not come to the front (front: ${said(seen)}) — the desktop belongs to the operator; the acts are skipped` }
  if (typeof seen?.pid === 'number' && before.has(seen.pid)) return { act: false, end: [], skip: `the scratch file opened in a Notepad already running before the proof (pid ${seen.pid}), as Windows 11 opens a file in a tab of an open Notepad — that Notepad is the operator's; the acts are skipped, nothing is ended, and its scratch tab stays open there` }
  return { act: true, end, skip: null }
}
function notepadsRunning(): Set<number> {
  const listed = spawnSync('tasklist', ['/FI', 'IMAGENAME eq notepad.exe', '/FO', 'CSV', '/NH'], { encoding: 'utf8', windowsHide: true })
  return new Set([...(listed.stdout ?? '').matchAll(/^"notepad\.exe","(\d+)"/gim)].map(m => Number(m[1])))
}
async function scratchNotepadInFront(front: () => Promise<Front | null>): Promise<OwnWindow> {
  const file = join(SCRATCH, `${OWN_MARK}.txt`)
  writeFileSync(file, '')
  const before = notepadsRunning()
  const notepad = spawn(join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'notepad.exe'), [file], { stdio: 'ignore' })
  let seen: Front | null = null
  for (let i = 0; i < 20 && !ours(seen); i++) {
    await new Promise(done => setTimeout(done, 250))
    seen = await front()
  }
  const decided = scratchDecision({ spawned: notepad.pid, seen, before })
  const close = (): void => {
    for (const pid of new Set(decided.end)) {
      try {
        process.kill(pid)
      } catch {
        void 0
      }
    }
  }
  const idle = { at: { x: 0, y: 0 }, awayFrom: async (): Promise<string | null> => null, close }
  if (!decided.act) return { ...idle, skip: decided.skip }
  const bounds = seen?.bounds ?? null
  if (bounds === null) return { ...idle, skip: 'the scratch Notepad is in front but its window bounds were not read — the acts are skipped' }
  return {
    skip: null,
    at: { x: Math.round(bounds.x + bounds.width / 2), y: Math.round(bounds.y + bounds.height / 2) },
    awayFrom: async () => {
      const now = await front()
      return ours(now) ? null : said(now)
    },
    close,
  }
}

console.log('\n[0] the scratch Notepad of the acts leg: which window the acts may use, and what the proof ends (planted values)')
{
  const notepadOf = (pid: number, title: string): Front => ({ name: 'Notepad', identity: 'notepad.exe', pid, title, bounds: { x: 100, y: 100, width: 800, height: 600 } })
  const before = new Set([1111])
  const tab = scratchDecision({ spawned: 4242, seen: notepadOf(1111, `${OWN_MARK}.txt - Notepad`), before })
  const own = scratchDecision({ spawned: 4242, seen: notepadOf(4242, `${OWN_MARK}.txt - Notepad`), before })
  const foreign = scratchDecision({ spawned: 4242, seen: notepadOf(1111, 'notes.txt - Notepad'), before })
  check(
    'the scratch file shown in a Notepad already running (as Windows 11 opens a file in a tab) skips the acts with a WARN that says so and ends nothing; its own new Notepad takes the acts and is ended; a foreign window in front skips them and only the spawned Notepad is ended',
    !tab.act && /already running/.test(tab.skip ?? '') && tab.end.length === 0 && own.act && JSON.stringify(own.end) === JSON.stringify([4242]) && !foreign.act && JSON.stringify(foreign.end) === JSON.stringify([4242]),
    `record the Notepad processes running before the spawn and pass them to scratchDecision in scripts/desktop/prove-desktop-pack.ts; ${JSON.stringify({ tab, own, foreign })}`,
  )
}

console.log('\n[1] the vendor build')
const setupChain = (JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')) as { scripts: Record<string, string> }).scripts.setup
check('the build is chained into `bun run setup`', setupChain.includes('bun run scripts/vendor/build-native.ts'), 'add bun run scripts/vendor/build-native.ts to the setup script in package.json')
const build = spawnSync(BUN, ['run', 'scripts/vendor/build-native.ts', '--pack', 'desktop'], { cwd: ROOT, encoding: 'utf8', env: process.env, timeout: 540_000, maxBuffer: 64 * 1024 * 1024 })
const buildOut = `${build.stdout ?? ''}\n${build.stderr ?? ''}`

if (!hasCargo) {
  const resolution = nativeLoader.resolveNativePack('desktop')
  if (resolution.state === 'ok') {
    warn(`the desktop file is present at ${resolution.dir} from an earlier build — the skip and absence legs do not apply`)
    check('no cargo and a desktop file built earlier ⇒ the build leaves it and exits 0', build.status === 0 && buildOut.includes('already valid') && !buildOut.includes('degraded: desktop-driver'), `${BUILD_HINT}; ${buildOut.slice(-250)}`)
  } else {
    check('no cargo ⇒ the build skips LOUDLY: exit 0 and the remedy named', build.status === 0 && /SKIPPED/.test(buildOut) && /rustup/.test(buildOut), `${BUILD_HINT} (without cargo it must exit 0, print SKIPPED and name rustup); ${buildOut.slice(-250)}`)
    check('no pack ⇒ the loader answers unavailable, naming the platform', resolution.note.includes(PLATFORM), `${PACK_HINT} (resolveNativePack); ${resolution.note}`)
    const row = await healthRow()
    check('…and the health row says the pack is absent', row !== null && row.evidence.startsWith('pack: absent') && row.status === 'info', `${HEALTH_HINT}; ${JSON.stringify(row)}`)
  }
  finish('no cargo — the loud skip')
}

if (build.status !== 0) {
  check('cargo builds the addon on this host', false, `${BUILD_HINT}; ${buildOut.slice(-800)}`)
  finish('')
}
check('the vendor build ends green (a valid pack is installed or already valid)', /DONE|already valid/.test(buildOut), `${BUILD_HINT}; ${buildOut.slice(-250)}`)

console.log('\n[2] the pack on disk')
const checkRun = spawnSync(BUN, ['run', 'scripts/vendor/build-native.ts', '--pack', 'desktop', '--check'], { cwd: ROOT, encoding: 'utf8', env: process.env, timeout: 120_000 })
check('--check certifies the pack without cargo (exit 0, OK)', checkRun.status === 0 && /--check: OK/.test(checkRun.stdout ?? ''), `${BUILD_HINT} (the --check mode); ${checkRun.status}: ${(checkRun.stdout ?? '') + (checkRun.stderr ?? '')}`.slice(0, 380))
const manifest = pack.readNativeManifest(PACK_DIR)
const desktopFile = manifest?.files.find(file => file.packs.includes('desktop'))
check('the manifest is whole: name · platform · the desktop file · the desktop version · crates', manifest !== null && manifest.name === pack.NATIVE_PACK_NAME && manifest.platform === PLATFORM && desktopFile !== undefined && desktopFile.packs.join() === 'desktop' && typeof manifest.packs.desktop?.version === 'string' && manifest.crates.length > 0, `${PACK_HINT} (readNativeManifest); ${JSON.stringify(manifest).slice(0, 300)}`)
const onDisk = pack.checkNativePackDir(PACK_DIR, { digest: true })
check('every file\'s bytes match the manifest digest', onDisk.state === 'ok', onDisk.state === 'ok' ? '' : `${PACK_HINT} (checkNativePackDir); ${onDisk.note}`)
check('the manifest records the Rust sources the addon was built from', manifest !== null && manifest.sourceTreeDigest === pack.nativeSourceTreeDigest(join(ROOT, pack.NATIVE_WORKSPACE_PATH)), `the Rust sources changed since the pack was built: rebuild with ${BUILD_HINT}`)
const licenses = existsSync(join(PACK_DIR, 'licenses')) ? readdirSync(join(PACK_DIR, 'licenses')) : []
const platformCrate = process.platform === 'linux' ? 'x11rb-' : process.platform === 'win32' ? 'windows-' : 'objc2-'
check(`the licence records ride beside the addon: png, napi and ${platformCrate} among them`, licenses.some(l => l.startsWith('png-')) && licenses.some(l => l.startsWith('napi-')) && licenses.some(l => l.startsWith(platformCrate)), `${BUILD_HINT} (licence records copied into the pack); found ${licenses.join(',')}`)
const notices = existsSync(join(PACK_DIR, 'NOTICES.json')) ? (JSON.parse(readFileSync(join(PACK_DIR, 'NOTICES.json'), 'utf8')) as { crates?: Array<{ name: string; license: string }> }) : null
check('NOTICES.json inventories every crate with its licence', notices !== null && (notices.crates ?? []).length === (manifest?.crates.length ?? -1) && (notices.crates ?? []).some(c => c.name === 'png' && /MIT|Apache/.test(c.license)), `${BUILD_HINT} (NOTICES.json written into the pack); ${JSON.stringify(notices?.crates?.slice(0, 3))}`)
check('a pack of another platform reads as a mismatch, never ok', pack.checkNativePackDir(PACK_DIR, { platform: 'fixture-os-fixture-arch' }).state === 'mismatch', 'fix checkNativePackDir in src/platform/native/pack.ts to return mismatch when the manifest platform differs')

console.log('\n[2b] the source pins')
const sourceFiles = readdirSync(join(NATIVE_DIR, 'src')).filter(f => f.endsWith('.rs'))
const sources = new Map(sourceFiles.map(f => [f, readFileSync(join(NATIVE_DIR, 'src', f), 'utf8')]))
const allSource = [...sources.values()].join('\n')
check('the addon never writes to the terminal (no println!, eprintln! or dbg!)', !/\b(println|eprintln|dbg)!/.test(allSource), 'remove println!, eprintln! and dbg! from the Rust sources under native/desktop/src')
const lib = sources.get('lib.rs') ?? ''
check('the held-input state and its release exist', /static HELD/.test(lib) && /pub fn release_all\(/.test(lib), `${SOURCE_HINT}: lib.rs needs static HELD and pub fn release_all`)
check('capture is an AsyncTask export; the frontmost read is not', /pub fn capture\([^)]*\)\s*->\s*Result<AsyncTask</.test(lib) && /pub fn frontmost_application\(\)\s*->\s*ApplicationAnswer/.test(lib), `${SOURCE_HINT}: lib.rs capture must return Result<AsyncTask<..>> and frontmost_application must return ApplicationAnswer`)

console.log('\n[3] the addon loads and answers')
const load = nativeLoader.loadNativePack('desktop')
check('the loader resolves the checkout pack and loads the addon', load.state === 'ok' && load.source === 'workspace', load.state === 'ok' ? load.dir : `${PACK_HINT} (loadNativePack); ${load.note}`)
let liveReason = LIVE === '' ? 'MERCURY_SUITE_DESKTOP_LIVE is unset' : LIVE !== '1' && LIVE !== 'acts' ? `MERCURY_SUITE_DESKTOP_LIVE is ${LIVE}, not 1 or acts` : ''
if (load.state === 'ok') {
  check('packVersion() is the manifest version', load.addon.packVersion() === load.record.version, `${PACK_HINT} (the addon packVersion and the manifest version must agree); ${load.addon.packVersion()} vs ${load.record.version}`)
  const permissions = load.addon.permissions()
  check('permissions() answers a session in the closed set and two grants in theirs', SESSION_KINDS.includes(permissions.session) && GRANTS.includes(permissions.screenCapture) && GRANTS.includes(permissions.input), `${SOURCE_HINT} (permissions export); ${JSON.stringify(permissions)}`)
  console.log(`  · permissions: ${JSON.stringify(permissions)}`)
  const displays = load.addon.displays()
  check('displays() answers a list (empty with a reason on a headless host)', Array.isArray(displays.displays) && (displays.displays.length > 0 || typeof displays.reason === 'string'), `${SOURCE_HINT} (displays export); ${JSON.stringify(displays)}`)
  console.log(`  · displays: ${displays.displays.length}${displays.reason ? ` (${displays.reason})` : ''}`)
  const held = load.addon.held()
  check('held() answers two empty arrays', Array.isArray(held.buttons) && held.buttons.length === 0 && Array.isArray(held.keys) && held.keys.length === 0, `${SOURCE_HINT} (held export); ${JSON.stringify(held)}`)
  const resolved = native.resolveNativeDesktopDriver()
  check('the native driver resolves over the addon and describes itself as native', resolved.state === 'ok' && resolved.driver.describe().kind === 'native' && resolved.driver.describe().source === 'workspace', resolved.state === 'ok' ? `${DRIVER_HINT} (resolveNativeDesktopDriver describe)` : `${DRIVER_HINT} (resolveNativeDesktopDriver); ${resolved.note}`)
  const facts = await native.describeDesktopDriver()
  check('/health facts begin with the pack version and platform', facts.line.startsWith(`pack: ${load.record.version} ${PLATFORM}`), `${HEALTH_HINT}; ${facts.line}`)
  console.log(`  · health: ${facts.line}`)
  const row = await healthRow()
  check('the health row sits in the INTERFACE section with the same line', row !== null && row.section === 'INTERFACE' && row.evidence === facts.line, `${HEALTH_HINT}; ${JSON.stringify(row)}`)
  if (liveReason === '' && (permissions.session !== 'desktop' || !['granted', 'not-required'].includes(permissions.screenCapture) || !['granted', 'not-required'].includes(permissions.input))) {
    liveReason = `session ${permissions.session}, screen ${permissions.screenCapture}, input ${permissions.input}${permissions.reason ? ` — ${permissions.reason}` : ''}`
  }

  console.log('\n[4] live')
  if (liveReason !== '' || resolved.state !== 'ok') {
    warn(`live legs skipped: ${liveReason || 'the driver did not resolve'}`)
  } else {
    const driver = resolved.driver
    const signal = new AbortController().signal
    const list = await driver.displays()
    check('displays() answers through the driver with a fingerprint', list.ok && list.value.displays.length > 0 && /^[0-9a-f]{16}$/.test(list.value.fingerprint), list.ok ? '' : list.error.note)
    const first = list.ok ? list.value.displays[0]! : null
    check('the primary display sits first at the origin', first !== null && first.primary && first.originX === 0 && first.originY === 0, JSON.stringify(first))
    const before = Date.now()
    const shot = await driver.capture(0, signal)
    check('capture(0) answers a PNG', shot.ok && shot.value.png.length > 8 && shot.value.png[0] === 0x89 && shot.value.png.toString('latin1', 1, 4) === 'PNG', shot.ok ? '' : shot.error.note)
    if (shot.ok && first !== null) {
      check('the capture width is the display width in points times the scale', shot.value.width === Math.round(first.width * shot.value.scale) && shot.value.height === Math.round(first.height * shot.value.scale), `${shot.value.width}×${shot.value.height} @ ${shot.value.scale} of ${first.width}×${first.height}`)
      check('the scale is at least one', shot.value.scale >= 1)
      check('the display record declares the scale the capture answers', first.scale === shot.value.scale && shot.value.width === Math.round(first.width * first.scale), `display ${first.width}×${first.height}@${first.scale} · capture ${shot.value.width}×${shot.value.height}@${shot.value.scale}`)
      check('/health names the display with that scale', facts.detail.includes(`${first.width}×${first.height}@${shot.value.scale}`), facts.detail.split('\n')[1] ?? '')
      check('capturedAt is the driver\'s stamp at the answer', shot.value.capturedAt >= before && shot.value.capturedAt <= Date.now() + 1)
      console.log(`  · capture: ${shot.value.width}×${shot.value.height} px, ${shot.value.png.length} bytes, scale ${shot.value.scale}`)
    }
    const cursor = await driver.cursor()
    const inside = cursor.ok && list.ok && list.value.displays.some(d => cursor.value.x >= d.originX && cursor.value.x <= d.originX + d.width && cursor.value.y >= d.originY && cursor.value.y <= d.originY + d.height)
    check('cursor() answers a point inside some display', inside, cursor.ok ? JSON.stringify(cursor.value) : cursor.error.note)
    if (cursor.ok) {
      const moved = await driver.mouseMove({ x: cursor.value.x + 1, y: cursor.value.y }, signal)
      const after = await driver.cursor()
      check('a one-point move reads back within one point', moved.ok && after.ok && Math.abs(after.value.x - (cursor.value.x + 1)) <= 1 && Math.abs(after.value.y - cursor.value.y) <= 1, moved.ok ? (after.ok ? JSON.stringify(after.value) : after.error.note) : moved.error.note)
      await driver.mouseMove({ x: cursor.value.x, y: cursor.value.y }, signal)
    }
    if (LIVE === 'acts') {
      const own = process.platform === 'win32'
        ? await scratchNotepadInFront(async () => {
            const f = await driver.frontmostApplication()
            return f.ok ? f.value : null
          })
        : null
      const at = own?.at ?? { x: 10, y: 10 }
      const stillOurs = async (act: string): Promise<boolean> => {
        const away = own === null ? null : await own.awayFrom()
        if (away !== null) warn(`the scratch Notepad left the front before ${act} (front: ${away}) — the remaining acts are skipped`)
        return away === null
      }
      const acts = async (): Promise<void> => {
        if (own !== null) {
          console.log(`  · the acts land inside the scratch Notepad, at ${at.x},${at.y}`)
          await driver.mouseMove(at, signal)
        }
        if (!(await stillOurs('mouseDown'))) return
        const down = await driver.mouseDown('left', signal)
        const heldAfterDown = await driver.held()
        check('mouseDown records the held button', down.ok && heldAfterDown.ok && JSON.stringify(heldAfterDown.value.buttons) === JSON.stringify(['left']), JSON.stringify(heldAfterDown))
        const released = await driver.releaseAll()
        const heldAfterRelease = await driver.held()
        check('releaseAll answers what it released and empties the set', released.ok && JSON.stringify(released.value) === JSON.stringify({ buttons: ['left'], keys: [] }) && heldAfterRelease.ok && heldAfterRelease.value.buttons.length === 0 && heldAfterRelease.value.keys.length === 0, JSON.stringify(released))
        if (!(await stillOurs('click'))) return
        const clicked = await driver.click(at, 'left', 1, signal)
        check('click answers a receipt at the point', clicked.ok && clicked.value.act === 'click' && clicked.value.at?.x === at.x, clicked.ok ? '' : clicked.error.note)
        if (!(await stillOurs('keyTap'))) return
        const tapped = await driver.keyTap('a', [], signal)
        check('keyTap answers a receipt', tapped.ok && tapped.value.act === 'keyTap', tapped.ok ? '' : tapped.error.note)
        if (!(await stillOurs('typeText'))) return
        const typed = await driver.typeText('twenty characters..', {}, signal)
        check('typeText answers a receipt', typed.ok && typed.value.act === 'type', typed.ok ? '' : typed.error.note)
        if (!(await stillOurs('scroll'))) return
        const scrolled = await driver.scroll(at, 0, 3, signal)
        check('scroll answers a receipt', scrolled.ok && scrolled.value.act === 'scroll', scrolled.ok ? '' : scrolled.error.note)
        const front = await driver.frontmostApplication()
        check('frontmostApplication answers an application, or the display refusal where no window manager runs', front.ok ? front.value.identity.length > 0 : front.error.kind === 'display', front.ok ? JSON.stringify(front.value) : JSON.stringify(front.error))
        console.log(`  · frontmost: ${front.ok ? `${front.value.name} (${front.value.identity})` : front.error.note}`)
      }
      try {
        if (own?.skip) warn(own.skip)
        else await acts()
      } finally {
        own?.close()
      }
    }
  }

  console.log('\n[5] the addon loads on the vendored Node and a PATH Node alike (Node-API is ABI-stable)')
  const loader = [
    `const a = ${nativeLoader.nativeChildOpen('desktop')}`,
    `const fns = ${JSON.stringify(NATIVE_EXPORTS[process.platform === 'win32' ? 'win32' : process.platform === 'darwin' ? 'darwin' : 'linux'].desktop)}`,
    "const missing = fns.filter(f => typeof a[f] !== 'function')",
    "if (missing.length > 0) { console.log('MISSING ' + missing.join(',')); process.exit(3) }",
    "console.log('LOADED ' + process.version + ' pack ' + a.packVersion() + ' displays=' + a.displays().displays.length)",
  ].join('; ')
  const addonPath = load.file
  const onPath = (name: string): string | null => {
    const suffixes = process.platform === 'win32' ? ['.exe', '.cmd', ''] : ['']
    for (const dir of (process.env.PATH ?? '').split(delimiter).filter(d => d !== '')) {
      for (const suffix of suffixes) {
        const candidate = join(dir, name + suffix)
        try {
          if (statSync(candidate).isFile()) return candidate
        } catch {
          continue
        }
      }
    }
    return null
  }
  const vendoredNode = (): string | null => {
    const key = `${process.platform}-${process.arch}`
    for (const rel of [join('bin', 'node'), 'node.exe', 'node']) {
      const candidate = join(ROOT, 'vendor', 'node', 'extracted', key, rel)
      if (existsSync(candidate)) return candidate
    }
    return null
  }
  const hosts: Array<[string, string | null]> = [
    ['a PATH node', onPath('node')],
    ['the vendored node', vendoredNode()],
  ]
  for (const [label, exe] of hosts) {
    if (exe === null) {
      warn(`${label} is absent on this host — that load leg is skipped`)
      continue
    }
    const res = spawnSync(exe, ['-e', loader, addonPath], { encoding: 'utf8', env: process.env, timeout: 30_000 })
    const line = `${res.stdout ?? ''}${res.stderr ?? ''}`.trim().split('\n').slice(-1)[0] ?? ''
    check(`${label} loads the addon and answers its whole surface`, res.status === 0 && /^LOADED v\d+/.test(line), `${SOURCE_HINT}; ${exe}: ${String(res.status)} ${line}`)
    console.log(`  · ${label}: ${line}`)
  }
  check('the isDesktopKey table and the addon agree on a named key and refuse a nonsense one', driverContract.isDesktopKey('enter') && !driverContract.isDesktopKey('hyperspace'), 'fix isDesktopKey in src/integrations/desktop/driver.ts so it accepts enter and refuses hyperspace')
}

finish(liveReason === '' ? 'live' : `live legs skipped: ${liveReason}`)
