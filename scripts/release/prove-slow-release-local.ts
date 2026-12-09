#!/usr/bin/env bun
import { execFileSync, spawnSync } from 'node:child_process'
import { createHash, generateKeyPairSync } from 'node:crypto'
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import semver from 'semver'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..')
const TARGET = 'macos-arm64'
const ENGINE = 'scripts/release/release-local.sh'

let failures = 0
const check = (name: string, cond: boolean, detail = ''): void => {
  console.log(`  [${cond ? 'PASS' : 'FAIL'}] ${name}${cond ? '' : ` — ${detail ? `${detail} | ` : ''}change ${ENGINE}, scripts/release/package.mjs, scripts/release/verifyArchive.mjs or scripts/release/bridge.ts; the step logs are in the kept scratch folder`}`)
  if (!cond) failures++
}
const finish = (scratch?: string): never => {
  console.log('')
  if (failures === 0) {
    if (scratch) rmSync(scratch, { recursive: true, force: true })
    console.log('PASS prove-slow-release-local')
    process.exit(0)
  }
  if (scratch) console.log(`  scratch kept for reading: ${scratch}`)
  console.log(`FAIL prove-slow-release-local (${failures})`)
  process.exit(1)
}

console.log(`release-local — the release workflow's package and bridge jobs on this machine: ${TARGET}, a throwaway Ed25519 key, an earlier version of this tree as the installed release`)
if (process.platform !== 'darwin' || process.arch !== 'arm64') {
  console.log(`  [SKIP] ${TARGET} is built natively on an Apple silicon Mac (host ${process.platform}/${process.arch})`)
  process.exit(0)
}
const verifier = join(ROOT, 'dist', 'verify-artifact.mjs')
check('dist/verify-artifact.mjs is built (it names the throwaway key the way the product does)', existsSync(verifier), 'run bun run build.ts')
if (failures > 0) finish()
const { keyIdOf } = (await import(pathToFileURL(verifier).href)) as { keyIdOf: (spkiB64: string) => string }

const sha256File = (p: string): string => createHash('sha256').update(readFileSync(p)).digest('hex')
const git = (cwd: string, args: string[]): string =>
  execFileSync('git', args, { cwd, encoding: 'utf8', maxBuffer: 1 << 28, env: { ...process.env, GIT_AUTHOR_NAME: 'release-local proof', GIT_AUTHOR_EMAIL: 'proof@release-local.invalid', GIT_COMMITTER_NAME: 'release-local proof', GIT_COMMITTER_EMAIL: 'proof@release-local.invalid' } }).trim()

const scratch = mkdtempSync(join(tmpdir(), 'mercury-release-local-'))
const snap = join(scratch, 'tree')
mkdirSync(snap)
{
  const listed = execFileSync('git', ['-C', ROOT, 'ls-files', '-z', '--cached', '--others', '--exclude-standard'], { maxBuffer: 1 << 28 })
    .toString('utf8')
    .split('\0')
    .filter(p => p && existsSync(join(ROOT, p)))
  const listFile = join(scratch, 'snapshot-list')
  writeFileSync(listFile, listed.join('\0') + '\0')
  const tarball = join(scratch, 'snapshot.tar')
  const packed = spawnSync('tar', ['-C', ROOT, '--null', '-T', listFile, '-cf', tarball], { encoding: 'utf8' })
  const unpacked = packed.status === 0 ? spawnSync('tar', ['-xf', tarball, '-C', snap], { encoding: 'utf8' }) : packed
  rmSync(tarball, { force: true })
  check(`the tree's ${listed.length} content files are snapshotted into scratch`, packed.status === 0 && unpacked.status === 0, ((packed.stderr ?? '') + (unpacked.stderr ?? '')).slice(0, 300))
  git(snap, ['init', '-q'])
  git(snap, ['add', '-A'])
  git(snap, ['commit', '-q', '-m', 'release-local proof: the tree as it stands'])
  symlinkSync(realpathSync(join(ROOT, 'node_modules')), join(snap, 'node_modules'))
  let linked = 0
  for (const entry of readdirSync(join(ROOT, 'vendor'))) {
    const pack = join(ROOT, 'vendor', entry)
    if (!statSync(pack).isDirectory() || existsSync(join(snap, 'vendor', entry))) continue
    symlinkSync(realpathSync(pack), join(snap, 'vendor', entry))
    linked++
  }
  check('node_modules and the vendor packs are linked into the snapshot (install, fetch and the native builds are skipped there)', lstatSync(join(snap, 'node_modules')).isSymbolicLink() && linked > 0, `${linked} vendor pack(s)`)
}

const pair = generateKeyPairSync('ed25519')
const keyFile = join(scratch, 'throwaway-ed25519.pem')
writeFileSync(keyFile, pair.privateKey.export({ type: 'pkcs8', format: 'pem' }) as string, { mode: 0o600 })
const spki = (pair.publicKey.export({ type: 'spki', format: 'der' }) as Buffer).toString('base64')
const keyId = keyIdOf(spki)
{
  const rosterPath = join(snap, 'src', 'platform', 'update-channel', 'signingTrust.ts')
  const before = readFileSync(rosterPath, 'utf8')
  const after = before
    .replace(/keyId: '[0-9a-f]{16}'/, `keyId: '${keyId}'`)
    .replace(/publicKeySpkiB64: '[A-Za-z0-9+/=]+'/, `publicKeySpkiB64: '${spki}'`)
    .replace(/label: '[^']*'/, "label: 'release-local proof key (throwaway)'")
  check('the snapshot compiles the throwaway public key into its trust roster', after !== before && after.includes(keyId) && after.includes(spki))
  writeFileSync(rosterPath, after)
  git(snap, ['commit', '-q', '-am', 'release-local proof: the throwaway key in the roster'])
}

const packagePath = join(snap, 'package.json')
const packageText = readFileSync(packagePath, 'utf8')
const version = (JSON.parse(packageText) as { version: string }).version
const earlier = readdirSync(join(snap, 'docs', 'releases'))
  .map(name => name.replace(/\.md$/, ''))
  .filter(v => semver.valid(v) !== null && semver.lt(v, version))
  .sort(semver.rcompare)[0]
check(`docs/releases holds a version below ${version} to stand as the installed release`, earlier !== undefined)
if (failures > 0) finish(scratch)

const env: Record<string, string | undefined> = { ...process.env, MERCURY_SIGNING_KEY_FILE: keyFile }
delete env.MERCURY_HOME
delete env.MERCURY_CONFIG_DIR
const runEngine = (label: string, out: string, skip: string, extra: Record<string, string> = {}): { stdout: string; logs: string } => {
  const logs = join(scratch, `logs-${label}`)
  const started = Date.now()
  const run = spawnSync('bash', [join(snap, ENGINE), '--target', TARGET, '--root', snap, '--out', out, '--logs', logs, '--skip', skip], {
    encoding: 'utf8',
    env: { ...env, MERCURY_RELEASE_LOCAL_HOME: join(scratch, `home-${label}`), ...extra },
    timeout: 25 * 60_000,
    maxBuffer: 1 << 26,
  })
  const stdout = run.stdout ?? ''
  console.log(`  · ${ENGINE} (${label}) ran ${Math.round((Date.now() - started) / 1000)}s, exit ${run.status}:`)
  for (const line of stdout.split('\n').filter(Boolean)) console.log(`      ${line}`)
  if (run.stderr) for (const line of run.stderr.split('\n').filter(Boolean).slice(0, 20)) console.log(`      stderr: ${line}`)
  check(`${ENGINE} --target ${TARGET} (${label}) exits 0 and never prints the key`, run.status === 0 && !/PRIVATE KEY/.test(stdout + (run.stderr ?? '')))
  return { stdout, logs }
}
const archiveOf = (stdout: string): string => /^TARGET macos-arm64 OK archive=(\S+) sha256=[0-9a-f]{64}$/m.exec(stdout)?.[1] ?? ''
const logOf = (logs: string, step: string): string => {
  const name = existsSync(logs) ? readdirSync(logs).find(n => n.endsWith(`-${step}.log`)) : undefined
  return name ? readFileSync(join(logs, name), 'utf8') : ''
}

writeFileSync(packagePath, packageText.replace(`"version": "${version}"`, `"version": "${earlier}"`))
git(snap, ['commit', '-q', '-am', `release-local proof: the installed release, ${earlier}`])
const previousOut = join(scratch, `assets-${earlier}`)
const previous = runEngine(earlier!, previousOut, 'install,fetch,native,bridge')
const previousArchive = join(previousOut, basename(archiveOf(previous.stdout)))
check(`the ${earlier} archive is collected`, archiveOf(previous.stdout) !== '' && existsSync(previousArchive), previousArchive)
if (failures > 0) finish(scratch)

writeFileSync(packagePath, packageText)
git(snap, ['commit', '-q', '-am', `release-local proof: the candidate, ${version}`])
const out = join(scratch, `assets-${version}`)
const candidate = runEngine(version, out, 'install,fetch,native', { MERCURY_BRIDGE_PREVIOUS: previousArchive })
for (const step of ['build', 'manifest', 'package', 'verify', 'collect', 'bridge']) check(`step ${step} rc=0`, candidate.stdout.includes(`step ${step} rc=0`))
for (const step of ['install', 'fetch', 'voice', 'whisper']) check(`step ${step} skipped on request`, candidate.stdout.includes(`step ${step} skipped`))
const built = archiveOf(candidate.stdout)
check('the TARGET line names the archive and its sha256', built !== '', candidate.stdout.slice(-400))
if (failures > 0) finish(scratch)

const name = basename(built)
const asset = join(out, name)
check(`the collected archive ${name} carries the version ${version} and the target`, existsSync(asset) && name.includes(`v${version}-${TARGET}`))
if (failures > 0) finish(scratch)
const assetSha = sha256File(asset)
const sums = existsSync(join(out, 'SHA256SUMS.txt')) ? readFileSync(join(out, 'SHA256SUMS.txt'), 'utf8') : ''
check('SHA256SUMS.txt beside it carries its row (<sha256>  <name>)', sums.split('\n').includes(`${assetSha}  ${name}`), sums.slice(0, 200))
check('the TARGET line states that sha256', candidate.stdout.includes(`sha256=${assetSha}`))
check(`${name}.sig stands beside it`, existsSync(`${asset}.sig`))
check(`the packager signed with the throwaway key ${keyId}`, logOf(candidate.logs, 'package').includes(`signed: key ${keyId}`))
check('the packager smoked the friend path', logOf(candidate.logs, 'package').includes('packaged + friend-path smoked'))
check(`the verify step found the archive's signature and the payload signed by key ${keyId} at full depth`, logOf(candidate.logs, 'verify').includes(`${name}.sig: signed by key ${keyId}`) && logOf(candidate.logs, 'verify').includes('(deep, exit 0)'))
const bridge = logOf(candidate.logs, 'bridge')
check(`the bridge step updated the installed ${earlier} into ${version}`, bridge.includes(`[PASS] mercury update exits 0 and says updated: ${earlier} → ${version}`) && new RegExp(`^PASS bridge ${TARGET}$`, 'm').test(bridge) && !bridge.includes('[FAIL]'), bridge.slice(-600))

finish(scratch)
