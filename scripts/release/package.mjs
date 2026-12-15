#!/usr/bin/env node
import { extractReleaseTar, packReleaseTar } from './releaseTar.mjs'
import { execFileSync, execSync, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync, chmodSync, readdirSync, statSync, utimesSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { cmdLauncher, installingDoc, parseEnginesNode, posixLauncher, ps1Launcher, readmeFirst, updatingDoc } from './launcherTemplates.mjs'
import { bundledVendorPacks, checkBundledVendorPacks, checkJsonQueryPack, cliChunksOf, nativeLauncherFor, PORTABLE_POWERSHELL, readCompatFloor, releaseLayoutSection, topAllowlist, unsignedArchiveName } from './payloadContract.mjs'
import { checkReleaseDocuments, LICENCE_DOCUMENTS } from './releaseDocuments.mjs'
import { preparedLauncher } from './windowsLauncher.mjs'
import { expandArchive, POWERSHELLS, startsPowerShell, zipFolder } from './windowsZip.mjs'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..')
const fail = (msg) => {
  console.error(`✗ ${msg}`)
  process.exit(1)
}
const stageNotices = (destDir) => {
  const noticesSrc = join(ROOT, 'THIRD_PARTY_NOTICES.md')
  if (!existsSync(noticesSrc)) fail('THIRD_PARTY_NOTICES.md missing — run bun run scripts/distribution/generate-third-party-notices.ts')
  const text = readFileSync(noticesSrc, 'utf8')
  writeFileSync(join(destDir, 'NOTICES.md'), text)
  return text
}
const argStageNotices = process.argv.indexOf('--stage-notices')
if (argStageNotices !== -1) {
  const dest = process.argv[argStageNotices + 1]
  if (!dest) fail('--stage-notices requires a destination directory')
  mkdirSync(dest, { recursive: true })
  stageNotices(dest)
  process.exit(0)
}
const argTarget = process.argv.indexOf('--target')
const TARGET = argTarget !== -1 ? process.argv[argTarget + 1] : null
const KNOWN = ['linux-x64', 'linux-arm64', 'macos-arm64', 'macos-x64', 'windows-x64', 'windows-arm64']
if (!TARGET || !KNOWN.includes(TARGET)) {
  console.error(`package.mjs: --target must be one of ${KNOWN.join(', ')}`)
  process.exit(2)
}
const IS_WIN = TARGET.startsWith('windows-')
const ASSEMBLE_ONLY = process.argv.includes('--assemble-only')
if (ASSEMBLE_ONLY && (!IS_WIN || process.platform === 'win32')) {
  throw new Error('--assemble-only is for cross-packaging Windows archives; native packaging always runs the friend-path smoke')
}
const PKG = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'))
const VERSION = PKG.version
const NODE_POLICY = parseEnginesNode(PKG.engines?.node)

const ok = (msg) => console.log(`  · ${msg}`)

const dist = join(ROOT, 'dist')
const verifierForNames = join(dist, 'verify-artifact.mjs')
if (!existsSync(verifierForNames)) fail('dist/verify-artifact.mjs missing — run bun run build.ts (the build produces the shipped verifier)')
const { archiveBaseNameFor } = await import(pathToFileURL(verifierForNames).href)
const NAME = archiveBaseNameFor(VERSION, TARGET)
if (!existsSync(join(dist, 'mercury.mjs'))) fail('dist/mercury.mjs missing — run bun run build.ts first')
if (!existsSync(join(dist, 'manifest.json'))) fail('dist/manifest.json missing')
const manifest = JSON.parse(readFileSync(join(dist, 'manifest.json'), 'utf8'))
const degraded = Array.isArray(manifest.degraded) ? manifest.degraded : []
const PUBLISHABLE_DEGRADATIONS = new Set(['voice-input', 'desktop-driver'])
const ALLOW_DEGRADED = process.argv.includes('--allow-degraded')
for (const pack of bundledVendorPacks(TARGET)) {
  if (degraded.includes(pack.degradation) && !ALLOW_DEGRADED) {
    if (pack.prepare !== undefined) fail(`dist ships without the ${pack.name} pack (degraded: ${pack.degradation}) — the ${TARGET} archive carries ${pack.carries}: ${pack.prepare}, then rebuild, or pass --allow-degraded deliberately`)
    fail(`dist ships without the ${pack.name} pack (degraded: ${pack.degradation}) — the ${TARGET} archive carries the bundled shell engine, so a box with no bash runs the Bash tool through it: bun run scripts/vendor/build-brush.ts --target ${TARGET}, then rebuild, or pass --allow-degraded deliberately`)
  }
}
const blocking = degraded.filter(d => !PUBLISHABLE_DEGRADATIONS.has(d))
if (blocking.length > 0 && !ALLOW_DEGRADED) {
  fail(`dist manifest is DEGRADED (${blocking.join(', ')}) — run the scripts/vendor/fetch-*.ts commands and rebuild, or pass --allow-degraded deliberately`)
}
if (degraded.includes('voice-input')) ok('the voice capture pack is absent from this build — the archive ships without voice input (degraded: voice-input, publishable)')
if (degraded.includes('on-device-transcriber')) fail('the archive requires the on-device transcriber pack — build-native.ts --pack whisper must succeed for this target, then rebuild')
if (degraded.includes('desktop-driver')) ok('the desktop driver pack is absent from this build — the archive ships without computer use (degraded: desktop-driver, publishable)')
const rgDirs = existsSync(join(dist, 'vendor', 'ripgrep')) ? readdirSync(join(dist, 'vendor', 'ripgrep')) : []
if (rgDirs.length === 0) fail('dist/vendor/ripgrep missing — the build must vendor the platform rg')
const TARGET_NODE_PACK = { 'linux-x64': 'linux-x64', 'linux-arm64': 'linux-arm64', 'macos-arm64': 'darwin-arm64', 'macos-x64': 'darwin-x64', 'windows-x64': 'win-x64', 'windows-arm64': 'win-arm64' }[TARGET]
if (manifest.target && typeof manifest.target === 'object' && manifest.target.release !== TARGET) {
  const builtFor = manifest.target.release ?? `${manifest.target.platform}/${manifest.target.arch} (no release archive exists for it)`
  fail(`dist was built for ${builtFor} but --target is ${TARGET} — build for the target: bun run build.ts --target ${TARGET}`)
}
const runtime = manifest.runtime && manifest.runtime.vendored === true ? manifest.runtime : null
if (runtime) {
  if (runtime.platform !== TARGET_NODE_PACK) fail(`dist carries a ${runtime.platform} Node runtime but --target ${TARGET} ships ${TARGET_NODE_PACK} — build for the target: bun run build.ts --target ${TARGET}`)
  const runtimeBinary = join(dist, ...runtime.path.split('/'), ...runtime.binary.split('/'))
  if (!existsSync(runtimeBinary)) fail(`dist manifest declares the vendored runtime at ${runtime.path}/${runtime.binary} but the file is missing — rebuild`)
}
const pythonRuntime = manifest.pythonRuntime && manifest.pythonRuntime.vendored === true ? manifest.pythonRuntime : null
if (pythonRuntime) {
  if (pythonRuntime.platform !== TARGET_NODE_PACK) fail(`dist carries a ${pythonRuntime.platform} Python runtime but --target ${TARGET} ships ${TARGET_NODE_PACK} — build for the target: bun run build.ts --target ${TARGET}`)
  const pythonBinary = join(dist, ...pythonRuntime.path.split('/'), ...pythonRuntime.binary.split('/'))
  if (!existsSync(pythonBinary)) fail(`dist manifest declares the vendored python at ${pythonRuntime.path}/${pythonRuntime.binary} but the file is missing — rebuild`)
}
ok(`packaging ${NAME} (rg: ${rgDirs.join(', ')}; runtime: ${runtime ? `node ${runtime.version} ${runtime.platform}` : 'NONE (degraded — the launchers fall back to MERCURY_NODE or a PATH node)'}; python: ${pythonRuntime ? `${pythonRuntime.version} ${pythonRuntime.platform}` : 'NONE (degraded — the Python debugger runs on a PATH python3)'})`)

const stage = mkdtempSync(join(tmpdir(), 'mercury-pkg-'))
const pkgDir = join(stage, 'mercury')
mkdirSync(pkgDir, { recursive: true })
cpSync(join(dist, 'mercury.mjs'), join(pkgDir, 'mercury.mjs'))
const CLI_CHUNKS = cliChunksOf(manifest)
for (const chunk of CLI_CHUNKS) {
  const built = join(dist, chunk.file)
  if (!existsSync(built)) fail(`dist/${chunk.file} missing — dist/manifest.json names it as a chunk of mercury.mjs; run bun run build.ts first`)
  if (createHash('sha256').update(readFileSync(built)).digest('hex') !== chunk.sha256) fail(`dist/${chunk.file} is not the file dist/manifest.json records — run bun run build.ts first`)
  cpSync(built, join(pkgDir, chunk.file))
}
for (const sibling of ['crew-board.mjs', 'shell-parent-guard.mjs', ...(IS_WIN ? ['session-job.mjs'] : []), 'local-engine.mjs']) {
  if (!existsSync(join(dist, sibling))) fail(`dist/${sibling} missing — run bun run build.ts first`)
  cpSync(join(dist, sibling), join(pkgDir, sibling))
}
cpSync(join(dist, 'manifest.json'), join(pkgDir, 'manifest.json'))
cpSync(join(dist, 'vendor'), join(pkgDir, 'vendor'), { recursive: true })
const EARLIEST_ZIP_DATE = new Date(1980, 0, 1)
for (const entry of readdirSync(join(pkgDir, 'vendor'), { recursive: true, withFileTypes: true })) {
  const file = join(entry.parentPath, entry.name)
  if (entry.isFile() && statSync(file).mtime < EARLIEST_ZIP_DATE) utimesSync(file, EARLIEST_ZIP_DATE, EARLIEST_ZIP_DATE)
}
if (!ALLOW_DEGRADED) {
  const query = checkJsonQueryPack(pkgDir)
  if (!query.ok) fail(`the JSON query pack: ${query.findings.join('; ')} — run bun scripts/vendor/fetch-json-query.ts, then rebuild`)
  ok(`bundled jq-wasm ${query.version} at ${query.dir}, its bytes and licences matching the lock`)
  const bundled = checkBundledVendorPacks(pkgDir, TARGET)
  if (!bundled.ok) fail(`the ${TARGET} archive is missing or has an invalid required pack: ${bundled.findings.join('; ')} — rebuild the named pack with build-native.ts --pack whisper, build-bash.ts, fetch-bash-win.ts or build-brush.ts --target ${TARGET}, then rebuild the payload`)
  for (const pack of bundled.packs) ok(`bundled ${pack.name} ${pack.version} rides the archive at ${pack.dir}: ${pack.binary}, its record and its licence files, the binary's digest matching the record${pack.tree === true ? ', and every file of the folder matching the tree digest its record carries' : ''}`)
}

const FLOOR = readCompatFloor()

const splashSrc = join(dist, 'splash.mjs')
const splashCoreSrc = join(dist, 'splash-core.mjs')
if (!existsSync(splashSrc)) fail('dist/splash.mjs missing — run bun run build.ts (the enter screen must ship)')
if (!existsSync(splashCoreSrc)) fail('dist/splash-core.mjs missing — run bun run build.ts (the splash ships as a pair)')
for (const f of [splashSrc, splashCoreSrc]) {
  try {
    execFileSync('node', ['--check', f], { stdio: 'pipe' })
  } catch (e) {
    fail(`splash pair failed node --check (${f}): ${e.stderr?.toString().slice(0, 200) ?? e.message}`)
  }
}
cpSync(splashSrc, join(pkgDir, 'splash.mjs'))
cpSync(splashCoreSrc, join(pkgDir, 'splash-core.mjs'))

const verifierSrc = join(dist, 'verify-artifact.mjs')
if (!existsSync(verifierSrc)) fail('dist/verify-artifact.mjs missing — run bun run build.ts (the build produces the shipped verifier)')
try {
  execFileSync('node', ['--check', verifierSrc], { stdio: 'pipe' })
} catch (e) {
  fail(`verify-artifact.mjs failed node --check: ${e.stderr?.toString().slice(0, 200) ?? e.message}`)
}
cpSync(verifierSrc, join(pkgDir, 'verify-artifact.mjs'))

const CMD_LAUNCHER = cmdLauncher(NODE_POLICY)

const PS1_LAUNCHER = ps1Launcher(NODE_POLICY)

const INSTALL_SH = `#!/bin/sh
# Optional convenience: runs \`mercury install\` (the user-local installer).
dir=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
exec "$dir/mercury" install "$@"
`

const INSTALL_PS1 = `# Optional convenience: runs \`mercury install\` (the user-local installer).
$dir = Split-Path -Parent $MyInvocation.MyCommand.Path
& (Join-Path $dir 'mercury.cmd') install @args
exit $LASTEXITCODE
`

const README_FIRST = readmeFirst(NODE_POLICY, VERSION, TARGET)
const INSTALLING_MD = installingDoc(NODE_POLICY, VERSION)
const UPDATING_MD = updatingDoc(NODE_POLICY, VERSION)

const { releaseNotesFor } = await import('./notesFromChangelog.mjs')
const RELEASE_NOTES = releaseNotesFor(VERSION, ROOT)
if (!RELEASE_NOTES) fail(`docs/releases/${VERSION}.md carries no ## What changed section — author the release notes there before packaging`)

const NOTICES = stageNotices(pkgDir)
{
  const inventory = join(dist, 'bundled-packages.json')
  if (!existsSync(inventory)) fail('dist/bundled-packages.json missing — bun run build.ts writes the module list of the bundles there')
  const unnamed = JSON.parse(readFileSync(inventory, 'utf8')).packages.filter(pkg => !NOTICES.includes(`- **${pkg.name}** ${pkg.version}`))
  if (unnamed.length > 0) fail(`NOTICES.md does not name ${unnamed.map(pkg => `${pkg.name}@${pkg.version}`).join(', ')}, which the bundles carry — run bun scripts/distribution/generate-third-party-notices.ts after the build`)
}
cpSync(preparedLauncher(ROOT, TARGET), join(pkgDir, nativeLauncherFor(TARGET)))
if (TARGET.startsWith('macos-')) writeFileSync(join(pkgDir, 'mercury'), posixLauncher(NODE_POLICY))
if (IS_WIN) {
  writeFileSync(join(pkgDir, 'mercury.cmd'), CMD_LAUNCHER)
  writeFileSync(join(pkgDir, PORTABLE_POWERSHELL), PS1_LAUNCHER)
  writeFileSync(join(pkgDir, 'install.ps1'), INSTALL_PS1)
} else {
  chmodSync(join(pkgDir, 'mercury'), 0o755)
  writeFileSync(join(pkgDir, 'install.sh'), INSTALL_SH)
  chmodSync(join(pkgDir, 'install.sh'), 0o755)
}
writeFileSync(join(pkgDir, 'README-FIRST.md'), README_FIRST)
writeFileSync(join(pkgDir, 'INSTALLING.md'), INSTALLING_MD)
writeFileSync(join(pkgDir, 'UPDATING.md'), UPDATING_MD)
writeFileSync(join(pkgDir, 'RELEASE-NOTES.md'), RELEASE_NOTES)
{
  const docs = checkReleaseDocuments({ root: ROOT })
  if (!docs.ok) {
    fail(`the licence documents: ${docs.findings.join('; ')}`)
  }
  for (const name of LICENCE_DOCUMENTS) cpSync(join(ROOT, name), join(pkgDir, name))
  ok(`Apache License 2.0 — ${LICENCE_DOCUMENTS.join(', ')}`)
}

try {
  execSync('bash scripts/vscode/build-vsix.sh', { cwd: ROOT, stdio: 'pipe' })
} catch (e) {
  fail(`vsix build failed: ${e.stderr?.toString().slice(0, 300) ?? e.message}`)
}
const vsixSrc = join(ROOT, 'dist', 'mercury-vscode.vsix')
if (!existsSync(vsixSrc)) fail('dist/mercury-vscode.vsix missing after the build')
cpSync(vsixSrc, join(pkgDir, 'mercury-vscode.vsix'))

const FORBIDDEN = ['node_modules', '.git', 'src', 'scripts', 'tests', '.mercury']
for (const f of FORBIDDEN) if (existsSync(join(pkgDir, f))) fail(`dev residue in package: ${f}`)

{
  const stagedManifestPath = join(pkgDir, 'manifest.json')
  const stagedManifest = JSON.parse(readFileSync(stagedManifestPath, 'utf8'))
  stagedManifest.releaseLayout = releaseLayoutSection(pkgDir, TARGET, FLOOR)
  writeFileSync(stagedManifestPath, JSON.stringify(stagedManifest, null, 2) + '\n')
  ok(`releaseLayout: primary ${stagedManifest.releaseLayout.primary.path}, ${stagedManifest.releaseLayout.compatibility.length} compat member(s), floor ${FLOOR.floorVersion}`)
}

const argLicense = process.argv.indexOf('--license-id')
const LICENSE_ID = argLicense !== -1 && process.argv[argLicense + 1] ? process.argv[argLicense + 1] : null
const UNSIGNED_BY_DECISION = process.argv.includes('--unsigned')
let shippedSignatureState = 'unsigned'
const signingLib = await import(pathToFileURL(join(pkgDir, 'verify-artifact.mjs')).href)
{
  const stagedManifestPath = join(pkgDir, 'manifest.json')
  const stagedManifest = JSON.parse(readFileSync(stagedManifestPath, 'utf8'))
  const rl = stagedManifest.releaseLayout
  const statement = {
    schema: 1,
    name: stagedManifest.name,
    version: VERSION,
    channel: 'private',
    target: TARGET,
    packagedAt: new Date().toISOString(),
    buildTree: stagedManifest.buildTree ?? null,
    primarySha256: rl.primary.sha256,
    payloadDigest: rl.payloadDigest,
    licenseId: LICENSE_ID,
  }
  const keyFile = process.env.MERCURY_SIGNING_KEY_FILE
  if (keyFile) {
    if (UNSIGNED_BY_DECISION) fail('--unsigned given with MERCURY_SIGNING_KEY_FILE set — choose one: sign with the key, or ship unsigned by decision')
    if (!existsSync(keyFile)) fail(`MERCURY_SIGNING_KEY_FILE names ${keyFile} — no such file`)
    let block
    try {
      block = signingLib.signStatement(statement, readFileSync(keyFile, 'utf8'))
    } catch (e) {
      fail(`signing failed: ${e instanceof Error ? e.message : String(e)}`)
    }
    stagedManifest.signing = block
    writeFileSync(stagedManifestPath, JSON.stringify(stagedManifest, null, 2) + '\n')
    const check = signingLib.verifyPayloadDir(pkgDir, { depth: 'deep' })
    if (check.verdict.state === 'signed') {
      shippedSignatureState = 'signed'
      ok(`signed: key ${block.keyId} (${check.verdict.keyLabel})${LICENSE_ID ? ` · license-id ${LICENSE_ID}` : ''}`)
    } else if (check.verdict.state === 'unrecognized-key' && process.argv.includes('--allow-unrosterred-signature')) {
      shippedSignatureState = 'unrecognized-key'
      ok(`signed with key ${block.keyId} OUTSIDE the compiled trust roster (allowed by flag — every verifier will report unrecognized-key)`)
    } else if (check.verdict.state === 'unrecognized-key') {
      fail(
        `signing key ${block.keyId} is not in the compiled trust roster — fill PRODUCTION_SIGNING_KEY (src/platform/update-channel/signingTrust.ts), rebuild, then sign; or pass --allow-unrosterred-signature deliberately`,
      )
    } else {
      fail(`post-sign self-verification returned ${check.verdict.state}${check.verdict.note ? `: ${check.verdict.note}` : ''} — the signing step is broken; nothing was published`)
    }
  } else {
    if (LICENSE_ID) fail('--license-id given without MERCURY_SIGNING_KEY_FILE — the license attribution seam is signature-covered by design; sign or drop the id')
    if (!UNSIGNED_BY_DECISION) {
      fail('no MERCURY_SIGNING_KEY_FILE and no --unsigned — an unsigned archive is a decision, never an accident: set MERCURY_SIGNING_KEY_FILE=<the release key PEM> to sign, or pass --unsigned deliberately (the archive name then says -unsigned)')
    }
    ok('UNSIGNED — by decision (--unsigned): the archive ships without a provenance signature and its name says so; the launcher states it once per install, `mercury health` every time')
  }
}
const SIGNED_ARCHIVE_NAME = signingLib.archiveNameFor(VERSION, TARGET)
const ARCHIVE_NAME = UNSIGNED_BY_DECISION ? unsignedArchiveName(SIGNED_ARCHIVE_NAME) : SIGNED_ARCHIVE_NAME

const TOP_ALLOWLIST = new Set(topAllowlist(TARGET, FLOOR, CLI_CHUNKS.map(chunk => chunk.file)))
for (const entry of readdirSync(pkgDir)) {
  if (!TOP_ALLOWLIST.has(entry)) fail(`archive member outside the allowlist: ${entry}`)
}
const walkFiles = (dir, base = '') => {
  const out = []
  for (const name of readdirSync(dir)) {
    const full = join(dir, name)
    const rel = base ? `${base}/${name}` : name
    if (statSync(full).isDirectory()) out.push(...walkFiles(full, rel))
    else out.push({ path: rel, bytes: statSync(full).size })
  }
  return out.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0))
}
const files = walkFiles(pkgDir)
const bytesByFamily = {}
for (const f of files) {
  const family = f.path.startsWith('vendor/') ? `vendor/${f.path.split('/')[1]}` : f.path
  bytesByFamily[family] = (bytesByFamily[family] ?? 0) + f.bytes
}
const vendorFamilies = existsSync(join(pkgDir, 'vendor')) ? readdirSync(join(pkgDir, 'vendor')) : []
for (const v of vendorFamilies) {
  if (!NOTICES.toLowerCase().includes(v.toLowerCase())) fail(`vendor payload '${v}' missing from NOTICES.md`)
}
const dryRunRecord = {
  schema: 1,
  name: NAME,
  version: VERSION,
  target: TARGET,
  buildTree: manifest.buildTree,
  bundleSha256: createHash('sha256').update(readFileSync(join(pkgDir, 'mercury.mjs'))).digest('hex'),
  signing: { state: shippedSignatureState, licenseId: LICENSE_ID, unsignedByDecision: UNSIGNED_BY_DECISION },
  archive: ARCHIVE_NAME,
  fileCount: files.length,
  totalBytes: files.reduce((n, f) => n + f.bytes, 0),
  bytesByFamily,
  noticesCoverVendors: vendorFamilies,
  files,
}
mkdirSync(join(ROOT, 'release-out'), { recursive: true })
writeFileSync(join(ROOT, 'release-out', `${NAME}.dryrun.json`), JSON.stringify(dryRunRecord, null, 1) + '\n')
ok(`dry-run record: release-out/${NAME}.dryrun.json (${files.length} files, notices cover ${vendorFamilies.length} vendor payloads)`)

const outDir = join(ROOT, 'release-out')
mkdirSync(outDir, { recursive: true })
const archive = join(outDir, ARCHIVE_NAME)
rmSync(archive, { force: true })
const resolvePowerShell = () => POWERSHELLS.find(startsPowerShell) ?? fail('no PowerShell available (pwsh or powershell) — required for zip packaging')
if (IS_WIN && process.platform !== 'win32') {
  execFileSync('zip', ['-qr', archive, 'mercury'], { cwd: stage, stdio: 'inherit' })
} else if (IS_WIN) {
  const powershell = resolvePowerShell()
  const failed = zipFolder(powershell, pkgDir, archive)
  if (failed !== null) fail(`${powershell} did not make ${ARCHIVE_NAME}: ${failed}`)
} else {
  packReleaseTar(archive, stage)
}
ok(`archive: ${archive}`)
rmSync(`${archive}.sig`, { force: true })
if (process.env.MERCURY_SIGNING_KEY_FILE) {
  const archiveSha256 = createHash('sha256').update(readFileSync(archive)).digest('hex')
  const signatureText = `${JSON.stringify(signingLib.signArchive(ARCHIVE_NAME, archiveSha256, readFileSync(process.env.MERCURY_SIGNING_KEY_FILE, 'utf8')), null, 2)}\n`
  const own = signingLib.verifyArchiveSignature(signatureText, ARCHIVE_NAME, archiveSha256, signingLib.trustedSigningKeys())
  if (own.state !== shippedSignatureState) fail(`the archive's own signature verifies as ${own.state} where its payload's verifies as ${shippedSignatureState} — the signing step is broken; nothing was published`)
  writeFileSync(`${archive}.sig`, signatureText)
  ok(`archive signature: ${ARCHIVE_NAME}.sig (key ${own.keyId}, over the archive's name and SHA-256)`)
}
if (ASSEMBLE_ONLY) {
  console.log(`${NAME} assembled; Windows execution was not tested on this host`)
  if (process.argv.includes('--keep-stage')) console.log(`stage: ${pkgDir}`)
  else rmSync(stage, { recursive: true, force: true })
  process.exit(0)
}

const smoke = mkdtempSync(join(tmpdir(), 'mercury smoke '))
if (IS_WIN) {
  const powershell = resolvePowerShell()
  const failed = expandArchive(powershell, archive, smoke)
  if (failed !== null) fail(`smoke: ${powershell} did not expand ${ARCHIVE_NAME}: ${failed}`)
} else {
  extractReleaseTar(archive, smoke)
}
const launched = join(smoke, 'mercury', nativeLauncherFor(TARGET))
if (existsSync(join(smoke, 'mercury', 'node_modules'))) fail('smoke: node_modules leaked into the archive')
if (!existsSync(join(smoke, 'mercury', 'splash.mjs'))) fail('smoke: splash.mjs (the enter screen) missing from the archive')
if (!existsSync(join(smoke, 'mercury', 'splash-core.mjs'))) fail('smoke: splash-core.mjs (the enter-screen compose core) missing from the archive')

const smokeHome = join(smoke, 'home')
const smokeVersions = join(smokeHome, 'versions')
const smokeLocalAppData = join(smokeHome, 'AppData', 'Local')
const smokeUserPath = join(smokeHome, 'user-path.json')
const smokeEnv = {
  ...process.env,
  MERCURY_CONFIG_DIR: smokeHome,
  HOME: smokeHome,
  LOCALAPPDATA: smokeLocalAppData,
  MERCURY_VERSIONS_DIR: smokeVersions,
  MERCURY_USER_PATH_FILE: smokeUserPath,
  CI: '1',
  ...(IS_WIN ? {} : { SHELL: '/bin/bash' }),
}
const run = args => execFileSync(launched, args, { encoding: 'utf8', env: smokeEnv, timeout: 120_000 })
const runtimeTrace = join(smoke, 'runtime-reached.tsv')
const throughRuntime = env => ({ ...env, MERCURY_FEATURE_TRACE: runtimeTrace })
const runtimeAnswered = () => {
  const rows = existsSync(runtimeTrace) ? readFileSync(runtimeTrace, 'utf8') : ''
  rmSync(runtimeTrace, { force: true })
  return rows.includes('verb\t--version\t')
}

const versionOut = run(['--version']).trim()
if (!versionOut.includes(VERSION)) fail(`smoke: --version printed "${versionOut}" (expected to include ${VERSION})`)
ok(`--version → ${versionOut} (from a spaced path, clean home, no repo)`)
if (TARGET.startsWith('macos-')) {
  const scripted = execFileSync(join(smoke, 'mercury', 'mercury'), ['--version'], { encoding: 'utf8', env: smokeEnv, timeout: 120_000 }).trim()
  if (!scripted.includes(VERSION)) fail(`smoke: the mercury script printed "${scripted}" for --version (expected to include ${VERSION})`)
  ok(`the mercury script beside the native launcher → ${scripted}`)
}
const bootedOut = execFileSync(launched, ['--version'], { encoding: 'utf8', env: throughRuntime(smokeEnv), timeout: 120_000 }).trim()
if (!bootedOut.includes(VERSION) || !runtimeAnswered()) fail(`smoke: the runtime did not boot and answer --version itself (printed "${bootedOut}")`)
ok(`the runtime boots and answers --version → ${bootedOut}`)

const withPath = (env, value) => {
  const out = { ...env }
  for (const k of Object.keys(out)) if (k.toUpperCase() === 'PATH') delete out[k]
  out[IS_WIN ? 'Path' : 'PATH'] = value
  return out
}
const runLauncher = (args, env) => spawnSync(launched, args, { encoding: 'utf8', env, timeout: 120_000 })
if (runtime) {
  const extractedBinary = join(smoke, 'mercury', ...runtime.path.split('/'), ...runtime.binary.split('/'))
  if (!existsSync(extractedBinary)) fail(`smoke: the vendored runtime ${runtime.path}/${runtime.binary} is missing from the archive`)
  let noNodePath
  if (IS_WIN) {
    const systemRoot = process.env.SystemRoot ?? 'C:\\Windows'
    noNodePath = `${systemRoot}\\System32;${systemRoot}`
  } else {
    const trap = join(smoke, 'trap')
    mkdirSync(trap, { recursive: true })
    writeFileSync(join(trap, 'node'), '#!/bin/sh\necho "smoke trap: the PATH node must not be used" >&2\nexit 86\n')
    chmodSync(join(trap, 'node'), 0o755)
    noNodePath = `${trap}:/usr/bin:/bin`
  }
  const bare = runLauncher(['--version'], withPath(throughRuntime(smokeEnv), noNodePath))
  if (bare.status !== 0 || !(bare.stdout ?? '').includes(VERSION) || !runtimeAnswered()) {
    fail(`smoke: with no node on PATH the launcher did not boot on the vendored runtime (exit ${bare.status}): ${(bare.stderr ?? '').slice(0, 300)}`)
  }
  ok(`--version → ${(bare.stdout ?? '').trim()} with NO node on PATH (the vendored runtime alone)`)
  const bogus = runLauncher(['--version'], { ...smokeEnv, MERCURY_NODE: join(smoke, 'no-such-node') })
  const refusal = bogus.stderr ?? ''
  if (bogus.status === 0 || !refusal.includes('MERCURY_NODE') || !/vendor[\\/]node/.test(refusal) || !refusal.includes('PATH')) {
    fail(`smoke: MERCURY_NODE naming a missing file must refuse naming all three rungs (exit ${bogus.status}): ${refusal.slice(0, 300)}`)
  }
  ok('MERCURY_NODE naming a missing file refuses, naming all three rungs')
}
const helpOut = run(['--help'])
if (!helpOut.includes('update') || !helpOut.includes('install')) fail('smoke: --help does not surface the update/install verbs')
ok('--help exits clean without an account (update/install discoverable)')

const mf = JSON.parse(readFileSync(join(smoke, 'mercury', 'manifest.json'), 'utf8'))
if (!JSON.stringify(mf).includes('ripgrep')) fail('smoke: manifest has no ripgrep entry')
ok('manifest names the vendored search binary')
if (runtime && !(mf.runtime && mf.runtime.vendored === true && mf.runtime.version === runtime.version && mf.runtime.platform === runtime.platform)) {
  fail('smoke: the shipped manifest does not carry the vendored runtime record the build wrote')
}
if (runtime) ok(`manifest names the vendored runtime (node ${mf.runtime.version} ${mf.runtime.platform})`)
if (pythonRuntime) {
  if (!(mf.pythonRuntime && mf.pythonRuntime.vendored === true && mf.pythonRuntime.version === pythonRuntime.version && mf.pythonRuntime.platform === pythonRuntime.platform && mf.pythonRuntime.binarySha256 === pythonRuntime.binarySha256)) {
    fail('smoke: the shipped manifest does not carry the vendored python record the build wrote')
  }
  const extractedPython = join(smoke, 'mercury', ...pythonRuntime.path.split('/'), ...pythonRuntime.binary.split('/'))
  if (!existsSync(extractedPython)) fail(`smoke: the vendored python ${pythonRuntime.path}/${pythonRuntime.binary} is missing from the archive`)
  if (createHash('sha256').update(readFileSync(extractedPython)).digest('hex') !== pythonRuntime.binarySha256) fail('smoke: the extracted python interpreter does not match the manifest record')
  const py = spawnSync(extractedPython, ['-c', 'import sys, ssl, sqlite3, ctypes; print("%d.%d.%d" % sys.version_info[:3])'], { encoding: 'utf8', env: { ...smokeEnv, MERCURY_LOCAL_PROBE_TARGETS: smokeEnv.MERCURY_LOCAL_PROBE_TARGETS ?? 'none', PYTHONDONTWRITEBYTECODE: '1' }, timeout: 120_000 })
  if (py.status !== 0 || (py.stdout ?? '').trim() !== pythonRuntime.version) {
    fail(`smoke: the vendored python did not run from the archive (exit ${py.status}): ${(py.stderr ?? py.stdout ?? '').slice(0, 300)}`)
  }
  ok(`the vendored python runs from the archive (${(py.stdout ?? '').trim()} ${pythonRuntime.platform}, ssl · sqlite3 · ctypes importable)`)
}

{
  const verifierPath = join(smoke, 'mercury', 'verify-artifact.mjs')
  if (!existsSync(verifierPath)) fail('smoke: verify-artifact.mjs missing from the archive')
  let out = ''
  let status = 0
  try {
    out = execFileSync('node', [verifierPath, '--json', '--deep'], { encoding: 'utf8', env: smokeEnv, timeout: 120_000 })
  } catch (e) {
    out = String(e.stdout ?? '')
    status = typeof e.status === 'number' ? e.status : -1
  }
  let verdictState = null
  try {
    verdictState = JSON.parse(out).verdict.state
  } catch {
    fail(`smoke: verifier printed unparseable JSON (exit ${status}): ${out.slice(0, 200)}`)
  }
  if (verdictState !== shippedSignatureState) {
    fail(`smoke: verifier reports '${verdictState}' but this packaging produced '${shippedSignatureState}'`)
  }
  const expectedExit = { signed: 0, unsigned: 3, 'unrecognized-key': 4 }[shippedSignatureState]
  if (status !== expectedExit) fail(`smoke: verifier exit ${status} (expected ${expectedExit} for '${shippedSignatureState}')`)
  ok(`shipped verifier answers '${verdictState}' at full depth (exit ${status})`)
}

{
  const docs = checkReleaseDocuments({ root: ROOT, archiveDir: join(smoke, 'mercury') })
  if (!docs.ok) fail(`smoke: the archive's licence documents: ${docs.findings.join('; ')}`)
  ok(`Apache License 2.0 — ${LICENCE_DOCUMENTS.join(', ')}`)
}

const stateMarker = join(smokeHome, 'user-state-marker.json')
mkdirSync(smokeHome, { recursive: true })
writeFileSync(stateMarker, '{"survives":true}\n')

const dryOut = run(['install', '--dry-run'])
if (!dryOut.includes(`would install version: ${VERSION}`)) fail(`smoke: install --dry-run did not name ${VERSION}: ${dryOut.slice(0, 200)}`)
if (existsSync(join(smokeVersions, VERSION))) fail('smoke: install --dry-run wrote a version directory')
ok('install --dry-run describes without changing')

if (IS_WIN) writeFileSync(smokeUserPath, JSON.stringify({ kind: 'ExpandString', value: '%USERPROFILE%\\AppData\\Local\\Microsoft\\WindowsApps' }) + '\n')
const installOut = run(['install', ...(shippedSignatureState === 'unsigned' ? ['--allow-unsigned'] : [])])
if (!existsSync(join(smokeVersions, VERSION, 'mercury.mjs'))) fail('smoke: install did not stage the version payload')
if (!installOut.includes(`installed: ${VERSION}`)) fail(`smoke: install output unexpected: ${installOut.slice(0, 300)}`)
const shim = IS_WIN ? join(smokeLocalAppData, 'Mercury', 'bin', 'mercury.cmd') : join(smokeHome, '.local', 'bin', 'mercury')
if (!existsSync(shim)) fail(`smoke: stable command missing at ${shim}`)
const nativeCommand = join(smokeLocalAppData, 'Mercury', 'bin', 'mercury.exe')
const powershellEntry = join(smokeLocalAppData, 'Mercury', 'bin', 'mercury.ps1')
if (IS_WIN && existsSync(nativeCommand) === existsSync(powershellEntry)) fail(`smoke: the stable command folder must hold mercury.exe or mercury.ps1 and never both (mercury.exe ${existsSync(nativeCommand) ? 'present' : 'absent'}, mercury.ps1 ${existsSync(powershellEntry) ? 'present' : 'absent'})`)
const shimVersion = (IS_WIN
  ? execSync(['"' + shim + '"', '--version'].join(' '), { encoding: 'utf8', env: throughRuntime(smokeEnv), timeout: 120_000 })
  : execFileSync(shim, ['--version'], { encoding: 'utf8', env: throughRuntime(smokeEnv), timeout: 120_000 })
).trim()
if (!shimVersion.includes(VERSION) || !runtimeAnswered()) fail(`smoke: the stable command did not boot the runtime (printed "${shimVersion}", expected ${VERSION})`)
ok(`user-local install + stable command → ${shimVersion}`)

const pathLineOf = (out) => out.split('\n').find(l => l.startsWith('PATH: ') || l.startsWith('note: ')) ?? ''
const pathLine = pathLineOf(installOut)
if (pathLine === '') fail(`smoke: install printed no PATH line: ${installOut.slice(0, 300)}`)
if (pathLine.includes('already runs from')) {
  ok(`PATH act: ${pathLine.slice('PATH: '.length)} (this machine's own command; the write leg is proven by prove-install-path)`)
} else {
  if (!pathLine.startsWith('PATH: added')) fail(`smoke: install did not put the stable command's folder on PATH: ${pathLine}`)
  if (IS_WIN) {
    const store = JSON.parse(readFileSync(smokeUserPath, 'utf8'))
    const binDir = join(smokeLocalAppData, 'Mercury', 'bin')
    if (store.kind !== 'ExpandString' || !store.value.startsWith('%USERPROFILE%') || !store.value.endsWith(`;${binDir}`)) {
      fail(`smoke: the user PATH was not appended in place with its kind and spellings kept: ${JSON.stringify(store)}`)
    }
  } else {
    for (const rc of ['.bashrc', '.profile']) {
      const text = existsSync(join(smokeHome, rc)) ? readFileSync(join(smokeHome, rc), 'utf8') : ''
      const lines = text.split('mercury-managed-path').length - 1
      if (lines !== 1) fail(`smoke: ${rc} carries ${lines} managed PATH lines (expected exactly one)`)
    }
  }
  ok(`PATH act: ${pathLine.slice('PATH: '.length)}`)
}

const repeatOut = run(['install', ...(shippedSignatureState === 'unsigned' ? ['--allow-unsigned'] : [])])
if (!repeatOut.includes('already present')) fail(`smoke: repeat install was not a truthful no-op: ${repeatOut.slice(0, 300)}`)
const repeatPathLine = pathLineOf(repeatOut)
if (!/is already on your PATH|already runs from/.test(repeatPathLine)) fail(`smoke: the repeat install did not leave PATH as it found it: ${repeatPathLine}`)
if (repeatPathLine.includes('open a new terminal')) fail(`smoke: the repeat install still advised a new terminal: ${repeatPathLine}`)
ok('repeat install is a truthful no-op (idempotent), leaves PATH as it found it and gives no new-terminal advice')

const statusOut = run(['update', '--status'])
if (!statusOut.includes(`installed version: ${VERSION}`)) fail(`smoke: update --status missing installed version: ${statusOut.slice(0, 300)}`)
ok('update --status reads the managed layout')

run(['install', '--uninstall'])
if (existsSync(smokeVersions)) fail('smoke: uninstall left the versions directory')
if (existsSync(shim)) fail('smoke: uninstall left the managed stable command')
if (IS_WIN && existsSync(nativeCommand)) fail('smoke: uninstall left mercury.exe in the stable command folder')
if (!existsSync(stateMarker)) fail('smoke: uninstall deleted user state from the config home')
ok('uninstall removes managed binaries only — user state preserved')

const sizeMb = (statSync(archive).size / 1024 / 1024).toFixed(1)
console.log(`✓ ${NAME} packaged + friend-path smoked (${sizeMb} MiB)`)
if (process.argv.includes('--keep-stage')) {
  console.log(`  · inspectable stage kept: ${pkgDir}`)
} else {
  rmSync(stage, { recursive: true, force: true })
}
rmSync(smoke, { recursive: true, force: true })
