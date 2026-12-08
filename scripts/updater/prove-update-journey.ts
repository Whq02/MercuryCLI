#!/usr/bin/env bun
import { execFileSync, spawnSync } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { isAbsolute, join, relative, resolve } from 'node:path'
import { SIGNED_ARCHIVES_FIRST_VERSION } from '../../src/platform/update-channel/channelCore.js'
import { closedLoopbackPort, FLOOR, IS_WIN, hostAllowlist, hostAssetName, makeFixtures as mintFixtures, makePayload, spawnFixtureReleaseServer, type ReleaseFixtureSpec } from './journeyFixtures.js'

const ROOT = join(import.meta.dir, '..', '..')
const DIST = process.env.MERCURY_JOURNEY_DIST ?? join(ROOT, 'dist', 'mercury.mjs')
if (!existsSync(DIST)) {
  if (process.env.MERCURY_JOURNEY_DIST) {
    console.log(`  [FAIL] MERCURY_JOURNEY_DIST names a missing bundle: ${DIST}`)
    process.exit(1)
  }
  console.error('dist/mercury.mjs missing — run bun run build.ts before the proof')
  process.exit(1)
}

let failures = 0
const check = (name: string, cond: boolean, detail = ''): void => {
  console.log(`  [${cond ? 'PASS' : 'FAIL'}] ${name}${cond ? '' : ` — ${detail ? `${detail} — ` : ''}change checkForUpdate, performUpdate, performRollback or performInstall in src/platform/update-channel/updateService.ts so the mercury update or install command behaves as this label says`}`)
  if (!cond) failures++
}

const scratch = mkdtempSync(join(tmpdir(), 'updater journey '))
const home = join(scratch, 'home')
const configHome = join(home, '.mercury')
const versionsDir = join(scratch, 'versions')
const binDir = join(scratch, 'bin')
const fixturesRoot = join(scratch, 'fixtures')
const ghLog = join(scratch, 'gh-invocations.log')
for (const p of [home, configHome, versionsDir, binDir, fixturesRoot]) mkdirSync(p, { recursive: true })
const localAppData = join(home, 'AppData', 'Local')
const appData = join(home, 'AppData', 'Roaming')
const xdgConfigHome = join(home, '.config')
const scratchBase = resolve(scratch)
for (const p of [home, configHome, versionsDir, binDir, fixturesRoot, localAppData, appData, xdgConfigHome]) {
  const rel = relative(scratchBase, resolve(p))
  if (rel === '' || rel.startsWith('..') || isAbsolute(rel)) {
    console.log(`  [FAIL] SAFETY: path escapes scratch: ${p}`)
    process.exit(1)
  }
}
check('every layout and home root lies under scratch', true)

const SLUG = 'fixture-owner/fixture-private-repo'

const FAKE_GH = join(ROOT, 'scripts', 'updater', 'fake-gh.mjs')
const GH_CMD = JSON.stringify(['node', FAKE_GH])
const DEAD_API_BASE = `http://127.0.0.1:${await closedLoopbackPort()}`

const makeFixtures = (name: string, specs: ReleaseFixtureSpec[]): string => mintFixtures(fixturesRoot, name, specs)

function runCli(
  args: string[],
  opts: { fixtures: string; env?: Record<string, string>; dist?: string } ,
): { code: number; stdout: string; stderr: string } {
  const childEnv: Record<string, string> = {
    ...(IS_WIN ? (process.env as Record<string, string>) : {}),
    PATH: `${binDir}${IS_WIN ? ';' : ':'}${process.env.PATH ?? ''}`,
    HOME: home,
    USERPROFILE: home,
    LOCALAPPDATA: localAppData,
    APPDATA: appData,
    XDG_CONFIG_HOME: xdgConfigHome,
    MERCURY_CONFIG_DIR: configHome,
    MERCURY_LOCAL_PROBE_TARGETS: 'none',
    MERCURY_VERSIONS_DIR: versionsDir,
    MERCURY_UPDATE_CHANNEL_REPO: SLUG,
    MERCURY_UPDATE_API_BASE_URL: DEAD_API_BASE,
    MERCURY_GH_CMD: GH_CMD,
    GH_SHIM_FIXTURES: opts.fixtures,
    GH_SHIM_LOG: ghLog,
    CI: '1',
    TERM: 'dumb',
    ...(opts.env ?? {}),
  }
  delete childEnv.MERCURY_HOME
  delete childEnv.HOMEDRIVE
  delete childEnv.HOMEPATH
  const res = spawnSync('node', [opts.dist ?? DIST, ...args], {
    encoding: 'utf8',
    timeout: 180_000,
    env: childEnv,
  })
  return { code: res.status ?? -1, stdout: res.stdout ?? '', stderr: res.stderr ?? '' }
}

const currentPointer = (): string | null =>
  existsSync(join(versionsDir, 'current.txt')) ? readFileSync(join(versionsDir, 'current.txt'), 'utf8').trim() : null
const previousPointer = (): string | null =>
  existsSync(join(versionsDir, 'previous.txt')) ? readFileSync(join(versionsDir, 'previous.txt'), 'utf8').trim() : null

function seedInstalled(version: string): void {
  rmSync(versionsDir, { recursive: true, force: true })
  mkdirSync(versionsDir, { recursive: true })
  const dir = join(versionsDir, version)
  makePayload(dir, version)
  writeFileSync(join(versionsDir, 'current.txt'), version + '\n')
}

const V_OLD = '9.9.0-beta.1'
const V_NEW = '9.9.0-beta.2'
const V_BEFORE_OLD = '1.0.0-beta.1'
const V_BEFORE_NEW = '1.0.0-beta.2'
const stateMarker = join(configHome, 'user-state-marker.json')
writeFileSync(stateMarker, '{"survives":true}\n')
const stableShim = IS_WIN ? join(home, 'AppData', 'Local', 'Mercury', 'bin', 'mercury.cmd') : join(home, '.local', 'bin', 'mercury')

console.log('── §0 fixture provenance (UPD-07: one member-role authority) ──')
{
  const provenance = join(scratch, 'provenance-payload')
  makePayload(provenance, '9.9.0-beta.9')
  const built = readdirSync(provenance).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))
  const expected = hostAllowlist()
  check(
    'the default fixture payload carries EXACTLY the packager allowlist members',
    JSON.stringify(built) === JSON.stringify(expected),
    `built: ${built.join(',')} — expected: ${expected.join(',')}`,
  )
  const layout = (JSON.parse(readFileSync(join(provenance, 'manifest.json'), 'utf8')) as { releaseLayout?: { compatibility?: unknown[] } }).releaseLayout
  const declaredCompat = layout?.compatibility
  check('the floor declares no forwarder and the fixture layout declares no compatibility member', FLOOR.forwarder === 'none' && Array.isArray(declaredCompat) && declaredCompat.length === 0)
}

console.log('── §1 happy journey (update → current → rollback → forward) ──')
const happyFixtures = makeFixtures('happy', [{ version: V_OLD }, { version: V_NEW }])
seedInstalled(V_OLD)
{
  const r = runCli(['update', '--check'], { fixtures: happyFixtures })
  check('check reports the newer release', r.code === 0 && r.stdout.includes(`update available: v${V_NEW}`) && r.stdout.includes(V_OLD))
}
{
  const r = runCli(['update', '--allow-unsigned'], { fixtures: happyFixtures, env: { GH_TOKEN: 'ghp_FAKELEAKSECRET0000' } })
  check('update exits 0', r.code === 0, r.stdout + r.stderr)
  check('update reports from → to', r.stdout.includes(`updated: ${V_OLD} → ${V_NEW}`))
  check('pointer switched', currentPointer() === V_NEW)
  check('previous recorded + previous payload retained', previousPointer() === V_OLD && existsSync(join(versionsDir, V_OLD, 'mercury.mjs')))
  check('update delivered the full payload incl. the enter screen', existsSync(join(versionsDir, V_NEW, 'splash.mjs')))
  check('staging cleaned', !readFileSync(join(versionsDir, 'current.txt'), 'utf8').includes('.download') && !existsSync(join(versionsDir, `.download-${process.pid}`)))
  check('stable command written under the scratch home', existsSync(stableShim), stableShim)
  check('user state survives the update', existsSync(stateMarker))
  const all = r.stdout + r.stderr
  check('output never carries token material', !all.includes('FAKELEAKSECRET'))
}
{
  const r = runCli(['update', '--allow-unsigned'], { fixtures: happyFixtures })
  check('second update reports current (exit 0)', r.code === 0 && r.stdout.includes('Mercury is current'))
}
{
  const r = runCli(['update', '--rollback'], { fixtures: happyFixtures })
  check('rollback exits 0 + reports versions', r.code === 0 && r.stdout.includes(`rolled back: ${V_NEW} → ${V_OLD}`))
  check('pointer restored to the previous version', currentPointer() === V_OLD)
  check('newer version retained for diagnosis', existsSync(join(versionsDir, V_NEW, 'mercury.mjs')))
}
{
  const r = runCli(['update', '--allow-unsigned'], { fixtures: happyFixtures })
  check('forward again re-activates the newer version', r.code === 0 && currentPointer() === V_NEW)
  check('user state survives the whole journey', existsSync(stateMarker))
}

console.log('── §1b f08: a third update prunes the version behind the rollback target ──')
{
  const V_NEWER = '9.9.0-beta.3'
  const onDisk = (): string[] => readdirSync(versionsDir).filter(n => /^\d/.test(n)).sort()
  check('before: three versions would pile up — two are on disk and a third is coming', onDisk().join() === `${V_OLD},${V_NEW}` && currentPointer() === V_NEW && previousPointer() === V_OLD)
  const third = makeFixtures('third', [{ version: V_OLD }, { version: V_NEW }, { version: V_NEWER }])
  const r = runCli(['update', '--allow-unsigned'], { fixtures: third })
  check('the third update exits 0 and names the version it removed', r.code === 0 && r.stdout.includes(`updated: ${V_NEW} → ${V_NEWER}`) && r.stdout.includes(`removed older versions: ${V_OLD}`), r.stdout + r.stderr)
  check('only the current and the rollback target stay on disk', onDisk().join() === `${V_NEW},${V_NEWER}` && currentPointer() === V_NEWER && previousPointer() === V_NEW, onDisk().join())
  const status = runCli(['update', '--status'], { fixtures: third })
  check('status lists the two that stay', status.stdout.includes(`versions present:  ${V_NEWER}, ${V_NEW}`), status.stdout)
  const back = runCli(['update', '--rollback'], { fixtures: third })
  check('rollback still returns to the kept previous version', back.code === 0 && currentPointer() === V_NEW && existsSync(join(versionsDir, V_NEWER, 'mercury.mjs')), back.stdout + back.stderr)
  const again = runCli(['update', '--allow-unsigned'], { fixtures: third })
  check('forward again removes nothing (the two on disk are the current and the previous)', again.code === 0 && !again.stdout.includes('removed older versions') && onDisk().join() === `${V_NEW},${V_NEWER}`, again.stdout)
  runCli(['update', '--rollback'], { fixtures: third })
  const j = runCli(['update', '--allow-unsigned', '--json'], { fixtures: third })
  const parsed = JSON.parse(j.stdout) as { state?: string; pruned?: string[] }
  check('the JSON update record carries the pruned list', j.code === 0 && parsed.state === 'updated' && Array.isArray(parsed.pruned) && parsed.pruned.length === 0, j.stdout.slice(0, 200))
}

console.log('── §2 discovery filtering (drafts · the pre-release flag · the install\'s channel · foreign tags · no asset) ──')
seedInstalled(V_OLD)
{
  const f = makeFixtures('draft-only', [{ version: V_OLD }, { version: V_NEW, draft: true }])
  const r = runCli(['update', '--check'], { fixtures: f })
  check('a draft is never selected', r.code === 0 && r.stdout.includes('Mercury is current'))
}
{
  const f = makeFixtures('non-prerelease', [{ version: V_OLD }, { version: V_NEW, prerelease: false }])
  const r = runCli(['update', '--check'], { fixtures: f })
  check('a newer beta published without the pre-release flag is offered (exit 0)', r.code === 0 && r.stdout.includes(`update available: v${V_NEW}`), r.stdout + r.stderr)
}
{
  const V_RC = '9.9.0-rc.1'
  const V_FINAL = '9.9.0'
  const V_NEXT_RC = '9.9.1-rc.1'
  const V_NEXT = '9.9.1'
  seedInstalled(V_RC)
  const out = makeFixtures('rc-to-final', [{ version: V_RC }, { version: V_FINAL, prerelease: false }])
  const r1 = runCli(['update', '--check'], { fixtures: out })
  check('a release candidate is offered the full release published without the flag (FRC2W-S-02)', r1.code === 0 && r1.stdout.includes(`update available: v${V_FINAL}`) && r1.stdout.includes(V_RC), r1.stdout + r1.stderr)
  seedInstalled(V_FINAL)
  const candidateOnly = makeFixtures('final-under-candidate', [{ version: V_FINAL, prerelease: false }, { version: V_NEXT_RC }])
  const r2 = runCli(['update', '--check'], { fixtures: candidateOnly })
  check('a full-release install is current when the only newer tag is a release candidate (exit 0)', r2.code === 0 && r2.stdout.includes(`Mercury is current: ${V_FINAL}`), r2.stdout + r2.stderr)
  const r2b = runCli(['update', '--allow-unsigned'], { fixtures: candidateOnly })
  check('mercury update leaves a full-release install on its version under a release candidate', r2b.code === 0 && r2b.stdout.includes(`Mercury is current: ${V_FINAL}`) && currentPointer() === V_FINAL, r2b.stdout + r2b.stderr)
  const nextFinal = makeFixtures('final-to-next-final', [{ version: V_FINAL, prerelease: false }, { version: V_NEXT_RC }, { version: V_NEXT, prerelease: true }])
  const r3 = runCli(['update', '--check'], { fixtures: nextFinal })
  check('a full-release install is offered the next full release past its candidate, the flag on that tag notwithstanding', r3.code === 0 && r3.stdout.includes(`update available: v${V_NEXT}`), r3.stdout + r3.stderr)
  seedInstalled(V_OLD)
}
{
  const f = join(fixturesRoot, 'foreign-tags')
  mkdirSync(f, { recursive: true })
  writeFileSync(join(f, 'releases.json'), JSON.stringify([{ tag_name: 'bench-corpus-v1', draft: false, prerelease: true, assets: [] }]))
  const r = runCli(['update', '--check'], { fixtures: f })
  check('foreign tags ⇒ no releases (exit 0)', r.code === 0 && r.stdout.includes('no releases found'))
}
{
  const f = makeFixtures('no-platform-asset', [{ version: V_OLD }, { version: V_NEW, omitAsset: true }])
  const r = runCli(['update', '--check'], { fixtures: f })
  check('missing platform asset refused by name (exit 1)', r.code === 1 && (r.stderr + r.stdout).includes('has no mercury-v'))
}

console.log('── §3 checksum / layout / version / smoke refusals ──')
const refusalCases: Array<{ name: string; spec: ReleaseFixtureSpec; needle: string; env?: Record<string, string> }> = [
  { name: 'missing checksum entry', spec: { version: V_NEW, sums: 'missing-entry' }, needle: 'no entry for' },
  { name: 'duplicate checksum entry', spec: { version: V_NEW, sums: 'duplicate' }, needle: '2 times' },
  { name: 'malformed checksum manifest', spec: { version: V_NEW, sums: 'malformed' }, needle: 'malformed' },
  { name: 'checksum mismatch', spec: { version: V_NEW, sums: 'mismatch' }, needle: 'SHA-256 mismatch' },
  { name: 'embedded-version mismatch', spec: { version: V_NEW, payload: { manifestVersion: '0.0.1-beta.9' } }, needle: 'does not equal the selected release' },
  { name: 'unexpected archive layout', spec: { version: V_NEW, archiveRoot: 'payload' }, needle: 'unexpected archive layout' },
  { name: 'staged smoke failure', spec: { version: V_NEW, payload: { stagedFail: true } }, needle: 'staged smoke failed' },
  { name: 'interrupted download (sums never arrives)', spec: { version: V_NEW }, needle: 'absent', env: { GH_SHIM_SKIP_SUMS: '1' } },
]
for (const c of refusalCases) {
  seedInstalled(V_OLD)
  const f = makeFixtures(`refusal-${c.name.replace(/[^a-z0-9]+/gi, '-')}`, [{ version: V_OLD }, c.spec])
  const r = runCli(['update', '--allow-unsigned'], { fixtures: f, env: c.env })
  const all = r.stdout + r.stderr
  check(`${c.name}: exit 1 + named`, r.code === 1 && all.includes(c.needle), all.slice(0, 200))
  check(`${c.name}: active install untouched`, currentPointer() === V_OLD && !existsSync(join(versionsDir, V_NEW)))
  check(`${c.name}: staging cleaned`, !existsSync(join(versionsDir)) || !readFileSync(join(versionsDir, 'current.txt'), 'utf8').includes('.download'))
}

console.log('── §3b signatures refuse before staging; unsigned needs its explicit exception ──')
{
  const { verifyPayloadDir } = await import('../../src/platform/update-channel/artifactVerify.js')
  for (const verdict of ['unsigned', 'unrecognized-key', 'malformed', 'tampered'] as const) {
    const payload = verdict === 'tampered' ? { tampered: true } : verdict === 'unsigned' ? {} : { signing: verdict }
    const f = makeFixtures(`signature-${verdict}`, [{ version: V_OLD }, { version: V_NEW, payload }])
    const stagedPayload = join(f, 'stage', `v${V_NEW}`, 'mercury')
    check(`${verdict}: real payload verifier returns the fixture verdict`, verifyPayloadDir(stagedPayload, { depth: 'deep' }).verdict.state === verdict)
    if (verdict === 'unrecognized-key') {
      const manifest = JSON.parse(readFileSync(join(stagedPayload, 'manifest.json'), 'utf8'))
      const key = { keyId: manifest.signing.keyId, publicKeySpkiB64: manifest.signing.publicKeySpkiB64, label: 'ephemeral fixture' }
      const trusted = verifyPayloadDir(stagedPayload, { depth: 'deep', roster: [key] }).verdict
      const { signatureRefusal } = await import('../../src/platform/update-channel/updateService.js')
      check('the unknown-key fixture is valid under its ephemeral roster, not a corrupt signature', trusted.state === 'signed')
      check('a signed payload passes the actual update/install policy without any exception', signatureRefusal(trusted, false) === null && signatureRefusal(trusted, true) === null)
    }
    const eras = [
      { name: 'from the first signed archive on', from: V_OLD, to: V_NEW, fixtures: f, signatureDue: true },
      { name: `before v${SIGNED_ARCHIVES_FIRST_VERSION}`, from: V_BEFORE_OLD, to: V_BEFORE_NEW, fixtures: makeFixtures(`signature-${verdict}-before`, [{ version: V_BEFORE_OLD }, { version: V_BEFORE_NEW, payload }]), signatureDue: false },
    ]
    for (const era of eras) for (const allowUnsigned of [false, true]) {
      seedInstalled(era.from)
      writeFileSync(join(versionsDir, 'previous.txt'), '8.8.0-beta.1\n')
      const oldBundle = readFileSync(join(versionsDir, era.from, 'mercury.mjs'))
      const oldShim = existsSync(stableShim) ? readFileSync(stableShim) : null
      const r = runCli(['update', ...(allowUnsigned ? ['--allow-unsigned'] : [])], { fixtures: era.fixtures })
      const all = r.stdout + r.stderr
      const receipt = JSON.parse(readFileSync(join(versionsDir, 'last-update.json'), 'utf8'))
      const accepted = verdict === 'unsigned' && allowUnsigned
      const unvouched = era.signatureDue && !allowUnsigned
      const label = `${verdict}, ${era.name}, exception ${allowUnsigned}`
      if (accepted) {
        check(`${label}: activates and names the explicit exception on the result`, r.code === 0 && currentPointer() === era.to && r.stdout.includes('signature: unsigned (accepted by explicit --allow-unsigned)'), all)
        check(`${label}: receipt records verdict and exception`, receipt.schema === 1 && receipt.outcome === 'updated' && receipt.stage === 'complete' && receipt.signature === 'unsigned' && receipt.allowUnsigned === true && receipt.unsignedOverride === true)
      } else {
        if (unvouched) check(`${label}: refuses at archive-signature, before the archive is opened, with the roster and Security remedy`, r.code === 1 && all.includes(`refused at archive-signature: release v${era.to} carries no ${hostAssetName(era.to)}.sig`) && all.includes('compiled-in trusted roster') && all.includes('Security tab'), all)
        else check(`${label}: refuses at verify with verdict, roster and Security remedy`, r.code === 1 && all.includes(`refused at verify: signature verdict ${verdict}`) && all.includes('compiled-in trusted roster') && all.includes('Security tab'), all)
        check(`${label}: active payload and both pointers are unchanged`, currentPointer() === era.from && previousPointer() === '8.8.0-beta.1' && readFileSync(join(versionsDir, era.from, 'mercury.mjs')).equals(oldBundle))
        check(`${label}: no staging or activation happened`, !existsSync(join(versionsDir, era.to)) && !/^(staging|activating|complete)(:|$)/m.test(r.stderr) && !readdirSync(versionsDir).some(name => name.startsWith('.download-')))
        check(`${label}: active launcher is untouched`, oldShim === null ? !existsSync(stableShim) : existsSync(stableShim) && readFileSync(stableShim).equals(oldShim))
        if (unvouched) check(`${label}: receipt records the refusal at archive-signature and claims neither a payload verdict nor an exception`, receipt.schema === 1 && receipt.outcome === 'refused' && receipt.stage === 'archive-signature' && receipt.signature === undefined && receipt.allowUnsigned === false && receipt.reason.includes(`${hostAssetName(era.to)}.sig`))
        else check(`${label}: receipt records refused verdict without claiming an exception`, receipt.schema === 1 && receipt.outcome === 'refused' && receipt.stage === 'verify' && receipt.signature === verdict && receipt.allowUnsigned === allowUnsigned && receipt.unsignedOverride === false && receipt.reason.includes(verdict))
      }
      check(`${label}: user state is preserved`, readFileSync(stateMarker, 'utf8') === '{"survives":true}\n')
    }
  }
}

console.log('── §3c install uses the same signature gate and exception ──')
{
  const installVersion = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')).version as string
  for (const verdict of ['unsigned', 'unrecognized-key', 'malformed', 'tampered'] as const) {
    const dir = join(scratch, `install-${verdict}`)
    makePayload(dir, installVersion, { bundlePath: DIST, ...(verdict === 'tampered' ? { tampered: true } : verdict === 'unsigned' ? {} : { signing: verdict }) })
    for (const allowUnsigned of [false, true]) {
      seedInstalled(V_OLD)
      writeFileSync(join(versionsDir, 'previous.txt'), '8.8.0-beta.1\n')
      const oldBundle = readFileSync(join(versionsDir, V_OLD, 'mercury.mjs'))
      const oldShim = existsSync(stableShim) ? readFileSync(stableShim) : null
      const r = runCli(['install', ...(allowUnsigned ? ['--allow-unsigned'] : [])], { fixtures: happyFixtures, dist: join(dir, 'mercury.mjs') })
      const all = r.stdout + r.stderr
      const receiptPath = join(versionsDir, 'last-install.json')
      const receipt = existsSync(receiptPath) ? JSON.parse(readFileSync(receiptPath, 'utf8')) : {}
      const label = `install ${verdict}, exception ${allowUnsigned}`
      if (verdict === 'unsigned' && allowUnsigned) {
        check(`${label}: activates and names the explicit exception`, r.code === 0 && currentPointer() === installVersion && r.stdout.includes('signature: unsigned (accepted by explicit --allow-unsigned)'), all)
        check(`${label}: receipt records verdict and exception`, receipt.schema === 1 && receipt.operation === 'install' && receipt.outcome === 'installed' && receipt.signature === 'unsigned' && receipt.allowUnsigned === true && receipt.unsignedOverride === true)
      } else {
        check(`${label}: refuses at verify with the named verdict and recovery`, r.code === 1 && all.includes(`refused at verify: signature verdict ${verdict}`) && all.includes('compiled-in trusted roster') && all.includes('Security tab'), all)
        check(`${label}: active payload and pointers are unchanged`, currentPointer() === V_OLD && previousPointer() === '8.8.0-beta.1' && readFileSync(join(versionsDir, V_OLD, 'mercury.mjs')).equals(oldBundle))
        check(`${label}: no version was staged or activated`, !existsSync(join(versionsDir, installVersion)) && !/^(staging|activating|complete)(:|$)/m.test(r.stderr))
        check(`${label}: active launcher is untouched`, oldShim === null ? !existsSync(stableShim) : existsSync(stableShim) && readFileSync(stableShim).equals(oldShim))
        check(`${label}: refusal receipt is exact`, receipt.schema === 1 && receipt.operation === 'install' && receipt.outcome === 'refused' && receipt.stage === 'verify' && receipt.signature === verdict && receipt.allowUnsigned === allowUnsigned && receipt.unsignedOverride === false)
      }
    }
  }
}

console.log('── §3d install smokes the archive it runs from before it promotes a copy ──')
{
  seedInstalled(V_OLD)
  const dir = join(scratch, 'install-smoke-fails')
  makePayload(dir, '9.9.0-beta.7', { bundlePath: DIST })
  const r = runCli(['install', '--allow-unsigned'], { fixtures: happyFixtures, dist: join(dir, 'mercury.mjs') })
  const all = r.stdout + r.stderr
  check('an archive that fails its smoke is refused with no version folder promoted', r.code === 1 && all.includes('smoke') && !existsSync(join(versionsDir, '9.9.0-beta.7')) && currentPointer() === V_OLD, all.slice(0, 300))
}

console.log('── §3e a crashed update\'s download is swept before the next one downloads ──')
{
  seedInstalled(V_OLD)
  const crashed = join(versionsDir, '.download-999999999')
  mkdirSync(crashed, { recursive: true })
  writeFileSync(join(crashed, 'partial'), 'bytes a crashed download left\n')
  const f = makeFixtures('sweep-before-download', [{ version: V_OLD }, { version: V_NEW }])
  const r = runCli(['update', '--allow-unsigned'], { fixtures: f, env: { GH_SHIM_SKIP_SUMS: '1' } })
  check('the dead download is gone even though this update is refused at download', r.code === 1 && !existsSync(crashed), (r.stdout + r.stderr).slice(0, 300))
}

console.log('── §4 post-switch smoke failure ⇒ automatic restore ──')
{
  seedInstalled(V_OLD)
  writeFileSync(join(versionsDir, 'previous.txt'), '8.8.0-beta.1\n')
  const f = makeFixtures('post-switch-fail', [{ version: V_OLD }, { version: V_NEW, payload: { postSwitchFail: true } }])
  const r = runCli(['update', '--allow-unsigned'], { fixtures: f })
  const all = r.stdout + r.stderr
  check('post-switch failure exits 1 + says restored', r.code === 1 && all.includes('previous version was restored'), all.slice(0, 300))
  check('pointer automatically restored', currentPointer() === V_OLD)
  check('the restore puts back the rollback target the install named before, not the restored version itself', previousPointer() === '8.8.0-beta.1', String(previousPointer()))
}

console.log('── §5 access unavailable · concurrent lock · rollback refusals ──')
{
  seedInstalled(V_OLD)
  const privateChannel = await spawnFixtureReleaseServer({ fixtures: happyFixtures, visibility: 'private' })
  const r = runCli(['update', '--check'], { fixtures: happyFixtures, env: { GH_SHIM_AUTH: 'fail', MERCURY_UPDATE_API_BASE_URL: privateChannel.url } })
  await privateChannel.close()
  const all = r.stdout + r.stderr
  check('signed-out gh + a private channel ⇒ exit 1 + the not-visible words with the sign-in remedy', r.code === 1 && all.includes('not visible') && all.includes('gh auth login'), all.slice(0, 300))
}
{
  seedInstalled(V_OLD)
  const r = runCli(['update', '--check'], { fixtures: happyFixtures, env: { GH_SHIM_REPO_ACCESS: 'deny' } })
  const all = r.stdout + r.stderr
  check('no repo access ⇒ exit 1 + collaborator remedy', r.code === 1 && all.includes('collaborator'))
}
{
  seedInstalled(V_OLD)
  mkdirSync(join(versionsDir, '.update.lock'), { recursive: true })
  writeFileSync(join(versionsDir, '.update.lock', 'pid'), String(process.pid))
  const r = runCli(['update', '--allow-unsigned'], { fixtures: happyFixtures })
  const all = r.stdout + r.stderr
  check('concurrent update refused (live lock)', r.code === 1 && all.includes('already running'))
  check('lock survives the refusal', existsSync(join(versionsDir, '.update.lock')))
  const back = runCli(['update', '--rollback'], { fixtures: happyFixtures })
  check('a rollback during a running update is refused by the lock before it judges the pointers', back.code === 1 && (back.stdout + back.stderr).includes('already running'), (back.stdout + back.stderr).slice(0, 300))
  rmSync(join(versionsDir, '.update.lock'), { recursive: true, force: true })
}
{
  seedInstalled(V_OLD)
  const r = runCli(['update', '--rollback'], { fixtures: happyFixtures })
  const all = r.stdout + r.stderr
  check('rollback without a previous version refused honestly', r.code === 1 && all.includes('no previous installed version'))
}
{
  seedInstalled(V_OLD)
  writeFileSync(join(versionsDir, 'previous.txt'), '9.8.0-beta.1\n')
  const r = runCli(['update', '--rollback'], { fixtures: happyFixtures })
  const all = r.stdout + r.stderr
  check('rollback to a damaged previous refused', r.code === 1 && all.includes('no longer intact'))
  check('active version unchanged after refusal', currentPointer() === V_OLD)
}

console.log('── §7 accepted payload shapes — every accepted manifest shape UPDATES ──')
{
  seedInstalled(V_OLD)
  const f = makeFixtures('schema2-single', [{ version: V_OLD }, { version: V_NEW, payload: { shape: 'schema2-single' } }])
  const r = runCli(['update', '--allow-unsigned'], { fixtures: f })
  check('the schema-2 declared-bundle shape updates', r.code === 0 && currentPointer() === V_NEW, (r.stdout + r.stderr).slice(0, 300))
  const rerun = runCli(['update', '--allow-unsigned'], { fixtures: f })
  check('rerun after the schema-2 update is an honest current (whole-payload identity)', rerun.code === 0 && rerun.stdout.includes('Mercury is current'))
}

console.log('── §8 interruption matrix — recovery without hand-cleaning (UPD-08) ──')
{
  seedInstalled(V_OLD)
  const f = makeFixtures('interrupt-promote', [{ version: V_OLD }, { version: V_NEW }])
  const r = runCli(['update', '--allow-unsigned'], { fixtures: f, env: { MERCURY_UPDATE_FAULT: 'promote-rename' } })
  const all = r.stdout + r.stderr
  check('injected promote failure refuses at staging', r.code === 1 && all.includes('refused at staging'), all.slice(0, 300))
  check('promote failure: active pointer untouched, no new version dir', currentPointer() === V_OLD && !existsSync(join(versionsDir, V_NEW)))
  check('promote failure names retry as appropriate', all.includes('retry is appropriate'))
  const r2 = runCli(['update', '--allow-unsigned'], { fixtures: f })
  check('ordinary rerun after the interruption succeeds (no hand-cleaning)', r2.code === 0 && currentPointer() === V_NEW, (r2.stdout + r2.stderr).slice(0, 300))
  check('user state survives the interrupted-then-recovered journey', existsSync(stateMarker))
}
{
  seedInstalled(V_OLD)
  writeFileSync(join(versionsDir, 'previous.txt'), '8.8.0-beta.1\n')
  const f = makeFixtures('interrupt-pointer', [{ version: V_OLD }, { version: V_NEW }])
  const r = runCli(['update', '--allow-unsigned'], { fixtures: f, env: { MERCURY_UPDATE_FAULT: 'pointer-write-current' } })
  const all = r.stdout + r.stderr
  check('injected pointer-write failure refuses at pointer', r.code === 1 && all.includes('refused at pointer'), all.slice(0, 300))
  check('current pointer UNCHANGED through the pointer-stage failure', currentPointer() === V_OLD)
  check('previous pointer UNCHANGED through the pointer-stage failure', previousPointer() === '8.8.0-beta.1', String(previousPointer()))
  const r2 = runCli(['update', '--allow-unsigned'], { fixtures: f })
  check('rerun after the pointer failure completes', r2.code === 0 && currentPointer() === V_NEW)
}
if (!IS_WIN) {
  seedInstalled(V_OLD)
  const f = makeFixtures('unreadable-pointer', [{ version: V_OLD }, { version: V_NEW }])
  chmodSync(join(versionsDir, 'current.txt'), 0o000)
  const r = runCli(['update', '--allow-unsigned'], { fixtures: f })
  const all = r.stdout + r.stderr
  check('unreadable pointer: update refuses by name, changes nothing', r.code === 1 && all.includes('pointer is unreadable'), all.slice(0, 300))
  chmodSync(join(versionsDir, 'current.txt'), 0o644)
  const status = runCli(['update', '--status'], { fixtures: f, env: { MERCURY_UPDATE_FAULT: 'pointer-read' } })
  const statusAll = status.stdout + status.stderr
  check(
    '--status NAMES the unreadable pointer state (and exits 1, agreeing with --check)',
    status.code === 1 && statusAll.includes('pointer file unreadable'),
    `code=${status.code} ${statusAll.slice(0, 300)}`,
  )
}

console.log('── §9 the update receipt — stage + outcome recorded beside the versions ──')
{
  seedInstalled(V_OLD)
  const f = makeFixtures('receipt', [{ version: V_OLD }, { version: V_NEW }])
  const fail = runCli(['update', '--allow-unsigned'], { fixtures: f, env: { MERCURY_UPDATE_FAULT: 'promote-rename' } })
  const receiptPath = join(versionsDir, 'last-update.json')
  check('a refused transaction writes the receipt', existsSync(receiptPath))
  const refusedReceipt = JSON.parse(readFileSync(receiptPath, 'utf8')) as { outcome?: string; stage?: string; txn?: string }
  check('the receipt records outcome + stage + txn', refusedReceipt.outcome === 'refused' && refusedReceipt.stage === 'staging' && !!refusedReceipt.txn)
  check('the refusal PRINTS the receipt path', (fail.stdout + fail.stderr).includes('receipt:'))
  const ok = runCli(['update', '--allow-unsigned'], { fixtures: f })
  const okReceipt = JSON.parse(readFileSync(receiptPath, 'utf8')) as { outcome?: string; stage?: string; from?: string; to?: string }
  check('the completed update overwrites the receipt (complete, from → to)', ok.code === 0 && okReceipt.outcome === 'updated' && okReceipt.stage === 'complete' && okReceipt.from === V_OLD && okReceipt.to === V_NEW)
  check('the receipt never appears in the version census', !runCli(['update', '--status'], { fixtures: f }).stdout.includes('last-update'))
}

console.log('── §6 gh invocation audit ──')
{
  const log = readFileSync(ghLog, 'utf8')
  const lines = log.split('\n').filter(Boolean)
  check('every gh call is auth/api/release only', lines.every(l => /^gh (auth status|api repos\/|release download )/.test(l)), lines.find(l => !/^gh (auth status|api repos\/|release download )/.test(l)) ?? '')
  const apiCalls = lines.filter(l => l.startsWith('gh api'))
  check('every api call targets the configured private slug', apiCalls.every(l => l.includes(SLUG)))
  const downloads = lines.filter(l => l.startsWith('gh release download'))
  check('every download names the configured repo', downloads.length > 0 && downloads.every(l => l.includes(`--repo ${SLUG}`)))
  check('gh is never asked for a token', !log.includes('auth token'))
}

rmSync(scratch, { recursive: true, force: true })
console.log('')
if (failures === 0) {
  console.log('PASS prove-update-journey')
  process.exit(0)
}
console.log(`FAIL prove-update-journey (${failures})`)
process.exit(1)
