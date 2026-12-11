#!/usr/bin/env bun
import { execFileSync, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { skipProof } from '../lib/captureDriver.ts'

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

console.log(`release-local — the release workflow's package, verify and bridge steps on this machine, for ${TARGET}, unsigned by decision`)
if (process.platform !== 'darwin' || process.arch !== 'arm64') {
  skipProof('release-local', `${TARGET} is built natively on an Apple silicon Mac (host ${process.platform}/${process.arch})`)
}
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

const version = (JSON.parse(readFileSync(join(snap, 'package.json'), 'utf8')) as { version: string }).version
const env: Record<string, string | undefined> = { ...process.env }
delete env.MERCURY_HOME
delete env.MERCURY_CONFIG_DIR
delete env.MERCURY_SIGNING_KEY_FILE
const out = join(scratch, 'assets')
const logs = join(scratch, 'logs')
const started = Date.now()
const run = spawnSync('bash', [join(snap, ENGINE), '--target', TARGET, '--root', snap, '--out', out, '--logs', logs, '--skip', 'install,fetch,native', '--unsigned'], {
  encoding: 'utf8',
  env: { ...env, MERCURY_RELEASE_LOCAL_HOME: join(scratch, 'home') },
  timeout: 25 * 60_000,
  maxBuffer: 1 << 26,
})
const stdout = run.stdout ?? ''
console.log(`  · ${ENGINE} ran ${Math.round((Date.now() - started) / 1000)}s, exit ${run.status}:`)
for (const line of stdout.split('\n').filter(Boolean)) console.log(`      ${line}`)
if (run.stderr) for (const line of run.stderr.split('\n').filter(Boolean).slice(0, 20)) console.log(`      stderr: ${line}`)
const logOf = (step: string): string => {
  const found = existsSync(logs) ? readdirSync(logs).find(n => n.endsWith(`-${step}.log`)) : undefined
  return found ? readFileSync(join(logs, found), 'utf8') : ''
}
check(`${ENGINE} --target ${TARGET} --unsigned exits 0`, run.status === 0)
for (const step of ['build', 'manifest', 'package', 'verify', 'collect', 'bridge']) check(`step ${step} rc=0`, stdout.includes(`step ${step} rc=0`))
for (const step of ['install', 'fetch', 'voice', 'whisper']) check(`step ${step} skipped on request`, stdout.includes(`step ${step} skipped`))
const built = /^TARGET macos-arm64 OK archive=(\S+) sha256=[0-9a-f]{64}$/m.exec(stdout)?.[1] ?? ''
check('the TARGET line names the archive and its sha256', built !== '', stdout.slice(-400))
if (failures > 0) finish(scratch)

const name = basename(built)
const asset = join(out, name)
check(`the collected archive ${name} carries the version ${version}, the target and the unsigned mark`, existsSync(asset) && name.includes(`v${version}-${TARGET}`) && name.includes('unsigned'))
if (failures > 0) finish(scratch)
const assetSha = sha256File(asset)
const sums = existsSync(join(out, 'SHA256SUMS.txt')) ? readFileSync(join(out, 'SHA256SUMS.txt'), 'utf8') : ''
check('SHA256SUMS.txt beside it carries its row (<sha256>  <name>)', sums.split('\n').includes(`${assetSha}  ${name}`), sums.slice(0, 200))
check('the TARGET line states that sha256', stdout.includes(`sha256=${assetSha}`))
check('no signature stands beside the unsigned archive', !existsSync(`${asset}.sig`))
check('the packager smoked the friend path', logOf('package').includes('packaged + friend-path smoked'))
check(`the verify step passed the installed updater's archive check, and the shipped verifier reads the payload at full depth as unsigned`, logOf('verify').includes(`${name}: an installed updater's archive check passes`) && logOf('verify').includes(`${name}: unsigned (deep, exit `), logOf('verify').slice(-600))
check('the bridge says an installed Mercury is not offered the unsigned archive', logOf('bridge').includes(`${name} is unsigned by decision: an installed Mercury looks for`) && logOf('bridge').includes('is not offered it'), logOf('bridge').slice(-400))

finish(scratch)
