#!/usr/bin/env bun
import { execFileSync, spawn, spawnSync } from 'node:child_process'
import { createHash, randomBytes } from 'node:crypto'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, isAbsolute, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { LayoutRoots } from '../../src/platform/update-channel/installLayout.js'
import { removeScratch } from '../lib/removeScratch.ts'

if (!process.env.MERCURY_PROOF_LAYOUT_SCRATCH) {
  const scratch = realpathSync(mkdtempSync(join(tmpdir(), 'updater-layout-')))
  const userHome = join(scratch, 'home')
  const configDir = join(userHome, '.mercury')
  const localAppData = join(userHome, 'AppData', 'Local')
  const appData = join(userHome, 'AppData', 'Roaming')
  for (const d of [userHome, configDir, localAppData, appData]) mkdirSync(d, { recursive: true })
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    MERCURY_PROOF_LAYOUT_SCRATCH: scratch,
    HOME: userHome,
    USERPROFILE: userHome,
    LOCALAPPDATA: localAppData,
    APPDATA: appData,
    XDG_CONFIG_HOME: join(userHome, '.config'),
    MERCURY_CONFIG_DIR: configDir,
    MERCURY_VERSIONS_DIR: join(configDir, 'versions'),
  }
  delete env.MERCURY_HOME
  delete env.HOMEDRIVE
  delete env.HOMEPATH
  delete env.MERCURY_UPDATE_FAULT
  try {
    const child = spawnSync(process.execPath, [fileURLToPath(import.meta.url), ...process.argv.slice(2)], { stdio: 'inherit', env })
    process.exit(child.status ?? 1)
  } finally {
    removeScratch(scratch)
  }
}

const scratch = process.env.MERCURY_PROOF_LAYOUT_SCRATCH!
delete process.env.MERCURY_UPDATE_FAULT

const {
  acquireUpdateLock,
  formatUninstallReport,
  installPayload,
  listInstalledVersions,
  pathEntryEquals,
  payloadDigestOf,
  POINTER_HELD_REMEDY,
  PointerHeldError,
  pointerValueOf,
  powershellEntryContent,
  pruneSupersededVersions,
  readCurrentVersion,
  readCurrentVersionState,
  readPreviousVersion,
  reconcileManagedShims,
  releaseUpdateLock,
  resolveLayoutRoots,
  restoreCurrent,
  shimContent,
  shimStatus,
  SHIM_MARKER,
  SHIM_MARKER_FAMILY,
  smokeVersion,
  sweepUpdaterResidue,
  switchCurrent,
  startDetachedAndAwaitWord,
  uninstallLayout,
  validatePayloadDir,
  versionDirIntact,
  writeShim,
} = await import('../../src/platform/update-channel/installLayout.js')

let failures = 0
const installLayoutFixHint = 'fix the function this check exercises in src/platform/update-channel/installLayout.ts (validatePayloadDir, installPayload, switchCurrent, acquireUpdateLock, writeShim, shimContent, uninstallLayout, formatUninstallReport, sweepUpdaterResidue, pruneSupersededVersions, readCurrentVersionState, pointerValueOf, pathEntryEquals or reconcileManagedShims, as the check name says); the payload digest checks compare with scripts/release/payloadContract.mjs'
const check = (name: string, cond: boolean, detail = ''): void => {
  console.log(`  [${cond ? 'PASS' : 'FAIL'}] ${name}${cond ? '' : ` — ${detail ? `${detail}; ` : ''}${installLayoutFixHint}`}`)
  if (!cond) failures++
}

function makePayload(dir: string, version: string, opts: { broken?: boolean; bundle?: string } = {}): void {
  mkdirSync(join(dir, 'vendor', 'ripgrep', 'stub'), { recursive: true })
  writeFileSync(join(dir, 'vendor', 'ripgrep', 'stub', 'rg'), 'stub\n')
  writeFileSync(join(dir, 'manifest.json'), JSON.stringify({ version }) + '\n')
  const bundle = opts.bundle ?? 'mercury.mjs'
  writeFileSync(
    join(dir, bundle),
    opts.broken
      ? `process.exit(1)\n`
      : `import { readFileSync } from 'node:fs'\nconst m = JSON.parse(readFileSync(new URL('./manifest.json', import.meta.url), 'utf8'))\nconsole.log('Mercury ' + m.version)\n`,
  )
  writeFileSync(join(dir, 'mercury'), `#!/bin/sh\nexec node "$(dirname "$0")/${bundle}" "$@"\n`)
  execFileSync('chmod', ['755', join(dir, 'mercury')])
}

const resolvedRoots = resolveLayoutRoots()
const scratchBase = resolve(scratch)
for (const p of [resolvedRoots.versionsDir, resolvedRoots.binDir, resolvedRoots.shimPath, ...(resolvedRoots.shimSetPaths ?? [])]) {
  const rel = relative(scratchBase, resolve(p))
  if (rel === '' || rel.startsWith('..') || isAbsolute(rel)) {
    console.log(`  [FAIL] SAFETY: resolved layout root escapes scratch: ${p}`)
    process.exit(1)
  }
}
check('every resolved layout root lies under scratch', true)
check('resolver honors MERCURY_VERSIONS_DIR', resolvedRoots.versionsDir === process.env.MERCURY_VERSIONS_DIR)
const roots = {
  versionsDir: process.env.MERCURY_VERSIONS_DIR!,
  binDir: join(scratch, 'home', '.local', 'bin'),
  shimPath: join(scratch, 'home', '.local', 'bin', 'mercury'),
  isWindows: false,
}
for (const p of [roots.versionsDir, roots.binDir, roots.shimPath]) {
  if (!p.startsWith(scratch)) {
    console.log(`  [FAIL] SAFETY: root escapes the scratch: ${p}`)
    process.exit(1)
  }
}
console.log('── §1 payload validation ──')
const goodPayload = join(scratch, 'payload-good')
makePayload(goodPayload, '9.9.0-beta.1')
check('complete payload validates (native bundle)', validatePayloadDir(goodPayload).state === 'ok')
{
  const otherName = join(scratch, 'payload-other-bundle-name')
  makePayload(otherName, '9.9.0-beta.1', { bundle: 'other.mjs' })
  const res = validatePayloadDir(otherName)
  check('a payload whose only bundle-shaped member is not mercury.mjs is refused (one recognised runtime name)', res.state === 'invalid' && res.note.includes('mercury.mjs'))
}
{
  const declaredCompat = join(scratch, 'payload-declared-compat')
  makePayload(declaredCompat, '9.9.0-beta.1')
  const compatBytes = "import './mercury.mjs'\n"
  writeFileSync(join(declaredCompat, 'compat.mjs'), compatBytes)
  writeFileSync(
    join(declaredCompat, 'manifest.json'),
    JSON.stringify({
      schema: 2,
      version: '9.9.0-beta.1',
      bundle: 'mercury.mjs',
      releaseLayout: {
        schema: 1,
        primary: { path: 'mercury.mjs', sha256: 'f'.repeat(64) },
        compatibility: [{ path: 'compat.mjs', role: 'forwarder', sha256: createHash('sha256').update(compatBytes).digest('hex') }],
        launcher: 'mercury',
      },
    }) + '\n',
  )
  const res = validatePayloadDir(declaredCompat)
  check('a layout declaring a compatibility member is refused unverified (no forwarder is accepted)', res.state === 'invalid' && res.note.includes('not provided'))
}
{
  const bare = join(scratch, 'payload-bare')
  mkdirSync(bare, { recursive: true })
  writeFileSync(join(bare, 'mercury.mjs'), '')
  check('bare dist refused', validatePayloadDir(bare).state === 'invalid')
}
{
  const noLauncher = join(scratch, 'payload-nolauncher')
  makePayload(noLauncher, '9.9.0-beta.1')
  rmSync(join(noLauncher, 'mercury'))
  const res = validatePayloadDir(noLauncher)
  check('build tree (no launcher) refused by name', res.state === 'invalid' && res.note.includes('not an extracted release archive'))
}

console.log('── §2 pointer files (atomic, previous recorded) ──')
check('no pointer initially', readCurrentVersion(roots) === null)
switchCurrent(roots, '9.9.0-beta.1')
check('current written', readCurrentVersion(roots) === '9.9.0-beta.1')
check('no previous on first switch', readPreviousVersion(roots) === null)
switchCurrent(roots, '9.9.0-beta.2')
check('previous records the displaced version', readPreviousVersion(roots) === '9.9.0-beta.1' && readCurrentVersion(roots) === '9.9.0-beta.2')
switchCurrent(roots, '9.9.0-beta.2')
check('same-version switch does not clobber previous', readPreviousVersion(roots) === '9.9.0-beta.1')
restoreCurrent(roots, switchCurrent(roots, '9.9.0-beta.3'))
check('restore puts both pointers back, so previous never names the restored version', readCurrentVersion(roots) === '9.9.0-beta.2' && readPreviousVersion(roots) === '9.9.0-beta.1')
process.env.MERCURY_UPDATE_FAULT = 'pointer-write-current:1'
let switchThrew = false
try {
  switchCurrent(roots, '9.9.0-beta.3')
} catch {
  switchThrew = true
}
delete process.env.MERCURY_UPDATE_FAULT
check('a switch whose current pointer cannot be written leaves both pointers as they were', switchThrew && readCurrentVersion(roots) === '9.9.0-beta.2' && readPreviousVersion(roots) === '9.9.0-beta.1')
check('no pointer temp files linger', !existsSync(join(roots.versionsDir, 'current.txt.tmp.' + process.pid)))

console.log('── §3 single-update lock ──')
check('first acquire wins', acquireUpdateLock(roots).state === 'acquired')
check('second acquire held (live pid)', acquireUpdateLock(roots).state === 'held')
releaseUpdateLock(roots)
check('release frees', acquireUpdateLock(roots).state === 'acquired')
releaseUpdateLock(roots)
{
  mkdirSync(join(roots.versionsDir, '.update.lock'), { recursive: true })
  writeFileSync(join(roots.versionsDir, '.update.lock', 'pid'), '999999999')
  check('dead-pid lock reclaimed', acquireUpdateLock(roots).state === 'acquired')
  releaseUpdateLock(roots)
}
{
  const lockDir = join(roots.versionsDir, '.update.lock')
  mkdirSync(lockDir)
  const caught = acquireUpdateLock(roots)
  check('a lock caught before its pid is written is held, not reaped', caught.state === 'held' && existsSync(lockDir), JSON.stringify(caught))
  releaseUpdateLock(roots)
  check('release leaves a lock that does not name this process', existsSync(lockDir))
  mkdirSync(lockDir, { recursive: true })
  const longAgo = new Date(Date.now() - 60_000)
  utimesSync(lockDir, longAgo, longAgo)
  check('a lock left without its pid for a minute is reclaimed', acquireUpdateLock(roots).state === 'acquired' && readFileSync(join(lockDir, 'pid'), 'utf8') === String(process.pid))
  releaseUpdateLock(roots)
  check('acquire and release leave nothing of the lock behind', !readdirSync(roots.versionsDir).some(name => name.includes('update.lock')), readdirSync(roots.versionsDir).join())
}
{
  const racers = 6
  const startAt = Date.now() + 3_000
  const racer = `const { acquireUpdateLock } = await import(${JSON.stringify(fileURLToPath(new URL('../../src/platform/update-channel/installLayout.ts', import.meta.url)))})
while (Date.now() < ${startAt}) {}
console.log(acquireUpdateLock(${JSON.stringify(roots)}).state)
process.stdin.on('end', () => process.exit(0)).resume()`
  const children = Array.from({ length: racers }, () => spawn(process.execPath, ['-e', racer], { stdio: ['pipe', 'pipe', 'pipe'] }))
  const states = await Promise.all(children.map(child => new Promise<string>(resolve => {
    let out = ''
    child.stdout.on('data', (chunk: Buffer) => {
      out += chunk.toString()
      if (out.includes('\n')) resolve(out.trim())
    })
    child.on('close', () => resolve(out.trim()))
  })))
  await Promise.all(children.map(child => new Promise(resolve => child.on('close', resolve).stdin.end())))
  check(`of ${racers} updaters racing for the lock, exactly one holds it`, states.filter(s => s === 'acquired').length === 1 && states.filter(s => s === 'held').length === racers - 1, states.join())
  rmSync(join(roots.versionsDir, '.update.lock'), { recursive: true, force: true })
}

console.log('── §4 staged install (fresh · idempotent · replace · never-partial) ──')
{
  const out = installPayload(roots, goodPayload, '9.9.0-beta.1')
  check('fresh install lands', out.state === 'installed' && out.changed && existsSync(join(roots.versionsDir, '9.9.0-beta.1', 'mercury.mjs')))
  const again = installPayload(roots, goodPayload, '9.9.0-beta.1')
  check('identical reinstall is a truthful no-op', again.state === 'already-installed' && !again.changed)
  const p2 = join(scratch, 'payload-v2')
  makePayload(p2, '9.9.0-beta.1')
  writeFileSync(join(p2, 'mercury.mjs'), readFileSync(join(p2, 'mercury.mjs'), 'utf8') + '// differing bytes\n')
  const replaced = installPayload(roots, p2, '9.9.0-beta.1')
  check('differing same-version payload replaces after full staging', replaced.state === 'installed' && replaced.changed)
  const pMembers = join(scratch, 'payload-cross-members')
  makePayload(pMembers, '9.9.0-beta.1')
  writeFileSync(join(pMembers, 'NOTICES.md'), '# fixture notices\n')
  const crossed = installPayload(roots, pMembers, '9.9.0-beta.1')
  check('same-version payload with a differing member set replaces (never already-installed)', crossed.state === 'installed' && crossed.changed)
  const back = installPayload(roots, goodPayload, '9.9.0-beta.1')
  check('flip back to the original member set also replaces', back.state === 'installed' && back.changed)
  check('no staging residue', !existsSync(join(roots.versionsDir, `.staging-9.9.0-beta.1-${process.pid}`)))
  check('version listed + intact', listInstalledVersions(roots).includes('9.9.0-beta.1') && versionDirIntact(roots, '9.9.0-beta.1'))
}
{
  const broken = join(scratch, 'payload-broken')
  makePayload(broken, '9.9.0-beta.3')
  rmSync(join(broken, 'manifest.json'))
  const out = installPayload(roots, broken, '9.9.0-beta.3')
  check('incomplete payload never promoted', out.state === 'failed' && !existsSync(join(roots.versionsDir, '9.9.0-beta.3')))
}

console.log('── §4b a heavy member is held once, in ~/.mercury/store/blobs/sha256, by every version that carries it ──')
{
  const storeRoots: LayoutRoots = { ...roots, versionsDir: join(scratch, 'store-versions') }
  const store = join(process.env.MERCURY_CONFIG_DIR!, 'store', 'blobs', 'sha256')
  const shared = randomBytes(256 * 1024)
  const sha = (bytes: Buffer): string => createHash('sha256').update(bytes).digest('hex')
  const blobOf = (bytes: Buffer): string => join(store, sha(bytes).slice(0, 2), sha(bytes))
  const heavyPayload = (version: string, only?: Buffer): string => {
    const dir = join(scratch, `payload-heavy-${version}`)
    makePayload(dir, version)
    mkdirSync(join(dir, 'vendor', 'heavy'), { recursive: true })
    writeFileSync(join(dir, 'vendor', 'heavy', 'shared.bin'), shared, { mode: 0o755 })
    if (only !== undefined) writeFileSync(join(dir, 'vendor', 'heavy', 'only.bin'), only)
    return dir
  }
  const member = (version: string, name: string): string => join(storeRoots.versionsDir, version, 'vendor', 'heavy', name)
  const firstOnly = randomBytes(128 * 1024)
  process.env.MERCURY_UPDATE_FAULT = 'blob-clone'
  const first = installPayload(storeRoots, heavyPayload('9.9.0-beta.6', firstOnly), '9.9.0-beta.6')
  const second = installPayload(storeRoots, heavyPayload('9.9.0-beta.7'), '9.9.0-beta.7')
  delete process.env.MERCURY_UPDATE_FAULT
  const ino = (path: string): number | undefined => statSync(path, { throwIfNoEntry: false })?.ino
  check('two installed versions hold one copy of an identical heavy member: both are the store blob named by its sha256 (stageThroughBlobStore in src/platform/update-channel/blobStore.ts)',
    first.state === 'installed' && second.state === 'installed' && ino(member('9.9.0-beta.6', 'shared.bin')) === ino(blobOf(shared)) && ino(member('9.9.0-beta.7', 'shared.bin')) === ino(blobOf(shared)) && readFileSync(member('9.9.0-beta.7', 'shared.bin')).equals(shared),
    JSON.stringify({ first: first.state, second: second.state, a: ino(member('9.9.0-beta.6', 'shared.bin')), b: ino(member('9.9.0-beta.7', 'shared.bin')), blob: ino(blobOf(shared)) }))
  check('the shared blob is read-only and keeps the payload\'s execute bits, so no version can write the bytes another runs', existsSync(blobOf(shared)) && (statSync(blobOf(shared)).mode & 0o777) === 0o555, existsSync(blobOf(shared)) ? (statSync(blobOf(shared)).mode & 0o777).toString(8) : 'no blob')
  check('a member below the 64 KiB floor stays a plain copy', statSync(join(storeRoots.versionsDir, '9.9.0-beta.7', 'mercury.mjs')).nlink === 1)
  check('a blob only an earlier version holds leaves the store with the next install, and that version keeps its bytes', !existsSync(blobOf(firstOnly)) && readFileSync(member('9.9.0-beta.6', 'only.bin')).equals(firstOnly))
  const blob = blobOf(shared)
  rmSync(blob, { force: true })
  writeFileSync(blob, randomBytes(shared.length), { mode: 0o555 })
  const third = installPayload(storeRoots, heavyPayload('9.9.0-beta.8'), '9.9.0-beta.8')
  check('a store blob whose bytes no longer match its name is never installed: the version gets the payload bytes and the bad blob is gone', third.state === 'installed' && readFileSync(member('9.9.0-beta.8', 'shared.bin')).equals(shared) && (!existsSync(blob) || createHash('sha256').update(readFileSync(blob)).digest('hex') === sha(shared)))
  process.env.MERCURY_UPDATE_FAULT = 'blob-clone,blob-link'
  const copied = installPayload(storeRoots, heavyPayload('9.9.0-beta.9'), '9.9.0-beta.9')
  delete process.env.MERCURY_UPDATE_FAULT
  check('where nothing can be shared the member is a plain copy with the payload\'s mode, and no blob is left behind', copied.state === 'installed' && statSync(member('9.9.0-beta.9', 'shared.bin')).nlink === 1 && (statSync(member('9.9.0-beta.9', 'shared.bin')).mode & 0o777) === 0o755 && readdirSync(store).length === 0, readdirSync(store).join())
  const fourth = installPayload(storeRoots, heavyPayload('9.9.0-beta.10'), '9.9.0-beta.10')
  const now = statSync(member('9.9.0-beta.10', 'shared.bin'))
  check('on this host the member is shared by the first road that works (a clone with the payload\'s mode, else the read-only link) and the store holds its blob', fourth.state === 'installed' && existsSync(blobOf(shared)) && readFileSync(member('9.9.0-beta.10', 'shared.bin')).equals(shared) && (now.ino === ino(blobOf(shared)) ? (now.mode & 0o777) === 0o555 : (now.mode & 0o777) === 0o755), JSON.stringify({ ino: now.ino, blob: ino(blobOf(shared)), mode: (now.mode & 0o777).toString(8) }))
}

console.log('── §5 smoke honesty ──')
check('good payload smokes', smokeVersion(join(roots.versionsDir, '9.9.0-beta.1'), '9.9.0-beta.1').state === 'ok')
check('version mismatch fails the smoke', smokeVersion(join(roots.versionsDir, '9.9.0-beta.1'), '8.0.0-beta.1').state === 'failed')
{
  const crash = join(scratch, 'payload-crash')
  makePayload(crash, '9.9.0-beta.4', { broken: true })
  check('crashing payload fails the smoke', smokeVersion(crash, '9.9.0-beta.4').state === 'failed')
}

console.log('── §6 the stable shim (foreign files are sacred) ──')
{
  const first = writeShim(roots)
  check('fresh shim written', first.state === 'written' && first.replaced === 'nothing' && existsSync(roots.shimPath))
  check('shim carries the managed marker', readFileSync(roots.shimPath, 'utf8').includes(SHIM_MARKER))
  const CHAIN = [
    'MERCURY_VERSIONS_DIR',
    'MERCURY_CONFIG_DIR',
    'MERCURY_HOME',
    '.mercury',
  ]
  const chainOrdered = (text: string): boolean => {
    let at = -1
    for (const rung of CHAIN) {
      const i = text.indexOf(rung, at + 1)
      if (i <= at) return false
      at = i
    }
    return true
  }
  const shPosix = shimContent(false)
  const bodyPosix = shPosix.split('\n').filter(l => !l.trimStart().startsWith('#')).join('\n')
  check('posix shim resolves the FULL runtime chain in order', chainOrdered(bodyPosix), 'expected MERCURY_VERSIONS_DIR > MERCURY_CONFIG_DIR > MERCURY_HOME > ~/.mercury')
  check('posix shim default lands on ~/.mercury (the native home)', /home="\$HOME\/\.mercury"/.test(shPosix))
  const second = writeShim(roots)
  check('identical shim is a no-op', second.state === 'current')
  writeFileSync(roots.shimPath, `#!/bin/sh\n# ${SHIM_MARKER_FAMILY} v1 — the stable Mercury command.\nroot="$HOME/.mercury/versions"\nexec "$root/$(cat "$root/current.txt")/mercury" "$@"\n`)
  const upgraded = writeShim(roots)
  check('v1 managed shim is rewritten, not refused (D-2)', upgraded.state === 'written' && upgraded.replaced === 'managed-shim' && !upgraded.backupPath)
  check('rewritten shim carries the current marker', readFileSync(roots.shimPath, 'utf8').includes(SHIM_MARKER))
  writeFileSync(roots.shimPath, '#!/bin/sh\n# the operator launcher\nexec /somewhere/else "$@"\n')
  const refused = writeShim(roots)
  check('foreign file refused', refused.state === 'refused-foreign' && readFileSync(roots.shimPath, 'utf8').includes('operator launcher'))
  check('status reads foreign', shimStatus(roots) === 'foreign')
  const forced = writeShim(roots, { force: true })
  check('force replaces + keeps a .bak', forced.state === 'written' && forced.replaced === 'foreign-file' && !!forced.backupPath && readFileSync(forced.backupPath!, 'utf8').includes('operator launcher'))
  check('status reads managed again', shimStatus(roots) === 'managed')
}
{
  const win = shimContent(true)
  const winOrder = ['MERCURY_VERSIONS_DIR', 'MERCURY_CONFIG_DIR', 'MERCURY_HOME', '.mercury']
  const winBody = win.split('\r\n').filter(l => !l.trimStart().toLowerCase().startsWith('rem')).join('\r\n')
  let at = -1
  let ordered = true
  for (const rung of winOrder) {
    const i = winBody.indexOf(rung, at + 1)
    if (i <= at) { ordered = false; break }
    at = i
  }
  check('windows shim carries marker + CRLF + the full ordered chain', win.includes(SHIM_MARKER) && win.includes('\r\n') && ordered)
  check('windows shim fresh-default lands on ~/.mercury', winBody.includes('set "MHOME=%USERPROFILE%\\.mercury"'))
}

console.log('── §6b the shim chain is EXACT: each rung once, and the sh shim resolves LIVE in rung order ──')
{
  const envRungs = ['MERCURY_VERSIONS_DIR', 'MERCURY_CONFIG_DIR', 'MERCURY_HOME']
  const countIn = (text: string, needle: string): number => text.split(needle).length - 1
  const shBody = shimContent(false).split('\n').filter(l => !l.trimStart().startsWith('#')).join('\n')
  const shCounts = envRungs.map(r => `${r}=${countIn(shBody, `\${${r}:-}`)}`).join(' ')
  check('posix shim: every env rung is tested exactly once (no duplicated rung)', envRungs.every(r => countIn(shBody, `\${${r}:-}`) === 1), shCounts)
  const cmdBody = shimContent(true).split('\r\n').filter(l => !l.trimStart().toLowerCase().startsWith('rem')).join('\r\n')
  const cmdCounts = envRungs.map(r => `${r}=${countIn(cmdBody, `if defined ${r} `)}`).join(' ')
  check('windows shim: every env rung is tested exactly once (no duplicated rung)', envRungs.every(r => countIn(cmdBody, `if defined ${r} `) === 1), cmdCounts)

  if (process.platform === 'win32') {
    console.log('  [SKIP] live sh drive — POSIX hosts only (the cmd shim executes on the windows-launcher lane)')
  } else {
    const live = mkdtempSync(join(tmpdir(), 'shim-live-'))
    const shim = join(live, 'mercury')
    writeFileSync(shim, shimContent(false))
    chmodSync(shim, 0o755)
    const mkRoot = (root: string, label: string): void => {
      mkdirSync(join(root, '9.9.0-beta.1'), { recursive: true })
      writeFileSync(join(root, 'current.txt'), '9.9.0-beta.1\n')
      const launcher = join(root, '9.9.0-beta.1', 'mercury')
      writeFileSync(launcher, `#!/bin/sh\necho "${label} $*"\n`)
      chmodSync(launcher, 0o755)
    }
    const home = join(live, 'home')
    mkdirSync(home, { recursive: true })
    const r = { MVD: join(live, 'mvd'), MCD: join(live, 'mcd'), MH: join(live, 'mh') }
    mkRoot(r.MVD, 'rung-MERCURY_VERSIONS_DIR')
    mkRoot(join(r.MCD, 'versions'), 'rung-MERCURY_CONFIG_DIR')
    mkRoot(join(r.MH, 'versions'), 'rung-MERCURY_HOME')
    const run = (env: Record<string, string>): string =>
      spawnSync('sh', [shim, '--version'], { env: { PATH: process.env.PATH ?? '/usr/bin:/bin', HOME: home, MERCURY_LOCAL_PROBE_TARGETS: 'none', ...env }, encoding: 'utf8' }).stdout.trim()
    const all = { MERCURY_VERSIONS_DIR: r.MVD, MERCURY_CONFIG_DIR: r.MCD, MERCURY_HOME: r.MH }
    check('live: MERCURY_VERSIONS_DIR wins over every lower rung', run(all) === 'rung-MERCURY_VERSIONS_DIR --version')
    check('live: MERCURY_CONFIG_DIR wins over MERCURY_HOME', run({ MERCURY_CONFIG_DIR: r.MCD, MERCURY_HOME: r.MH }) === 'rung-MERCURY_CONFIG_DIR --version')
    check('live: MERCURY_HOME alone resolves the install', run({ MERCURY_HOME: r.MH }) === 'rung-MERCURY_HOME --version')
    check('live: no env rung and no ~/.mercury ⇒ the honest no-install refusal', run({}) === '')
    mkRoot(join(home, '.mercury', 'versions'), 'rung-dot-mercury')
    check('live: ~/.mercury resolves the install when no env rung is set', run({}) === 'rung-dot-mercury --version')
    rmSync(live, { recursive: true, force: true })
  }
}

console.log('── §7 uninstall preserves the config home ──')
{
  const configMarker = join(scratch, 'home', '.mercury', 'settings.json')
  mkdirSync(join(scratch, 'home', '.mercury'), { recursive: true })
  writeFileSync(configMarker, '{"user":"state"}\n')
  const storeHeld = existsSync(join(process.env.MERCURY_CONFIG_DIR!, 'store', 'blobs', 'sha256'))
  mkdirSync(join(process.env.MERCURY_CONFIG_DIR!, 'store', 'unpacked', 'pyright-9.9.9-0123456789abcdef'), { recursive: true })
  const report = uninstallLayout(roots)
  check('versions dir removed', report.removedVersionsDir && !existsSync(roots.versionsDir))
  check('the store, its blobs and its unpacked vendor trees, goes with the versions it served; a version installed elsewhere keeps its bytes', storeHeld && !existsSync(join(process.env.MERCURY_CONFIG_DIR!, 'store')) && readFileSync(join(scratch, 'store-versions', '9.9.0-beta.10', 'vendor', 'heavy', 'shared.bin')).length === 256 * 1024)
  check('managed shim removed', report.removedShim && !existsSync(roots.shimPath))
  check('config home untouched', existsSync(configMarker))
  check('uninstall names the preserved home', report.preservedConfigHome === process.env.MERCURY_CONFIG_DIR)
  mkdirSync(roots.binDir, { recursive: true })
  writeFileSync(roots.shimPath, '#!/bin/sh\n# operator launcher again\n')
  const second = uninstallLayout(roots)
  check('foreign shim survives uninstall', !second.removedShim && existsSync(roots.shimPath))
}

console.log('── §7c f04: uninstall removes only what the layout wrote (a versions override at a user folder is left as found) ──')
{
  const userDir = join(scratch, 'f04-user-folder')
  mkdirSync(join(userDir, 'project'), { recursive: true })
  writeFileSync(join(userDir, 'notes.txt'), 'precious\n')
  writeFileSync(join(userDir, 'project', 'a.txt'), 'x\n')
  mkdirSync(join(userDir, '2.0.0'), { recursive: true })
  writeFileSync(join(userDir, '2.0.0', 'photo.txt'), 'mine\n')
  const userRoots: LayoutRoots = { versionsDir: userDir, binDir: join(scratch, 'f04-bin'), shimPath: join(scratch, 'f04-bin', 'mercury'), isWindows: false }
  const left = uninstallLayout(userRoots)
  check('f04: a folder without the layout\'s markers is not removed, and nothing inside it is', !left.removedVersionsDir && left.preservedVersionsDir && left.removedVersionMembers.length === 0 && existsSync(join(userDir, 'notes.txt')) && existsSync(join(userDir, 'project', 'a.txt')) && existsSync(join(userDir, '2.0.0', 'photo.txt')))
  check('f04: the report says the folder was left as found', formatUninstallReport(userRoots, left).split('\n')[0] === `preserved (not a Mercury versions folder — left as found): ${userDir}`)
  const mixedDir = join(scratch, 'f04-mixed-folder')
  makePayload(join(mixedDir, '9.9.0-beta.1'), '9.9.0-beta.1')
  writeFileSync(join(mixedDir, 'current.txt'), '9.9.0-beta.1\n')
  writeFileSync(join(mixedDir, 'previous.txt'), '9.8.0-beta.1\n')
  writeFileSync(join(mixedDir, 'last-install.json'), '{}\n')
  mkdirSync(join(mixedDir, '.update.lock'), { recursive: true })
  mkdirSync(join(mixedDir, '.download-999999999'), { recursive: true })
  writeFileSync(join(mixedDir, 'notes.txt'), 'precious\n')
  const mixedRoots: LayoutRoots = { ...userRoots, versionsDir: mixedDir }
  const mixed = uninstallLayout(mixedRoots)
  check('f04: a marked folder with other files loses the versions, pointers, receipt, lock and residue and keeps the rest', !mixed.removedVersionsDir && mixed.preservedVersionsDir && [...mixed.removedVersionMembers].sort().join() === '.download-999999999,.update.lock,9.9.0-beta.1,current.txt,last-install.json,previous.txt' && existsSync(join(mixedDir, 'notes.txt')) && !existsSync(join(mixedDir, '9.9.0-beta.1')) && !existsSync(join(mixedDir, 'current.txt')), mixed.removedVersionMembers.join())
  check('f04: the report names what was removed and that the other files stayed', formatUninstallReport(mixedRoots, mixed).split('\n')[0] === `removed: the Mercury versions and pointer files in ${mixedDir} (its other files were left as found)`)
  const emptyDir = join(scratch, 'f04-empty-folder')
  mkdirSync(emptyDir, { recursive: true })
  const empty = uninstallLayout({ ...userRoots, versionsDir: emptyDir })
  check('f04: an empty folder is removed (nothing inside it to keep)', empty.removedVersionsDir && !existsSync(emptyDir))
  const payloadOnly = join(scratch, 'f04-payload-only')
  makePayload(join(payloadOnly, '9.9.0-beta.2'), '9.9.0-beta.2')
  const payload = uninstallLayout({ ...userRoots, versionsDir: payloadOnly })
  check('f04: a payload directory is a marker on its own (a layout whose pointer was deleted by hand still uninstalls)', payload.removedVersionsDir && !existsSync(payloadOnly))
}

console.log('── §7a uninstall removals route the win32 transient-lock law ──')
{
  const mkLayout = (name: string, isWindows: boolean): LayoutRoots => {
    const bin = join(scratch, `${name}-bin`)
    const versions = join(scratch, `${name}-versions`)
    mkdirSync(join(versions, '9.9.0-beta.1'), { recursive: true })
    writeFileSync(join(versions, '9.9.0-beta.1', 'mercury.mjs'), '// payload\n')
    writeFileSync(join(versions, 'current.txt'), '9.9.0-beta.1\n')
    mkdirSync(bin, { recursive: true })
    const shimPath = join(bin, isWindows ? 'mercury.cmd' : 'mercury')
    const roots: LayoutRoots = isWindows
      ? { versionsDir: versions, binDir: bin, shimPath, shimSetPaths: [shimPath, join(bin, 'mercury')], isWindows }
      : { versionsDir: versions, binDir: bin, shimPath, isWindows }
    for (const p of roots.shimSetPaths ?? [shimPath]) writeFileSync(p, p.endsWith('.cmd') ? shimContent(true) : shimContent(false))
    return roots
  }
  process.env.MERCURY_UPDATE_FAULT = 'uninstall-rm'
  const unbounded = mkLayout('un-unbounded', true)
  let threw = false
  let stuck: ReturnType<typeof uninstallLayout> | null = null
  try {
    stuck = uninstallLayout(unbounded, { runningFrom: scratch })
  } catch {
    threw = true
  }
  check('win32 uninstall: a removal that never succeeds is reported and never thrown (the seam is consulted; the command does not die half way)',
    !threw && stuck !== null && stuck.leftSetMembers.length === 2 && [...stuck.leftVersionMembers].sort().join() === '9.9.0-beta.1,current.txt' && !stuck.removedVersionsDir && stuck.afterExit.length === 0 && existsSync(unbounded.versionsDir), JSON.stringify(stuck))
  const stuckLines = stuck === null ? [] : formatUninstallReport(unbounded, stuck).split('\n')
  check('win32 uninstall: the report names the folder to delete and each launcher that stayed',
    (stuckLines[0] ?? '').startsWith('not removed whole (a file in it is still in use, or could not be deleted) — delete it yourself: ') && (stuckLines[0] ?? '').includes(join(unbounded.versionsDir, '9.9.0-beta.1')) && stuckLines[1] === `not removed (it could not be deleted) — delete it yourself: ${unbounded.shimPath}`, stuckLines.join(' | '))
  process.env.MERCURY_UPDATE_FAULT = 'uninstall-rm:2'
  const bounded = mkLayout('un-bounded', true)
  const report = uninstallLayout(bounded)
  check('win32 uninstall: EPERM twice then success — the removal completes through the bounded retry',
    report.removedVersionsDir && !existsSync(bounded.versionsDir) && report.removedSetMembers.length === 2 && !existsSync(bounded.shimPath) && !existsSync(join(bounded.binDir, 'mercury')))
  process.env.MERCURY_UPDATE_FAULT = 'uninstall-rm:1'
  const posix = mkLayout('un-posix', false)
  let posixThrew = false
  let once: ReturnType<typeof uninstallLayout> | null = null
  try {
    once = uninstallLayout(posix)
  } catch {
    posixThrew = true
  }
  check('POSIX uninstall keeps single-attempt semantics (a transient code is not retried off win32): the launcher it could not delete is reported, the versions go',
    !posixThrew && once !== null && once.leftSetMembers.join() === posix.shimPath && existsSync(posix.shimPath) && once.removedVersionsDir && !existsSync(posix.versionsDir), JSON.stringify(once))
  delete process.env.MERCURY_UPDATE_FAULT
  const clean = uninstallLayout(posix)
  check('with the seam cleared the POSIX uninstall completes', clean.removedShim && clean.leftSetMembers.length === 0 && !existsSync(posix.versionsDir) && !existsSync(posix.shimPath))
}

console.log('── §7d a Windows uninstall run from the install it removes hands what is in use to a helper that runs after it ──')
{
  const mkInUse = (name: string, isWindows: boolean, bin = join(scratch, `${name}-bin`)): LayoutRoots => {
    const versions = join(scratch, `${name}-versions`)
    mkdirSync(join(versions, '9.9.0-beta.1'), { recursive: true })
    writeFileSync(join(versions, '9.9.0-beta.1', 'mercury.mjs'), '// payload\n')
    writeFileSync(join(versions, 'current.txt'), '9.9.0-beta.1\n')
    mkdirSync(bin, { recursive: true })
    const shimPath = join(bin, isWindows ? 'mercury.cmd' : 'mercury')
    const roots: LayoutRoots = isWindows
      ? { versionsDir: versions, binDir: bin, shimPath, shimSetPaths: [shimPath, join(bin, 'mercury')], isWindows }
      : { versionsDir: versions, binDir: bin, shimPath, isWindows }
    for (const p of roots.shimSetPaths ?? [shimPath]) writeFileSync(p, p.endsWith('.cmd') ? shimContent(true) : shimContent(false))
    return roots
  }
  const inUse = mkInUse('inuse', true)
  const home = join(inUse.versionsDir, '9.9.0-beta.1')
  const handed: Array<{ paths: string[]; onceEmpty: string[] }> = []
  const deferred = uninstallLayout(inUse, { runningFrom: home.toUpperCase().replace(/\//g, '\\'), removeAfterExit: (paths, onceEmpty) => { handed.push({ paths: [...paths], onceEmpty: [...onceEmpty] }); return true } })
  check('in use: nothing is deleted while the command runs, so no folder is left half gone and no launcher vanishes under its own shell',
    existsSync(join(home, 'mercury.mjs')) && existsSync(inUse.shimPath) && existsSync(join(inUse.binDir, 'mercury')) && existsSync(join(inUse.versionsDir, 'current.txt')) && deferred.removedSetMembers.length === 0 && deferred.removedVersionMembers.length === 0 && deferred.leftVersionMembers.length === 0 && deferred.leftSetMembers.length === 0)
  check('in use: the helper is handed both launchers, the version and its pointer, and the versions folder (the running path is matched whatever its case and slashes)',
    handed.length === 1 && handed[0]!.onceEmpty.join() === [inUse.versionsDir, inUse.binDir].join() && [...handed[0]!.paths].sort().join() === [inUse.shimPath, join(inUse.binDir, 'mercury'), home, join(inUse.versionsDir, 'current.txt')].sort().join() && [...deferred.afterExit].sort().join() === [...handed[0]!.paths].sort().join(), JSON.stringify(handed))
  const deferredLines = formatUninstallReport(inUse, deferred).split('\n')
  check('in use: the report says each goes once the command has ended',
    deferredLines[0] === `removed once this command has ended (this Mercury runs from it until then): the Mercury versions in ${inUse.versionsDir}` && deferredLines[1] === `removed once this command has ended: ${inUse.shimPath}` && deferredLines[2] === `removed once this command has ended: ${join(inUse.binDir, 'mercury')}`, deferredLines.join(' | '))
  const beside = mkInUse('inuse-beside', true)
  const mine = join(beside.versionsDir, 'notes.md')
  writeFileSync(mine, 'a file of the user\'s\n')
  const besideDeferred = uninstallLayout(beside, { runningFrom: join(beside.versionsDir, '9.9.0-beta.1'), removeAfterExit: () => true })
  const besideLine = formatUninstallReport(beside, besideDeferred).split('\n')[0] ?? ''
  check('in use, with a file of the user\'s beside the versions: the helper is not handed it, and the line says the other files are left as found (the removal at once says so; versionsDirLine in src/platform/update-channel/installLayout.ts)',
    !besideDeferred.afterExit.includes(mine) && besideLine === `removed once this command has ended (this Mercury runs from it until then): the Mercury versions in ${beside.versionsDir} (its other files are left as found)`, besideLine)
  const noHelper = uninstallLayout(inUse, { runningFrom: home, removeAfterExit: () => false })
  check('in use and no helper could start: the launchers go at once and the versions are removed as far as they can be',
    noHelper.afterExit.length === 0 && noHelper.removedSetMembers.length === 2 && !existsSync(inUse.shimPath) && noHelper.removedVersionsDir && !existsSync(inUse.versionsDir))
  const elsewhere = mkInUse('inuse-elsewhere', true)
  let asked = 0
  const direct = uninstallLayout(elsewhere, { runningFrom: join(scratch, 'another-build'), removeAfterExit: () => { asked++; return true } })
  check('a Windows uninstall run from another build removes at once and asks no helper', asked === 0 && direct.afterExit.length === 0 && direct.removedVersionsDir && direct.removedSetMembers.length === 2 && !existsSync(elsewhere.versionsDir))
  const posixInside = mkInUse('inuse-posix', false)
  const unlinked = uninstallLayout(posixInside, { runningFrom: join(posixInside.versionsDir, '9.9.0-beta.1'), removeAfterExit: () => { asked++; return true } })
  check('off Windows a running file can be unlinked: the uninstall removes at once and asks no helper', asked === 0 && unlinked.afterExit.length === 0 && unlinked.removedVersionsDir && unlinked.removedShim)
  check("off Windows the launcher's folder is the user's own (~/.local/bin): it stays, empty or not", existsSync(posixInside.binDir))
  const ownBin = (name: string): string => join(scratch, name, 'Local', 'Mercury', 'bin')
  const anotherBuild = { runningFrom: join(scratch, 'another-build') }
  const own = mkInUse('own', true, ownBin('own'))
  const ownGone = uninstallLayout(own, anotherBuild)
  check('a Windows uninstall leaves no empty folder of its own: with both launchers gone, <LocalAppData>\\Mercury\\bin and the Mercury folder above it go too; the folder they stood in stays', ownGone.removedSetMembers.length === 2 && !existsSync(own.binDir) && !existsSync(dirname(own.binDir)) && existsSync(dirname(dirname(own.binDir))))
  const ownShared = mkInUse('own-shared', true, ownBin('own-shared'))
  const usersFile = join(dirname(ownShared.binDir), 'notes.md')
  writeFileSync(usersFile, "a file of the user's\n")
  uninstallLayout(ownShared, anotherBuild)
  check("a file of the user's in the Mercury folder keeps that folder and the file: bin alone goes", !existsSync(ownShared.binDir) && readFileSync(usersFile, 'utf8') === "a file of the user's\n")
  const ownForeign = mkInUse('own-foreign', true, ownBin('own-foreign'))
  writeFileSync(join(ownForeign.binDir, 'mercury'), '#!/bin/sh\n# operator-owned launcher\n')
  const foreignKept = uninstallLayout(ownForeign, anotherBuild)
  check('a launcher that is not Mercury\'s keeps bin and Mercury standing around it', foreignKept.preservedForeign.length === 1 && existsSync(join(ownForeign.binDir, 'mercury')) && !existsSync(ownForeign.shimPath))
  const ownInUse = mkInUse('own-in-use', true, ownBin('own-in-use'))
  let onceEmptied: string[] = []
  uninstallLayout(ownInUse, { runningFrom: join(ownInUse.versionsDir, '9.9.0-beta.1'), removeAfterExit: (_paths, onceEmpty) => { onceEmptied = [...onceEmpty]; return true } })
  check('in use: the helper is handed the versions folder, then bin, then Mercury, each to remove once it is empty; nothing goes while the command runs', onceEmptied.join() === [ownInUse.versionsDir, ownInUse.binDir, dirname(ownInUse.binDir)].join() && existsSync(ownInUse.shimPath), onceEmptied.join())
  const wordOf = (name: string): string => join(scratch, `${name}.ready`)
  const said = startDetachedAndAwaitWord(process.execPath, ['-e', "setTimeout(() => require('node:fs').writeFileSync(process.env.MERCURY_UNINSTALL_READY, 'ready'), 300)"], process.env, wordOf('said'), 150)
  check('a helper that writes its word is known to run: the command may say the files go after it', said && existsSync(wordOf('said')))
  const silentAt = Date.now()
  const silent = startDetachedAndAwaitWord(process.execPath, ['-e', 'process.exit(0)'], process.env, wordOf('silent'), 8)
  check('a helper that ends without its word is not believed, and the wait for it is bounded (the U-78 reading: the right words and nothing done)', !silent && !existsSync(wordOf('silent')) && Date.now() - silentAt < 5000, `${silent} after ${Date.now() - silentAt} ms`)
  check('a helper that cannot be started is not believed', !startDetachedAndAwaitWord(join(scratch, 'no-such-program'), [], process.env, wordOf('absent'), 3))
}

console.log('── §7b the uninstall report names every launcher-set member ──')
{
  const winBin = join(scratch, 'report-bin')
  const winRoots: LayoutRoots = {
    versionsDir: join(scratch, 'report-versions'),
    binDir: winBin,
    shimPath: join(winBin, 'mercury.cmd'),
    shimSetPaths: [join(winBin, 'mercury.cmd'), join(winBin, 'mercury')],
    isWindows: true,
  }
  const mixed = formatUninstallReport(winRoots, {
    removedVersionsDir: true,
    removedVersionMembers: ['current.txt'],
    preservedVersionsDir: false,
    removedShim: true,
    removedSetMembers: [join(winBin, 'mercury.cmd')],
    leftVersionMembers: [],
    leftSetMembers: [],
    afterExit: [],
    preservedForeign: [join(winBin, 'mercury')],
    preservedConfigHome: join(scratch, 'report-home'),
  }).split('\n')
  check('report: versions dir, BOTH members, and the home — one line each (4 lines)', mixed.length === 4, mixed.join(' | '))
  check('report: the removed cmd member is named', mixed[1] === `removed: ${join(winBin, 'mercury.cmd')}`)
  check('report: the preserved foreign façade is named as preserved, never as removed', mixed[2] === `preserved (not a Mercury-managed command — left as found): ${join(winBin, 'mercury')}`)
  check('report: the config home line states the preserve law', mixed[3].startsWith(`preserved: ${join(scratch, 'report-home')} (configuration, sessions, extensions`))
  const nothing = formatUninstallReport(winRoots, { removedVersionsDir: false, removedVersionMembers: [], leftVersionMembers: [], preservedVersionsDir: false, removedShim: false, removedSetMembers: [], leftSetMembers: [], afterExit: [], preservedForeign: [], preservedConfigHome: '/h' }).split('\n')
  check('report: an empty layout says "nothing to remove" for the dir and each absent member', nothing[0].startsWith('nothing to remove at ') && nothing[1].endsWith('mercury.cmd (absent)') && nothing[2].endsWith('mercury (absent)'))
  const posixRoots: LayoutRoots = { versionsDir: join(scratch, 'rp-versions'), binDir: join(scratch, 'rp-bin'), shimPath: join(scratch, 'rp-bin', 'mercury'), isWindows: false }
  const posix = formatUninstallReport(posixRoots, { removedVersionsDir: true, removedVersionMembers: ['current.txt'], leftVersionMembers: [], preservedVersionsDir: false, removedShim: true, removedSetMembers: [posixRoots.shimPath], leftSetMembers: [], afterExit: [], preservedForeign: [], preservedConfigHome: '/h' }).split('\n')
  check('report: the POSIX set is the single sh member (3 lines)', posix.length === 3 && posix[1] === `removed: ${posixRoots.shimPath}`)
}

console.log('── §8 the whole-payload digest law (runtime twin ≡ payloadContract) ──')
{
  const twin = join(scratch, 'digest-twin')
  makePayload(twin, '9.9.0-beta.5')
  const contract = (await import('../release/payloadContract.mjs')) as { payloadDigestOf: (dir: string) => string }
  check('one digest law, two implementations agree on one fixture tree', payloadDigestOf(twin) === contract.payloadDigestOf(twin), `${payloadDigestOf(twin).slice(0, 12)} vs ${contract.payloadDigestOf(twin).slice(0, 12)}`)
  const before = payloadDigestOf(twin)
  writeFileSync(join(twin, 'manifest.json'), JSON.stringify({ version: '9.9.0-beta.5', extra: true }) + '\n')
  check('top-level manifest.json is excluded (it will carry the digest)', payloadDigestOf(twin) === before)
  writeFileSync(join(twin, 'mercury'), '#!/bin/sh\n# a DIFFERENT launcher\n')
  check('any other member change moves the digest', payloadDigestOf(twin) !== before)
}
if (process.platform === 'win32') {
  console.log('  [SKIP] links inside a payload — POSIX hosts only (a file link needs a privilege on Windows)')
} else {
  const linked = join(scratch, 'digest-linked')
  makePayload(linked, '9.9.0-beta.5')
  const before = payloadDigestOf(linked)
  const outside = join(scratch, 'digest-outside-rg')
  writeFileSync(outside, readFileSync(join(linked, 'vendor', 'ripgrep', 'stub', 'rg')))
  rmSync(join(linked, 'vendor', 'ripgrep', 'stub', 'rg'))
  symlinkSync(outside, join(linked, 'vendor', 'ripgrep', 'stub', 'rg'))
  check('a member swapped for a link to the same bytes outside the payload moves the digest', payloadDigestOf(linked) !== before)
  symlinkSync('..', join(linked, 'vendor', 'loop'))
  let cycled: string
  try {
    cycled = payloadDigestOf(linked)
  } catch (e) {
    cycled = e instanceof Error ? e.message : String(e)
  }
  check('a link that loops back into the payload is digested as a link, never walked', /^[0-9a-f]{64}$/.test(cycled), cycled.slice(0, 160))
  const contract = (await import('../release/payloadContract.mjs')) as { payloadDigestOf: (dir: string) => string }
  let released: string
  try {
    released = contract.payloadDigestOf(linked)
  } catch (e) {
    released = e instanceof Error ? e.message : String(e)
  }
  check('the release side digests that tree as the runtime does, a link as a link', released === cycled, `release ${released.slice(0, 120)} · runtime ${cycled.slice(0, 16)} — payloadDigestOf in scripts/release/payloadContract.mjs must digest a member as memberDigest in src/platform/update-channel/payloadDigest.ts does`)
}

console.log('── §9 complete artifact identity (UPD-09 — bundle-sha alone is not equality) ──')
{
  rmSync(process.env.MERCURY_VERSIONS_DIR!, { recursive: true, force: true })
  const base = join(scratch, 'identity-base')
  makePayload(base, '9.9.0-beta.6')
  check('fresh install lands', installPayload(roots, base, '9.9.0-beta.6').state === 'installed')
  check('byte-identical payload is already-installed', installPayload(roots, base, '9.9.0-beta.6').state === 'already-installed')
  const launcherOnly = join(scratch, 'identity-launcher')
  makePayload(launcherOnly, '9.9.0-beta.6')
  writeFileSync(join(launcherOnly, 'mercury'), readFileSync(join(launcherOnly, 'mercury'), 'utf8') + '# changed launcher\n')
  const replaced = installPayload(roots, launcherOnly, '9.9.0-beta.6')
  check('same bundle + DIFFERENT launcher is a real change (replaces)', replaced.state === 'installed' && replaced.changed === true)
  check('the replaced install carries the new launcher bytes', readFileSync(join(roots.versionsDir, '9.9.0-beta.6', 'mercury'), 'utf8').includes('# changed launcher'))
}

console.log('── §10 displaced-restore on promote failure (UPD-08) ──')
{
  const v = '9.9.0-beta.7'
  const orig = join(scratch, 'restore-orig')
  makePayload(orig, v)
  installPayload(roots, orig, v)
  const marker = readFileSync(join(roots.versionsDir, v, 'mercury.mjs'), 'utf8')
  const next = join(scratch, 'restore-next')
  makePayload(next, v)
  writeFileSync(join(next, 'mercury.mjs'), readFileSync(join(next, 'mercury.mjs'), 'utf8') + '// v2\n')
  process.env.MERCURY_UPDATE_FAULT = 'promote-rename'
  const failed = installPayload(roots, next, v)
  delete process.env.MERCURY_UPDATE_FAULT
  check('injected promote failure reports failed + restored wording', failed.state === 'failed' && failed.note.includes('restored'), failed.state === 'failed' ? failed.note : failed.state)
  check('the working copy is BACK at its exact location (not parked)', existsSync(join(roots.versionsDir, v, 'mercury.mjs')) && readFileSync(join(roots.versionsDir, v, 'mercury.mjs'), 'utf8') === marker)
  check('no .replaced-* residue after the restore', !existsSync(join(roots.versionsDir, `.replaced-${v}-${process.pid}`)))
  check('no staging residue after the failure', !existsSync(join(roots.versionsDir, `.staging-${v}-${process.pid}`)))
  const retried = installPayload(roots, next, v)
  check('retry without the fault succeeds (idempotent recovery)', retried.state === 'installed')

  process.env.MERCURY_UPDATE_FAULT = 'promote-rename,restore-rename'
  const doubleFail = installPayload(roots, orig, v)
  delete process.env.MERCURY_UPDATE_FAULT
  check('restore-failure names the parked dir', doubleFail.state === 'failed' && doubleFail.note.includes(`.replaced-${v}-${process.pid}`), doubleFail.state === 'failed' ? doubleFail.note : doubleFail.state)
  const parked = join(roots.versionsDir, `.replaced-${v}-${process.pid}`)
  if (existsSync(parked) && !existsSync(join(roots.versionsDir, v))) {
    const { renameSync } = await import('node:fs')
    renameSync(parked, join(roots.versionsDir, v))
  }
}

console.log('── §11 win32 bounded rename retry (transient-lock class, injection-proved) ──')
{
  const winRoots = { ...roots, isWindows: true }
  const v = '9.9.0-beta.8'
  const p1 = join(scratch, 'retry-p1')
  makePayload(p1, v)
  process.env.MERCURY_UPDATE_FAULT = 'promote-rename:2'
  const transient = installPayload(winRoots, p1, v)
  delete process.env.MERCURY_UPDATE_FAULT
  check('EPERM twice then success: bounded retry completes the install', transient.state === 'installed', transient.state === 'failed' ? transient.note : transient.state)
  const p2 = join(scratch, 'retry-p2')
  makePayload(p2, v)
  writeFileSync(join(p2, 'mercury.mjs'), readFileSync(join(p2, 'mercury.mjs'), 'utf8') + '// retry-v2\n')
  process.env.MERCURY_UPDATE_FAULT = 'promote-rename'
  const exhausted = installPayload(winRoots, p2, v)
  delete process.env.MERCURY_UPDATE_FAULT
  check('exhausted retry reports failed + RETRYABLE', exhausted.state === 'failed' && exhausted.retryable === true, exhausted.state === 'failed' ? exhausted.note : exhausted.state)
  check('exhausted retry restored the working copy', existsSync(join(roots.versionsDir, v, 'mercury.mjs')) && !readFileSync(join(roots.versionsDir, v, 'mercury.mjs'), 'utf8').includes('retry-v2'))
  process.env.MERCURY_UPDATE_FAULT = 'promote-rename:1'
  const posixOnce = installPayload(roots, p2, v)
  delete process.env.MERCURY_UPDATE_FAULT
  check('non-windows roots do NOT retry the transient class', posixOnce.state === 'failed')
}

console.log('── §12 lock release is owner-checked (UPD-10) ──')
{
  const lockDir = join(roots.versionsDir, '.update.lock')
  rmSync(lockDir, { recursive: true, force: true })
  mkdirSync(lockDir, { recursive: true })
  writeFileSync(join(lockDir, 'pid'), '999999999')
  releaseUpdateLock(roots)
  check('a FOREIGN lock survives releaseUpdateLock', existsSync(lockDir))
  check('the dead foreign lock is reclaimed by the next acquire', acquireUpdateLock(roots).state === 'acquired')
  releaseUpdateLock(roots)
  check('an owned lock releases normally', !existsSync(lockDir))
  mkdirSync(lockDir, { recursive: true })
  writeFileSync(join(lockDir, 'pid'), String(process.ppid))
  releaseUpdateLock(roots)
  check('a LIVE foreign lock survives release AND blocks acquire', existsSync(lockDir) && acquireUpdateLock(roots).state === 'held')
  rmSync(lockDir, { recursive: true, force: true })
}

console.log('── §13 reconciling sweep (dead-pid residue; parked copies RESTORED) ──')
{
  const dead = '999999999'
  const vGone = '9.8.0-beta.1'
  const vHere = '9.9.0-beta.8'
  mkdirSync(join(roots.versionsDir, `.download-${dead}`), { recursive: true })
  writeFileSync(join(roots.versionsDir, `.download-${dead}`, 'partial'), 'bytes')
  mkdirSync(join(roots.versionsDir, `.staging-${vGone}-${dead}`), { recursive: true })
  makePayload(join(roots.versionsDir, `.replaced-${vGone}-${dead}`), vGone)
  rmSync(join(roots.versionsDir, vGone), { recursive: true, force: true })
  mkdirSync(join(roots.versionsDir, `.replaced-${vHere}-${dead}`), { recursive: true })
  writeFileSync(join(roots.versionsDir, `current.txt.tmp.${dead}`), 'orphan')
  writeFileSync(join(roots.versionsDir, `previous.txt.tmp.${dead}`), 'orphan')
  mkdirSync(join(roots.versionsDir, `.download-${process.pid}`), { recursive: true })
  const report = sweepUpdaterResidue(roots)
  check('dead download + staging + pointer-tmp removed', !existsSync(join(roots.versionsDir, `.download-${dead}`)) && !existsSync(join(roots.versionsDir, `.staging-${vGone}-${dead}`)) && !existsSync(join(roots.versionsDir, `current.txt.tmp.${dead}`)))
  check('a dead updater\'s temp pointer files, current and previous, are swept and reported', !existsSync(join(roots.versionsDir, `previous.txt.tmp.${dead}`)) && report.removed.includes(`current.txt.tmp.${dead}`) && report.removed.includes(`previous.txt.tmp.${dead}`))
  check('parked .replaced-* with ABSENT version dir is RESTORED, not deleted', existsSync(join(roots.versionsDir, vGone, 'mercury.mjs')) && report.restored.includes(`.replaced-${vGone}-${dead}`))
  check('parked .replaced-* with PRESENT version dir is garbage (removed)', !existsSync(join(roots.versionsDir, `.replaced-${vHere}-${dead}`)))
  check('OWN-pid residue is untouched (a live transaction owns it)', existsSync(join(roots.versionsDir, `.download-${process.pid}`)))
  rmSync(join(roots.versionsDir, `.download-${process.pid}`), { recursive: true, force: true })
}

console.log('── §13b f08: superseded versions are pruned — the current, the rollback target and the running copy stay ──')
{
  const pruneScratch = mkdtempSync(join(tmpdir(), 'prune-'))
  const pRoots: LayoutRoots = { versionsDir: join(pruneScratch, 'versions'), binDir: join(pruneScratch, 'bin'), shimPath: join(pruneScratch, 'bin', 'mercury'), isWindows: false }
  for (const v of ['9.9.0-beta.1', '9.9.0-beta.2', '9.9.0-beta.3', '9.9.0-beta.4', '9.9.0-beta.5']) makePayload(join(pRoots.versionsDir, v), v)
  writeFileSync(join(pRoots.versionsDir, 'current.txt'), '9.9.0-beta.5\n')
  writeFileSync(join(pRoots.versionsDir, 'previous.txt'), '9.9.0-beta.4\n')
  writeFileSync(join(pRoots.versionsDir, 'notes.txt'), 'not a version\n')
  const report = pruneSupersededVersions(pRoots, join(pRoots.versionsDir, '9.9.0-beta.2'))
  check('f08: every version older than the rollback target goes, except the one this process runs from', report.removed.join() === '9.9.0-beta.3,9.9.0-beta.1' && [...report.kept].sort().join() === '9.9.0-beta.2,9.9.0-beta.4,9.9.0-beta.5' && report.left.length === 0, JSON.stringify(report))
  check('f08: the kept directories, both pointers and the stray file are untouched', ['9.9.0-beta.2', '9.9.0-beta.4', '9.9.0-beta.5'].every(v => existsSync(join(pRoots.versionsDir, v, 'mercury.mjs'))) && readCurrentVersion(pRoots) === '9.9.0-beta.5' && readPreviousVersion(pRoots) === '9.9.0-beta.4' && existsSync(join(pRoots.versionsDir, 'notes.txt')))
  check('f08: the removed directories are gone', !existsSync(join(pRoots.versionsDir, '9.9.0-beta.1')) && !existsSync(join(pRoots.versionsDir, '9.9.0-beta.3')))
  check('f08: a second prune removes nothing more', pruneSupersededVersions(pRoots, join(pRoots.versionsDir, '9.9.0-beta.2')).removed.length === 0)
  const outside = pruneSupersededVersions(pRoots, join(pruneScratch, 'archive', 'mercury'))
  check('f08: run from outside the layout (an extracted archive), the running copy is not a reason to keep anything', outside.removed.join() === '9.9.0-beta.2' && outside.kept.join() === '9.9.0-beta.5,9.9.0-beta.4', JSON.stringify(outside))
  makePayload(join(pRoots.versionsDir, '9.9.0-beta.1'), '9.9.0-beta.1')
  process.env.MERCURY_UPDATE_FAULT = 'prune-rm'
  const faulted = pruneSupersededVersions(pRoots, join(pruneScratch, 'archive', 'mercury'))
  delete process.env.MERCURY_UPDATE_FAULT
  check('f08: a removal that fails is reported as left, never thrown — an update is never failed by its pruning', faulted.left.join() === '9.9.0-beta.1' && faulted.removed.length === 0 && existsSync(join(pRoots.versionsDir, '9.9.0-beta.1', 'mercury.mjs')))
  rmSync(pruneScratch, { recursive: true, force: true })
}

console.log('── §13c a prune keeps the unpacked vendor trees the versions it keeps ship, and no others ──')
{
  const { encodeVendorPack } = await import('../vendor/vendorPacks.ts')
  const { unpackedVendorDir } = await import('../../src/platform/archive/unpackedVendor.js')
  const pruneScratch = mkdtempSync(join(tmpdir(), 'prune-unpacked-'))
  const pRoots: LayoutRoots = { versionsDir: join(pruneScratch, 'versions'), binDir: join(pruneScratch, 'bin'), shimPath: join(pruneScratch, 'bin', 'mercury'), isWindows: false }
  const store = join(process.env.MERCURY_CONFIG_DIR!, 'store', 'unpacked')
  for (const v of ['9.9.0-beta.1', '9.9.0-beta.2', '9.9.0-beta.3']) makePayload(join(pRoots.versionsDir, v), v)
  writeFileSync(join(pRoots.versionsDir, 'current.txt'), '9.9.0-beta.3\n')
  writeFileSync(join(pRoots.versionsDir, 'previous.txt'), '9.9.0-beta.2\n')
  const unpackedFor = (payload: string, name: string, bytes: string): string => {
    const pack = join(payload, 'vendor', name, `${name}.pack`)
    mkdirSync(join(payload, 'vendor', name), { recursive: true })
    writeFileSync(pack, encodeVendorPack('1.0.0', [{ path: 'index.js', mode: 0o644, bytes: Buffer.from(bytes) }]))
    const tree = unpackedVendorDir(name, pack)
    mkdirSync(tree, { recursive: true })
    writeFileSync(join(tree, '.vendor-pack'), 'ready\n')
    return tree
  }
  const superseded = unpackedFor(join(pRoots.versionsDir, '9.9.0-beta.1'), 'pyright', 'one')
  const kept = [unpackedFor(join(pRoots.versionsDir, '9.9.0-beta.2'), 'pyright', 'two'), unpackedFor(join(pRoots.versionsDir, '9.9.0-beta.3'), 'pyright', 'three'), unpackedFor(join(pRoots.versionsDir, '9.9.0-beta.3'), 'debugpy', 'three'), unpackedFor(join(pruneScratch, 'archive'), 'pyright', 'running')]
  const deadStage = `${superseded}.stage-999999999-0a1b2c3d`
  const liveStage = `${kept[1]}.stage-${process.pid}-0a1b2c3d`
  for (const stage of [deadStage, liveStage]) mkdirSync(stage, { recursive: true })
  const report = pruneSupersededVersions(pRoots, join(pruneScratch, 'archive'))
  check("a prune removes the unpacked tree only the removed version shipped, and a dead unpack's stage", report.removed.join() === '9.9.0-beta.1' && !existsSync(superseded) && !existsSync(deadStage), `${JSON.stringify(report)}; store: ${readdirSync(store).join(', ')}`)
  check('the trees the current, the rollback and the running copy ship stay, and so does the stage of a live unpack', kept.every(tree => existsSync(join(tree, '.vendor-pack'))) && existsSync(liveStage), `store: ${readdirSync(store).join(', ')}`)
  rmSync(store, { recursive: true, force: true })
  rmSync(pruneScratch, { recursive: true, force: true })
}

console.log('── §14 pointer tri-state (UPD-11 — absent · empty · unreadable are distinct) ──')
{
  rmSync(join(roots.versionsDir, 'current.txt'), { force: true })
  check('absent is its own state', readCurrentVersionState(roots).state === 'absent')
  writeFileSync(join(roots.versionsDir, 'current.txt'), '\n')
  check('empty is its own state', readCurrentVersionState(roots).state === 'empty')
  writeFileSync(join(roots.versionsDir, 'current.txt'), '9.9.0-beta.8\n')
  check('a value reads ok', (() => { const s = readCurrentVersionState(roots); return s.state === 'ok' && s.value === '9.9.0-beta.8' })())
  process.env.MERCURY_UPDATE_FAULT = 'pointer-read'
  check('unreadable is its own state (injected)', readCurrentVersionState(roots).state === 'unreadable')
  delete process.env.MERCURY_UPDATE_FAULT
  if (process.platform !== 'win32') {
    const { chmodSync: chmod } = await import('node:fs')
    chmod(join(roots.versionsDir, 'current.txt'), 0o000)
    check('unreadable is its own state (real EACCES)', readCurrentVersionState(roots).state === 'unreadable')
    chmod(join(roots.versionsDir, 'current.txt'), 0o644)
  }
  check('the compat reader collapses only for legacy callers', readCurrentVersion(roots) === '9.9.0-beta.8')
}

console.log('── §14b f06/f07: one pointer law — the runtime reader and the stable command read every spelling alike ──')
{
  const spellings: Array<[label: string, body: string, value: string]> = [
    ['plain', '1.0.1\n', '1.0.1'],
    ['leading blank line (f07)', '\n1.0.1\n', '1.0.1'],
    ['UTF-8 byte-order mark (f06)', '\uFEFF1.0.1\n', '1.0.1'],
    ['byte-order mark + CRLF', '\uFEFF1.0.1\r\n', '1.0.1'],
    ['CRLF', '1.0.1\r\n', '1.0.1'],
    ['trailing spaces', '1.0.1   \n', '1.0.1'],
    ['leading spaces', '   1.0.1\n', '1.0.1'],
    ['a whitespace-only line, then the version', ' \t\n1.0.1\n', '1.0.1'],
    ['byte-order mark, a blank line, then the version', '\uFEFF\n1.0.1\n', '1.0.1'],
    ['no trailing newline', '1.0.1', '1.0.1'],
    ['empty file', '', ''],
    ['a lone newline', '\n', ''],
    ['whitespace only', '  \n\t\n', ''],
  ]
  for (const [label, body, value] of spellings) check(`pointerValueOf: ${label}`, pointerValueOf(body) === value, JSON.stringify(pointerValueOf(body)))
  check('pointerValueOf drops a byte-order mark only at the start of the file', pointerValueOf('\n\uFEFF1.0.1\n') === '\uFEFF1.0.1')
  if (process.platform === 'win32') {
    console.log('  [SKIP] live sh drive — POSIX hosts only')
  } else {
    const live = mkdtempSync(join(tmpdir(), 'pointer-law-'))
    const shim = join(live, 'mercury')
    writeFileSync(shim, shimContent(false))
    chmodSync(shim, 0o755)
    for (const [label, body, value] of spellings) {
      const root = join(live, label.replace(/\W+/g, '-'))
      mkdirSync(join(root, '1.0.1'), { recursive: true })
      writeFileSync(join(root, '1.0.1', 'mercury'), '#!/bin/sh\necho RAN\n')
      chmodSync(join(root, '1.0.1', 'mercury'), 0o755)
      writeFileSync(join(root, 'current.txt'), body)
      const reader = readCurrentVersionState({ versionsDir: root, binDir: live, shimPath: shim, isWindows: false })
      const r = spawnSync('/bin/sh', [shim], { env: { PATH: process.env.PATH ?? '/usr/bin:/bin', HOME: live, MERCURY_VERSIONS_DIR: root, MERCURY_LOCAL_PROBE_TARGETS: 'none' }, encoding: 'utf8' })
      const ran = r.status === 0 && r.stdout.trim() === 'RAN'
      const agree = value === '' ? reader.state === 'empty' && !ran && r.stderr.includes('is empty') : reader.state === 'ok' && reader.value === value && ran
      check(`reader and stable command agree: ${label}`, agree, `reader=${JSON.stringify(reader)} shim=exit ${r.status} ${JSON.stringify((r.stdout + r.stderr).trim().slice(0, 80))}`)
    }
    rmSync(live, { recursive: true, force: true })
  }
  const ps1 = powershellEntryContent()
  check('the PowerShell entry reads the first non-blank line and trims both edges (ReadAllLines drops a byte-order mark)', ps1.includes("if ($line.Trim() -ne '') { $ver = $line; break }") && ps1.includes(".Replace('\"', '').Trim()"))
  const cmd = shimContent(true)
  check('the cmd entry trims leading spaces and tabs as well as trailing ones', cmd.includes(':trimlead') && cmd.includes('if "%MVER:~0,1%"==" " set "MVER=%MVER:~1%" & goto trimlead') && cmd.indexOf(':trimlead') < cmd.indexOf('%MVER:..=%'))
}

console.log('── §15 seamark SM-I: activation renames + PATH identity + hostile roots ──')
{
  const winBin = join(scratch, 'win-bin')
  const winRoots = { versionsDir: join(scratch, 'win-versions'), binDir: winBin, shimPath: join(winBin, 'mercury.cmd'), isWindows: true }
  process.env.MERCURY_UPDATE_FAULT = 'shim-rename'
  let shimThrew = false
  try {
    writeShim(winRoots)
  } catch {
    shimThrew = true
  }
  check('SM-I: the shim swap consults the transient-lock seam (unbounded fault throws)', shimThrew)
  process.env.MERCURY_UPDATE_FAULT = 'shim-rename:2'
  const healed = writeShim(winRoots)
  check('SM-I: EPERM twice then success — the shim swap completes through the bounded retry', healed.state === 'written')
  const pointerTmp = join(winRoots.versionsDir, `current.txt.tmp.${process.pid}`)
  process.env.MERCURY_UPDATE_FAULT = 'pointer-rename-current'
  switchCurrent(winRoots, '9.9.1-beta.1')
  check('SM-I: a rename refused on every attempt (EPERM, a reader holding current.txt) no longer stops the swap — the in-place write lands the value', readCurrentVersion(winRoots) === '9.9.1-beta.1')
  check('SM-I: the temp pointer file is gone once the in-place write landed', !existsSync(pointerTmp))
  process.env.MERCURY_UPDATE_FAULT = 'pointer-rename-current:1,pointer-overwrite-current:1'
  const roundStart = Date.now()
  switchCurrent(winRoots, '9.9.1-beta.2')
  const roundWait = Date.now() - roundStart
  check('SM-I: rename and in-place write both refused once — the next round, after the first wait of the ladder (0.5 s), lands the value by rename', readCurrentVersion(winRoots) === '9.9.1-beta.2' && roundWait >= 500, `${roundWait}ms`)
  check('SM-I: no temp pointer file after the second-round rename', !existsSync(pointerTmp))
  process.env.MERCURY_UPDATE_FAULT = 'pointer-rename-current,pointer-overwrite-current'
  const ladderStart = Date.now()
  let held: unknown = null
  try {
    switchCurrent(winRoots, '9.9.1-beta.3')
  } catch (e) {
    held = e
  }
  const ladderWait = Date.now() - ladderStart
  check('SM-I: a file held through the whole ladder refuses with the one line: the file named, what to do', held instanceof PointerHeldError && held.message.includes(join(winRoots.versionsDir, 'current.txt')) && held.message.includes('is held open by another program (often the PowerShell window this ran from) — close it, or run `mercury update` once from Command Prompt'), held instanceof Error ? held.message : String(held))
  check('SM-I: the refusal carries the remedy the update prints and the last code', held instanceof PointerHeldError && held.remedy === POINTER_HELD_REMEDY && held.code === 'EPERM')
  check('SM-I: the ladder is measured in seconds (0.5 + 1 + 2 + 4 s before the refusal)', ladderWait >= 7500, `${ladderWait}ms`)
  check('SM-I: the refused swap left the pointer naming the version it named before', readCurrentVersion(winRoots) === '9.9.1-beta.2')
  check('SM-I: the refused swap left no temp pointer file behind', !existsSync(pointerTmp))
  process.env.MERCURY_UPDATE_FAULT = 'pointer-rename-current:1'
  let posixThrew = false
  try {
    switchCurrent(roots, '9.9.1-beta.4')
  } catch {
    posixThrew = true
  }
  check('SM-I: non-windows roots keep single-attempt semantics for the pointer swap (no in-place write, no ladder)', posixThrew && readCurrentVersion(roots) === '9.9.0-beta.8')
  check('SM-I: the refused POSIX swap left no temp pointer file behind either', !existsSync(join(roots.versionsDir, `current.txt.tmp.${process.pid}`)))
  delete process.env.MERCURY_UPDATE_FAULT
}
{
  const real = join(scratch, 'path-target')
  mkdirSync(real, { recursive: true })
  const alias = join(scratch, 'path-alias')
  symlinkSync(real, alias, process.platform === 'win32' ? 'junction' : 'dir')
  check('PATH identity: exact match', pathEntryEquals(real, real, false))
  check('PATH identity: trailing slash is spelling, not identity', pathEntryEquals(`${real}/`, real, false))
  check('PATH identity: a verified symlink alias equates (realpath-verified)', pathEntryEquals(alias, real, false))
  check('PATH identity: win32 folds case + trailing backslash (lexical on absent roots)', pathEntryEquals('X:\\Ghost\\BIN\\', 'x:\\ghost\\bin', true))
  check('PATH identity: POSIX stays case-sensitive (absent roots compare lexically)', !pathEntryEquals('/nonexistent-smi/BIN', '/nonexistent-smi/bin', false))
  check('PATH identity: different dirs never equate', !pathEntryEquals(join(scratch, 'other'), real, false))
  check('PATH identity: empty entry never matches', !pathEntryEquals('', real, false))
}
{
  const uniHome = join(scratch, 'Inställ Röot with spaces')
  const uniBin = join(uniHome, '.local', 'bin')
  const uniRoots = { versionsDir: join(uniHome, 'versions'), binDir: uniBin, shimPath: join(uniBin, 'mercury'), isWindows: false }
  const uniPayload = join(scratch, 'payload-uni')
  makePayload(uniPayload, '9.9.2-beta.1')
  const inst = installPayload(uniRoots, uniPayload, '9.9.2-beta.1')
  check('SM-I: install into a spaced+Unicode root succeeds', inst.state === 'installed')
  switchCurrent(uniRoots, '9.9.2-beta.1')
  check('SM-I: pointer swap in the spaced+Unicode root', readCurrentVersion(uniRoots) === '9.9.2-beta.1')
  const uniShim = writeShim(uniRoots)
  check('SM-I: shim written in the spaced+Unicode root', uniShim.state === 'written')
  const uniSmoke = smokeVersion(join(uniRoots.versionsDir, '9.9.2-beta.1'), '9.9.2-beta.1')
  check('SM-I: installed copy smokes from the spaced+Unicode root', uniSmoke.state === 'ok', uniSmoke.state === 'failed' ? uniSmoke.note : '')
}

{
  console.log('\n── LN · the launcher set (git-bash facade + one lifecycle) ──')
  const setScratch = mkdtempSync(join(tmpdir(), 'ln-set-'))
  const winBin = join(setScratch, 'bin')
  const winRoots2 = {
    versionsDir: join(setScratch, 'versions'),
    binDir: winBin,
    shimPath: join(winBin, 'mercury.cmd'),
    shimSetPaths: [join(winBin, 'mercury.cmd'), join(winBin, 'mercury')],
    isWindows: true,
  }
  const setOut = writeShim(winRoots2)
  check('LN-01/03: the win32 set writes BOTH members (cmd + extensionless sh facade), complete', setOut.set.complete && setOut.set.members.length === 2)
  const facade = readFileSync(join(winBin, 'mercury'), 'utf8')
  check('LN-21: the facade is LF + shebang (no CRLF anywhere)', facade.startsWith('#!/bin/sh\n') && !facade.includes('\r'))
  check('LN-07: ONE delegation — the facade probes the versioned mercury.cmd first, else the POSIX launcher (no second version selection)',
    facade.includes('if [ -f "$root/$ver/mercury.cmd" ]; then exec "$root/$ver/mercury.cmd" "$@"; fi') &&
    facade.includes('exec "$root/$ver/mercury" "$@"') &&
    facade.includes('current.txt'))
  check('LN-02: both members carry the managed marker family', facade.includes(SHIM_MARKER_FAMILY) && readFileSync(winRoots2.shimPath, 'utf8').includes(SHIM_MARKER_FAMILY))
  writeFileSync(join(winBin, 'mercury'), '#!/bin/sh\n# operator-owned launcher\n')
  const partial = writeShim(winRoots2)
  check('LN-19/20: a foreign member refuses and the set reports INCOMPLETE (never a false complete)',
    !partial.set.complete && partial.set.members.some(m => m.state === 'refused-foreign'))
  const un = uninstallLayout(winRoots2)
  check('LN-08..12: uninstall removes the managed cmd member and PRESERVES (names) the foreign facade',
    un.removedSetMembers.includes(winRoots2.shimPath) && un.preservedForeign.includes(join(winBin, 'mercury')) && existsSync(join(winBin, 'mercury')))
  const posixBin = join(setScratch, 'pbin')
  const posixRoots = {
    versionsDir: join(setScratch, 'pversions'),
    binDir: posixBin,
    shimPath: join(posixBin, 'mercury'),
    shimSetPaths: [join(posixBin, 'mercury')],
    isWindows: false,
  }
  const pOut = writeShim(posixRoots)
  check('LN: the POSIX set is the single sh member (unchanged single-launcher behavior)', pOut.set.members.length === 1 && pOut.set.complete)
  check('LN-15/16 (hermetic half): the facade delegates by ABSOLUTE versioned path — PATH shadowing cannot re-route the exec',
    !/exec (?!")/.test(facade.split('current.txt')[1] ?? '') && facade.includes('exec "$root/$ver/'))
  rmSync(setScratch, { recursive: true, force: true })
}

{
  console.log('\n── VP-01 · the cmd shim pointer read (first-line law) ──')
  const cmdShim = shimContent(true)
  check('VP-01: current.txt is read first-line-only (for /f; no functional set /p line)',
    cmdShim.includes('for /f "usebackq delims=" %%v in ("%MROOT%\\current.txt")') &&
      !cmdShim.split('\r\n').some(l => !l.trim().startsWith('rem') && l.includes('set /p')))
  check('VP-01: an empty pointer refuses plainly (exit 1, named remedy)', cmdShim.includes('if not defined MVER ('))
  check('VP-01: a pointer naming no installed version refuses BEFORE the tail chain', cmdShim.includes('if not exist "%MROOT%\\%MVER%\\mercury.cmd" (') && cmdShim.indexOf('if not exist "%MROOT%\\%MVER%\\mercury.cmd"') !== -1 && cmdShim.indexOf('if not exist "%MROOT%\\%MVER%\\mercury.cmd"') < cmdShim.indexOf('\r\n"%MROOT%\\%MVER%\\mercury.cmd"'))
  check('VP-01: the refusal never echoes pointer content into a parsed line', !cmdShim.split('\r\n').some(l => l.includes('echo') && l.includes('%MVER%')))
  const shShim = shimContent(false)
  check('VP-01 parity: the sh shim reads current.txt first-non-blank-line (IFS= read -r loop, no cat)',
    shShim.includes('while IFS= read -r line || [ -n "$line" ]; do') &&
      shShim.includes('if [ -n "$line" ]; then ver="$line"; break; fi\ndone < "$root/current.txt"') &&
      !shShim.includes('$(cat "$root/current.txt")'))
  check('VP-01 parity: the sh shim refuses an empty pointer plainly', shShim.includes('[ -z "$ver" ]'))
}

{
  console.log('\n── BM-31 · reconcileManagedShims (the runtime self-heal) ──')
  const bmScratch = mkdtempSync(join(tmpdir(), 'bm31-'))
  const bmBin = join(bmScratch, 'bin')
  const bmRoots = {
    versionsDir: join(bmScratch, 'versions'),
    binDir: bmBin,
    shimPath: join(bmBin, 'mercury.cmd'),
    shimSetPaths: [join(bmBin, 'mercury.cmd'), join(bmBin, 'mercury')],
    isWindows: true,
  }
  check('BM-31: no managed install ⇒ null, nothing written', reconcileManagedShims(bmRoots) === null && !existsSync(bmBin))
  const bmPayload = join(bmScratch, 'payload')
  makePayload(bmPayload, '9.9.3-beta.1')
  installPayload(bmRoots, bmPayload, '9.9.3-beta.1')
  switchCurrent(bmRoots, '9.9.3-beta.1')
  mkdirSync(bmBin, { recursive: true })
  writeFileSync(bmRoots.shimPath, shimContent(true))
  check('BM-31 fixture: facade absent before the heal (the updated-install field shape)', !existsSync(join(bmBin, 'mercury')))
  const healed = reconcileManagedShims(bmRoots)
  check('BM-31: the heal completes the member set (facade written, primary kept current)',
    healed !== null && healed.complete && existsSync(join(bmBin, 'mercury')) &&
    healed.members.some(m => m.state === 'written') && healed.members.some(m => m.state === 'current'))
  const healedAgain = reconcileManagedShims(bmRoots)
  check('BM-31: idempotent — a second heal writes nothing (both members current)',
    healedAgain !== null && healedAgain.complete && healedAgain.members.every(m => m.state === 'current'))
  writeFileSync(join(bmBin, 'mercury'), '#!/bin/sh\n# operator-owned launcher\n')
  const refusedHeal = reconcileManagedShims(bmRoots)
  check('BM-31: a foreign member refuses (never clobbered, set reports incomplete)',
    refusedHeal !== null && !refusedHeal.complete && readFileSync(join(bmBin, 'mercury'), 'utf8').includes('operator-owned'))
  rmSync(bmScratch, { recursive: true, force: true })
}

removeScratch(scratch)
console.log('')
if (failures === 0) {
  console.log('PASS prove-install-layout')
  process.exit(0)
}
console.log(`FAIL prove-install-layout (${failures})`)
process.exit(1)
