#!/usr/bin/env node
import { extractReleaseTar, packReleaseTar } from './releaseTar.mjs'
import { execFileSync, execSync, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync, chmodSync, readdirSync, statSync, utimesSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { cmdLauncher, installingDoc, parseEnginesNode, posixLauncher, ps1Launcher, readmeFirst, updatingDoc } from './launcherTemplates.mjs'
import { cliChunksOf, nativeLauncherFor, PORTABLE_POWERSHELL, releaseLayoutSection, unsignedArchiveName } from './payloadContract.mjs'
import { preparedLauncher } from './windowsLauncher.mjs'
import { expandArchive, POWERSHELLS, startsPowerShell, zipFolder } from './windowsZip.mjs'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..')
const fail = (msg) => {
  console.error(`✗ ${msg}`)
  process.exit(1)
}
const argTarget = process.argv.indexOf('--target')
const TARGET = argTarget !== -1 ? process.argv[argTarget + 1] : null
const KNOWN = ['linux-x64', 'linux-arm64', 'macos-arm64', 'macos-x64', 'windows-x64', 'windows-arm64']
if (!TARGET || !KNOWN.includes(TARGET)) {
  console.error(`package.mjs: --target must be one of ${KNOWN.join(', ')}`)
  process.exit(2)
}
const IS_WIN = TARGET.startsWith('windows-')
const PKG = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'))
const VERSION = PKG.version
const NODE_POLICY = parseEnginesNode(PKG.engines?.node)

const ok = (msg) => console.log(`  · ${msg}`)

const dist = join(ROOT, 'dist')
const manifest = JSON.parse(readFileSync(join(dist, 'manifest.json'), 'utf8'))
if (manifest.target && typeof manifest.target === 'object' && manifest.target.release !== TARGET) {
  const builtFor = manifest.target.release ?? `${manifest.target.platform}/${manifest.target.arch} (no release archive exists for it)`
  fail(`dist was built for ${builtFor} but --target is ${TARGET} — build for the target: bun run build.ts --target ${TARGET}`)
}
const stage = mkdtempSync(join(tmpdir(), 'mercury-pkg-'))
const pkgDir = join(stage, 'mercury')
mkdirSync(pkgDir, { recursive: true })
cpSync(join(dist, 'mercury.mjs'), join(pkgDir, 'mercury.mjs'))
const CLI_CHUNKS = cliChunksOf(manifest)
for (const chunk of CLI_CHUNKS) {
  const built = join(dist, chunk.file)
  cpSync(built, join(pkgDir, chunk.file))
}
for (const sibling of ['crew-board.mjs', 'shell-parent-guard.mjs', ...(IS_WIN ? ['session-job.mjs'] : []), 'local-engine.mjs']) {
  cpSync(join(dist, sibling), join(pkgDir, sibling))
}
cpSync(join(dist, 'manifest.json'), join(pkgDir, 'manifest.json'))
cpSync(join(dist, 'vendor'), join(pkgDir, 'vendor'), { recursive: true })
const EARLIEST_ZIP_DATE = new Date(1980, 0, 1)
for (const entry of readdirSync(join(pkgDir, 'vendor'), { recursive: true, withFileTypes: true })) {
  const file = join(entry.parentPath, entry.name)
  if (entry.isFile() && statSync(file).mtime < EARLIEST_ZIP_DATE) utimesSync(file, EARLIEST_ZIP_DATE, EARLIEST_ZIP_DATE)
}
const splashSrc = join(dist, 'splash.mjs')
const splashCoreSrc = join(dist, 'splash-core.mjs')
cpSync(splashSrc, join(pkgDir, 'splash.mjs'))
cpSync(splashCoreSrc, join(pkgDir, 'splash-core.mjs'))

const verifierSrc = join(dist, 'verify-artifact.mjs')
cpSync(verifierSrc, join(pkgDir, 'verify-artifact.mjs'))

const CMD_LAUNCHER = cmdLauncher(NODE_POLICY)

const PS1_LAUNCHER = ps1Launcher(NODE_POLICY)

const INSTALL_SH = `#!/bin/sh
dir=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
exec "$dir/mercury" install "$@"
`

const INSTALL_PS1 = `
$dir = Split-Path -Parent $MyInvocation.MyCommand.Path
& (Join-Path $dir 'mercury.cmd') install @args
exit $LASTEXITCODE
`

const README_FIRST = readmeFirst(NODE_POLICY, VERSION, TARGET)
const INSTALLING_MD = installingDoc(NODE_POLICY, VERSION)
const UPDATING_MD = updatingDoc(NODE_POLICY, VERSION)

const { releaseNotesFor } = await import('./notesFromChangelog.mjs')
const RELEASE_NOTES = releaseNotesFor(VERSION, ROOT)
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
if (RELEASE_NOTES) writeFileSync(join(pkgDir, 'RELEASE-NOTES.md'), RELEASE_NOTES)
cpSync(join(ROOT, 'THIRD_PARTY_NOTICES.md'), join(pkgDir, 'NOTICES.md'))
for (const name of ['LICENSE.md', 'NOTICE', 'TRADEMARKS.md']) cpSync(join(ROOT, name), join(pkgDir, name))

try {
  execSync('bash scripts/vscode/build-vsix.sh', { cwd: ROOT, stdio: 'pipe' })
} catch (e) {
  fail(`vsix build failed: ${e.stderr?.toString().slice(0, 300) ?? e.message}`)
}
const vsixSrc = join(ROOT, 'dist', 'mercury-vscode.vsix')
cpSync(vsixSrc, join(pkgDir, 'mercury-vscode.vsix'))
{
  const stagedManifestPath = join(pkgDir, 'manifest.json')
  const stagedManifest = JSON.parse(readFileSync(stagedManifestPath, 'utf8'))
  stagedManifest.releaseLayout = releaseLayoutSection(pkgDir, TARGET)
  writeFileSync(stagedManifestPath, JSON.stringify(stagedManifest, null, 2) + '\n')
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
    } else if (check.verdict.state === 'unrecognized-key') {
      fail(
        `signing key ${block.keyId} is not in the compiled trust roster — fill PRODUCTION_SIGNING_KEY (src/platform/update-channel/signingTrust.ts), rebuild, then sign`,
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
const sizeMb = (statSync(archive).size / 1024 / 1024).toFixed(1)
const HOST = `${process.platform === 'darwin' ? 'macos' : process.platform === 'win32' ? 'windows' : process.platform}-${process.arch}`
const unstartable = HOST === TARGET || (HOST === 'windows-arm64' && TARGET === 'windows-x64')
  ? null
  : HOST === 'macos-arm64' && TARGET === 'macos-x64'
    ? spawnSync('arch', ['-x86_64', '/usr/bin/true']).status === 0 ? null : 'this Mac has no Rosetta 2 to run an x86_64 archive (softwareupdate --install-rosetta --agree-to-license)'
    : `a ${TARGET} archive does not run on this ${HOST} host`
if (unstartable !== null) {
  console.log(`${ARCHIVE_NAME} packaged (${sizeMb} MiB) and not started: ${unstartable}`)
} else {
  const smoke = mkdtempSync(join(tmpdir(), 'mercury smoke '))
  if (IS_WIN) {
    const powershell = resolvePowerShell()
    const failed = expandArchive(powershell, archive, smoke)
    if (failed !== null) fail(`smoke: ${powershell} did not expand ${ARCHIVE_NAME}: ${failed}`)
  } else {
    extractReleaseTar(archive, smoke)
  }
  const smokeHome = join(smoke, 'home')
  const smokeEnv = { ...process.env, MERCURY_CONFIG_DIR: smokeHome, HOME: smokeHome, LOCALAPPDATA: join(smokeHome, 'AppData', 'Local') }
  delete smokeEnv.MERCURY_HOME
  const versionOf = (file) => {
    const ran = spawnSync(file, ['--version'], { encoding: 'utf8', env: smokeEnv, timeout: 120_000 })
    const out = (ran.stdout ?? '').trim()
    if (ran.error || ran.status !== 0 || !out.includes(VERSION)) {
      const said = ran.error ? `did not start: ${ran.error.message}` : `printed "${out}" and exited ${ran.status ?? ran.signal} (expected ${VERSION})`
      fail(`smoke: ${file.slice(smoke.length + 1)} --version ${said}${ran.stderr?.trim() ? ` — ${ran.stderr.trim().slice(0, 300)}` : ''}`)
    }
    return out
  }
  ok(`--version → ${versionOf(join(smoke, 'mercury', nativeLauncherFor(TARGET)))} (from a spaced path, clean home, no repo)`)
  if (TARGET.startsWith('macos-')) ok(`the mercury script beside the native launcher → ${versionOf(join(smoke, 'mercury', 'mercury'))}`)
  rmSync(smoke, { recursive: true, force: true })
  console.log(`✓ ${ARCHIVE_NAME} packaged + friend-path smoked (${sizeMb} MiB)`)
}
rmSync(stage, { recursive: true, force: true })
