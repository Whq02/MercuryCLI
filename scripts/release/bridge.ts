#!/usr/bin/env bun
import { extractReleaseTar } from './releaseTar.mjs'
import { execFileSync, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { archiveNameFor, isReleaseTarget, releaseTargetFor, RELEASE_TARGETS, repoSlugFromUrl, selectBridgePrevious } from '../lib/releaseChannel.ts'
import { unsignedArchiveName } from './payloadContract.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const ROOT = resolve(HERE, '..', '..')
const IS_WIN = process.platform === 'win32'
const args = process.argv.slice(2)
const option = (name: string): string | null => {
  const at = args.indexOf(name)
  return at === -1 ? null : (args[at + 1] ?? '')
}

function refuse(message: string): never {
  console.error(`bridge: ${message}`)
  console.error('usage: bun run scripts/release/bridge.ts --target <release target> [--previous <the previous release archive for that target>]')
  process.exit(2)
}

const targetArg = option('--target')
const asked = targetArg ?? releaseTargetFor(process.platform, process.arch)
if (asked === null || !isReleaseTarget(asked)) refuse(`--target wants one of ${RELEASE_TARGETS.join(', ')} (got ${targetArg ?? `the host ${process.platform}/${process.arch}`})`)
const target = asked
const pkg = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')) as { version: string; repository?: { url?: string } }
const candidateName = archiveNameFor(pkg.version, target)
const candidate = join(ROOT, 'release-out', candidateName)
if (!existsSync(candidate)) {
  const unsigned = unsignedArchiveName(candidateName)
  if (!existsSync(join(ROOT, 'release-out', unsigned))) refuse(`no candidate archive at release-out/${candidateName} — package it first: node scripts/release/package.mjs --target ${target}`)
  console.log(`${unsigned} is unsigned by decision: an installed Mercury looks for ${candidateName} and is not offered it, so no update reaches it`)
  process.exit(0)
}
const previousArg = option('--previous')
if (previousArg !== null && !existsSync(previousArg)) refuse(`--previous names no file: ${previousArg}`)
const slug = previousArg === null ? (repoSlugFromUrl(pkg.repository?.url ?? '') ?? refuse('package.json names no GitHub repository.url, so the channel the previous release sits in is unknown; pass --previous')) : ''

let failures = 0
const check = (name: string, cond: boolean, detail = ''): void => {
  console.log(`  [${cond ? 'PASS' : 'FAIL'}] ${name}${cond || !detail ? '' : ` — ${detail}`}`)
  if (!cond) failures++
}
const sha256 = (file: string): string => createHash('sha256').update(readFileSync(file)).digest('hex')
const textOf = (file: string): string | null => (existsSync(file) ? readFileSync(file, 'utf8').trim() : null)

function extract(archive: string, dest: string): void {
  mkdirSync(dest, { recursive: true })
  if (!archive.endsWith('.zip')) extractReleaseTar(archive, dest, 300_000)
  else if (!IS_WIN) execFileSync('unzip', ['-q', archive, '-d', dest], { stdio: 'pipe', timeout: 300_000 })
  else execFileSync('pwsh', ['-NoProfile', '-NonInteractive', '-Command', 'Expand-Archive -LiteralPath $env:BRIDGE_SRC -DestinationPath $env:BRIDGE_DEST -Force'], { stdio: 'pipe', timeout: 300_000, env: { ...process.env, BRIDGE_SRC: archive, BRIDGE_DEST: dest } })
}

function downloadPrevious(slug: string, dir: string): string | null {
  const listed = JSON.parse(execFileSync('gh', ['api', `repos/${slug}/releases?per_page=20`], { encoding: 'utf8', timeout: 120_000 })) as Array<{ tag_name?: unknown; draft?: unknown; assets?: Array<{ name?: unknown }> }>
  const pick = selectBridgePrevious(listed.flatMap(r => (typeof r.tag_name === 'string' ? [{ tagName: r.tag_name, isDraft: r.draft === true }] : [])), pkg.version)
  if (pick.state === 'first-release') {
    console.log(`${slug} has published no earlier release: no installed Mercury exists to update`)
    return null
  }
  const asset = archiveNameFor(pick.tag.slice(1), target)
  const published = (listed.find(r => r.tag_name === pick.tag)?.assets ?? []).map(a => a.name)
  if (published.length > 0 && !published.includes(asset)) {
    console.log(`${slug} ${pick.tag} published no ${asset}: this is the first ${target} release, and no installed Mercury of it exists to update`)
    return null
  }
  execFileSync('gh', ['release', 'download', pick.tag, '--repo', slug, '--dir', dir, '--pattern', asset], { stdio: 'pipe', timeout: 15 * 60_000 })
  return join(dir, asset)
}

function bridge(previous: string, scratch: string): void {
  extract(previous, join(scratch, 'previous'))
  const payload = join(scratch, 'previous', 'mercury')
  const manifest = JSON.parse(readFileSync(join(payload, 'manifest.json'), 'utf8')) as { version?: string; runtime?: { vendored?: boolean; path?: string; binary?: string } }
  const was = manifest.version ?? ''
  check(`the previous archive ${previous} unpacks to a payload with its version and mercury.mjs`, was !== '' && existsSync(join(payload, 'mercury.mjs')))
  if (failures > 0) return

  const home = join(scratch, 'home')
  const versions = join(scratch, 'versions')
  mkdirSync(home, { recursive: true })
  cpSync(payload, join(versions, was), { recursive: true })
  writeFileSync(join(versions, 'current.txt'), `${was}\n`)
  const runtime = manifest.runtime
  const node = runtime?.vendored === true && runtime.path && runtime.binary ? join(versions, was, ...runtime.path.split('/'), ...runtime.binary.split('/')) : 'node'

  const channel = join(scratch, 'channel')
  const tag = `v${pkg.version}`
  const assets = join(channel, 'assets', tag)
  mkdirSync(assets, { recursive: true })
  cpSync(candidate, join(assets, candidateName))
  writeFileSync(join(assets, 'SHA256SUMS.txt'), `${sha256(candidate)}  ${candidateName}\n`)
  const published = [candidateName, 'SHA256SUMS.txt']
  if (existsSync(`${candidate}.sig`)) {
    cpSync(`${candidate}.sig`, join(assets, `${candidateName}.sig`))
    published.push(`${candidateName}.sig`)
  }
  writeFileSync(join(channel, 'releases.json'), JSON.stringify([{ tag_name: tag, draft: false, prerelease: /-.*\./.test(tag), assets: published.map(name => ({ name })) }]))

  const sandbox: Record<string, string | undefined> = {
    ...(IS_WIN ? process.env : { PATH: process.env.PATH }),
    HOME: home,
    USERPROFILE: home,
    LOCALAPPDATA: join(home, 'AppData', 'Local'),
    APPDATA: join(home, 'AppData', 'Roaming'),
    XDG_CONFIG_HOME: join(home, '.config'),
    MERCURY_CONFIG_DIR: join(home, '.mercury'),
    MERCURY_VERSIONS_DIR: versions,
    MERCURY_LOCAL_PROBE_TARGETS: 'none',
    CI: '1',
    TERM: 'dumb',
  }
  for (const name of ['MERCURY_HOME', 'HOMEDRIVE', 'HOMEPATH']) delete sandbox[name]
  const viaChannel = {
    ...sandbox,
    MERCURY_UPDATE_CHANNEL_REPO: 'fixture-owner/fixture-bridge-repo',
    MERCURY_GH_CMD: JSON.stringify(['node', join(HERE, 'fake-gh.mjs')]),
    GH_SHIM_FIXTURES: channel,
  }
  const update = (): string => {
    const run = spawnSync(node, [join(versions, was, 'mercury.mjs'), 'update'], { encoding: 'utf8', timeout: 600_000, env: viaChannel })
    return `exit ${run.status}\n${run.stdout ?? ''}${run.stderr ?? ''}`
  }

  console.log(`── the installed ${was} (${node === 'node' ? 'on the PATH node' : 'on its own runtime'}) runs mercury update against a channel that publishes ${candidateName} ──`)
  const first = update()
  check(`mercury update exits 0 and says updated: ${was} → ${pkg.version}`, first.startsWith('exit 0\n') && first.includes(`updated: ${was} → ${pkg.version}`), first.slice(-1200))
  check(`current.txt names ${pkg.version} and previous.txt names ${was}`, textOf(join(versions, 'current.txt')) === pkg.version && textOf(join(versions, 'previous.txt')) === was, `${textOf(join(versions, 'current.txt'))} / ${textOf(join(versions, 'previous.txt'))}`)
  const command = IS_WIN ? join(home, 'AppData', 'Local', 'Mercury', 'bin', 'mercury.cmd') : join(home, '.local', 'bin', 'mercury')
  const ran = IS_WIN
    ? spawnSync(`"${command}" --version`, { encoding: 'utf8', timeout: 600_000, env: sandbox, shell: true })
    : spawnSync(command, ['--version'], { encoding: 'utf8', timeout: 600_000, env: sandbox })
  check(`the stable command ${command} runs ${pkg.version}`, ran.status === 0 && (ran.stdout ?? '').includes(pkg.version), `exit ${ran.status}: ${((ran.stdout ?? '') + (ran.stderr ?? '')).slice(0, 400)}`)
  const again = update()
  check('a second mercury update finds the installed version current', again.startsWith('exit 0\n') && again.includes('current'), again.slice(-600))
}

const scratch = mkdtempSync(join(tmpdir(), 'mercury-bridge-'))
let bridged = false
try {
  const previous = previousArg ?? downloadPrevious(slug, scratch)
  if (previous !== null) {
    bridge(previous, scratch)
    bridged = true
  }
} finally {
  rmSync(scratch, { recursive: true, force: true })
}
console.log(failures > 0 ? `FAIL bridge ${target} (${failures})` : `PASS bridge ${target}${bridged ? '' : ' — nothing installed to update'}`)
process.exit(failures > 0 ? 1 : 0)
