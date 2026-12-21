import { spawn, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { createReadStream, existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { hostEnv } from '../environment/hostEnv.js'
import { subprocessEnv } from '../processes/subprocessEnv.js'
import { shellBinarySpec, shellCommandSpec } from '../host-os/spawn.js'
import { flagEnv } from '../substrate/flagRegistry.js'
import { scrubSessionEnvStamps } from '../substrate/envStamps.js'
import { errorMessage } from '../errors/errors.js'
import { passedOver } from '../errors/passedOver.js'
import { sleep } from '../async/sleep.js'
import { startTimeout } from '../async/timers.js'
import { familyHomes } from '../profiles/profiles.js'
import { getMercuryHome } from '../environment/envUtils.js'
import { daemonControlRpc, readDaemonState } from '../../daemon/control/controlSocket.js'
import { isProcessAlive } from '../../daemon/control/ownerWatch.js'
import { stopEveryDaemon } from '../../daemon/control/stopDaemons.js'
import { doorPortOf, listensAt } from '../../daemon/phone-door/place.js'
import { familyDoorFolder, readDoorRecord } from '../../daemon/phone-door/record.js'
import { CHECKSUM_MANIFEST_NAME, comparePrivateVersions, formatPrivateVersion, lookupChecksum, parsePrivateVersion, type ChannelRelease, type PrivateVersion } from './channelCore.js'
import { channelRepoSlug, downloadChannelAssets, listEveryRelease, type ChannelAccessRefusal, type ChannelRoadName } from './channelTransport.js'
import { archiveNameFor, releaseTargetFor } from './releaseTarget.js'
import { updateCeilings } from './archiveListing.js'
import { extractArchive } from './updateService.js'
import { resolveLayoutRoots, retireShimSet } from './installLayout.js'
import { commandOnPath, npmWrapperOnPath } from './installPath.js'
import { HOMEBREW_UPGRADE_COMMAND, NIX_UPDATE_WORDS, resolveInstallProvenance } from './installProvenance.js'
import { readVersionAfterUpgrade } from './installerUpgrade.js'
import { quietUpdateCheckArmed } from './quietUpdateNotice.js'

const NEW_LINE_MAJOR = 2
const NEW_LINE_TAG = /^v?(\d+\.\d+\.\d+)$/
const NPM_PORT_OVER_COMMAND = 'npm install -g mercury-tech-cli@latest'
const NEW_LINE_WINDOWS_FOLDER = 'Quicksilver'
const VERSION_ANSWER = /Mercury (\d+\.\d+\.\d+(?:-[0-9A-Za-z.]+)?)/
const START_LOOK_WITHIN_MS = 3000
const DAEMONS_END_WITHIN_MS = 12_000
const DOOR_OPENS_WITHIN_MS = 20_000
const DOOR_LOOK_EVERY_MS = 200

export function portsOver(): boolean {
  return resolveInstallProvenance().kind !== 'development'
}

export async function newLineAtStart(): Promise<boolean> {
  if (!portsOver() || !quietUpdateCheckArmed() || portOverRoad() !== 'installers') return false
  const waited = new Promise<null>(resolve => startTimeout(() => resolve(null), START_LOOK_WITHIN_MS).unref?.())
  const check = await Promise.race([checkNewLine(), waited])
  return check !== null && check.state === 'available'
}

type NewLineRelease = { tag: string; version: string; release: ChannelRelease }

function newestNewLine(releases: readonly ChannelRelease[]): NewLineRelease | null {
  let best: { tag: string; version: PrivateVersion; release: ChannelRelease } | null = null
  for (const release of releases) {
    if (release.isDraft) continue
    const tagged = NEW_LINE_TAG.exec(release.tagName)
    const version = tagged === null ? null : parsePrivateVersion(tagged[1]!)
    if (version === null || version.major < NEW_LINE_MAJOR) continue
    if (best === null || comparePrivateVersions(version, best.version) > 0) best = { tag: release.tagName, version, release }
  }
  return best === null ? null : { tag: best.tag, version: formatPrivateVersion(best.version), release: best.release }
}

export type NewLineCheck =
  | { state: 'available'; tag: string; version: string; channelRepo: string; road: ChannelRoadName }
  | { state: 'not-yet'; channelRepo: string; road: ChannelRoadName }
  | { state: 'access-unavailable'; access: ChannelAccessRefusal }

export async function checkNewLine(): Promise<NewLineCheck> {
  const slug = channelRepoSlug()
  const listed = await listEveryRelease(slug)
  if (listed.state !== 'ok') return { state: 'access-unavailable', access: listed.access }
  const pick = newestNewLine(listed.releases)
  return pick === null
    ? { state: 'not-yet', channelRepo: slug, road: listed.road }
    : { state: 'available', tag: pick.tag, version: pick.version, channelRepo: slug, road: listed.road }
}

export type PortOverRoad = 'installers' | 'npm' | 'homebrew' | 'nix'

export type PortOverOutcome =
  | { state: 'ported'; road: PortOverRoad; from: string; to: string; command: string }
  | { state: 'not-yet'; road: PortOverRoad; note: string }
  | { state: 'by-hand'; road: PortOverRoad; note: string }
  | { state: 'refused'; road: PortOverRoad; stage: string; reason: string; remedy: string }

export interface PortOverSink {
  step: (words: string) => void
  output: 'inherit' | ((line: string) => void)
}

export function portOverRoad(): PortOverRoad {
  const provenance = resolveInstallProvenance()
  if (provenance.kind === 'nix') return 'nix'
  if (provenance.kind === 'homebrew') return 'homebrew'
  if (provenance.kind === 'npm') return 'npm'
  return npmWrapperOnPath(commandOnPath(resolveLayoutRoots())) === null ? 'installers' : 'npm'
}

export async function portOver(sink: PortOverSink, opts: { allowUnsigned?: boolean } = {}): Promise<PortOverOutcome> {
  const outcome = await portOverBy(portOverRoad(), sink, opts)
  if (outcome.state !== 'ported') return outcome
  const door = keptDoorPort()
  await endDaemons(door)
  if (door !== null) await openDoorOfNewMercury(outcome.command, door)
  return outcome
}

function keptDoorPort(): number | null {
  try {
    const record = readDoorRecord(familyDoorFolder())
    return record !== null && record.on && record.agreedAt !== null ? doorPortOf(record) : null
  } catch (error) {
    passedOver(error)
    return null
  }
}

async function openDoorOfNewMercury(command: string, port: number): Promise<void> {
  const home = homedir()
  const spec = shellBinarySpec(command, ['daemon', 'run', process.platform === 'win32' ? `"${home}"` : home], hostEnv().ComSpec)
  const child = spawn(spec.file, spec.args, {
    cwd: home,
    detached: true,
    stdio: 'ignore',
    env: handedEnv(),
    windowsHide: true,
    ...(spec.windowsVerbatimArguments ? { windowsVerbatimArguments: true } : {}),
  })
  child.once('error', passedOver)
  child.unref()
  for (const until = Date.now() + DOOR_OPENS_WITHIN_MS; Date.now() < until && !(await listensAt(port)); ) await sleep(DOOR_LOOK_EVERY_MS)
}

async function endDaemons(door: number | null): Promise<void> {
  const own = getMercuryHome()
  const running = await readDaemonState()
  await Promise.all([
    stopEveryDaemon(DAEMONS_END_WITHIN_MS),
    ...familyHomes()
      .filter(member => member.home !== own)
      .map(member => daemonControlRpc({ op: 'shutdown', reapWorkers: true }, { timeoutMs: DAEMONS_END_WITHIN_MS, daemonDir: join(member.home, 'daemon') })),
  ])
  const stillThere = async (): Promise<boolean> => (running !== null && isProcessAlive(running.pid)) || (door !== null && (await listensAt(door)))
  for (const until = Date.now() + DAEMONS_END_WITHIN_MS; Date.now() < until && (await stillThere()); ) await sleep(DOOR_LOOK_EVERY_MS)
}

function portOverBy(road: PortOverRoad, sink: PortOverSink, opts: { allowUnsigned?: boolean }): Promise<PortOverOutcome> | PortOverOutcome {
  switch (road) {
    case 'nix':
      return { state: 'by-hand', road, note: `Nix owns this install: ${NIX_UPDATE_WORDS}, to the new Mercury` }
    case 'homebrew':
      return installerRoad(road, 'Homebrew', HOMEBREW_UPGRADE_COMMAND, sink)
    case 'npm':
      return installerRoad(road, 'npm', NPM_PORT_OVER_COMMAND, sink)
    case 'installers':
      return installersRoad(sink, opts.allowUnsigned === true)
  }
}

function handedEnv(): NodeJS.ProcessEnv {
  return scrubSessionEnvStamps(subprocessEnv()).env
}

function run(spec: { file: string; args: readonly string[]; windowsVerbatimArguments?: boolean }, output: PortOverSink['output']): Promise<{ code: number | null; error?: string }> {
  return new Promise(resolve => {
    const piped = output !== 'inherit'
    const child = spawn(spec.file, spec.args, {
      stdio: ['ignore', piped ? 'pipe' : 'inherit', piped ? 'pipe' : 'inherit'],
      env: handedEnv(),
      windowsHide: true,
      ...(spec.windowsVerbatimArguments ? { windowsVerbatimArguments: true } : {}),
    })
    if (piped) {
      for (const stream of [child.stdout, child.stderr]) {
        if (stream) createInterface({ input: stream }).on('line', line => output(line))
      }
    }
    child.once('error', error => resolve({ code: null, error: error.message }))
    child.once('close', code => resolve({ code }))
  })
}

async function installerRoad(road: 'npm' | 'homebrew', name: string, command: string, sink: PortOverSink): Promise<PortOverOutcome> {
  const from = MACRO.VERSION
  sink.step(`running ${command}`)
  const ran = await run(shellCommandSpec(command.split(' '), hostEnv().ComSpec), sink.output)
  if (ran.code !== 0) {
    return {
      state: 'refused',
      road,
      stage: name,
      reason: ran.error !== undefined ? `\`${command}\` could not run (${ran.error})` : `\`${command}\` exited ${ran.code}`,
      remedy: 'its own words are above; `mercury update` runs it again',
    }
  }
  const after = readVersionAfterUpgrade(resolveLayoutRoots(), resolveInstallProvenance())
  if (after.state !== 'read') {
    return { state: 'refused', road, stage: name, reason: `\`${command}\` finished, but the \`mercury\` your shell runs did not answer with its version`, remedy: '`mercury update` runs it again' }
  }
  if ((parsePrivateVersion(after.version)?.major ?? 0) < NEW_LINE_MAJOR) {
    return { state: 'not-yet', road, note: `${name} still ships Mercury ${after.version}; \`mercury update\` moves over once it ships the new Mercury` }
  }
  return { state: 'ported', road, from, to: after.version, command: after.command }
}

export function startNewMercury(command: string): number {
  const env = scrubSessionEnvStamps(hostEnv()).env
  if (process.platform !== 'win32' && typeof process.execve === 'function') process.execve(command, [command], env)
  const spec = shellBinarySpec(command, [], hostEnv().ComSpec)
  const ran = spawnSync(spec.file, spec.args, { stdio: 'inherit', env, ...(spec.windowsVerbatimArguments ? { windowsVerbatimArguments: true } : {}) })
  return ran.status ?? 1
}

function newStableCommand(isWindows: boolean): string {
  if (!isWindows) return join(homedir(), '.local', 'bin', 'mercury')
  return join(hostEnv().LOCALAPPDATA || join(homedir(), 'AppData', 'Local'), NEW_LINE_WINDOWS_FOLDER, 'bin', 'mercury.cmd')
}

function installArgs(allowUnsigned: boolean): string[] {
  const given = (flagEnv('MERCURY_INSTALL_ARGS') ?? '').split(/\s+/).filter(arg => arg !== '')
  return allowUnsigned && !given.includes('--allow-unsigned') ? [...given, '--allow-unsigned'] : given
}

function sha256Of(path: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const hash = createHash('sha256')
    createReadStream(path)
      .on('error', reject)
      .on('data', chunk => hash.update(chunk))
      .on('end', () => resolve(hash.digest('hex')))
  })
}

async function versionAnswer(command: string): Promise<string | null> {
  let printed = ''
  const ran = await run(shellBinarySpec(command, ['--version'], hostEnv().ComSpec), line => {
    printed += `${line}\n`
  })
  return ran.code === 0 ? (VERSION_ANSWER.exec(printed)?.[1] ?? null) : null
}

async function installersRoad(sink: PortOverSink, allowUnsigned: boolean): Promise<PortOverOutcome> {
  const road = 'installers'
  const from = MACRO.VERSION
  const refused = (stage: string, reason: string, remedy: string): PortOverOutcome => ({ state: 'refused', road, stage, reason, remedy })
  const roots = resolveLayoutRoots()
  const slug = channelRepoSlug()
  sink.step(`reading ${slug}`)
  const listed = await listEveryRelease(slug)
  if (listed.state !== 'ok') return refused('channel', listed.access.note, listed.access.remedy)
  const pick = newestNewLine(listed.releases)
  if (pick === null) return { state: 'not-yet', road, note: `the new Mercury is not on ${slug} yet; \`mercury update\` moves over once it is` }
  const target = releaseTargetFor(process.platform, process.arch)
  if (target === null) return refused('platform', `the new Mercury has no archive for ${process.platform}/${process.arch}`, 'build it from its source')
  const asset = archiveNameFor(pick.version, target)
  if (!pick.release.assetNames.includes(asset)) return refused('release', `${pick.tag} has no ${asset}`, 'the release is incomplete; `mercury update` tries again')
  if (!pick.release.assetNames.includes(CHECKSUM_MANIFEST_NAME)) return refused('release', `${pick.tag} has no ${CHECKSUM_MANIFEST_NAME}`, 'the release is incomplete; `mercury update` tries again')
  const ceilings = updateCeilings()
  const staging = mkdtempSync(join(tmpdir(), 'mercury-port-over-'))
  try {
    sink.step(`downloading ${asset}`)
    const fetched = await downloadChannelAssets(
      listed.road,
      slug,
      pick.tag,
      [
        { name: asset, url: pick.release.assetUrls?.[asset] ?? null, maxBytes: ceilings.archiveBytes },
        { name: CHECKSUM_MANIFEST_NAME, url: pick.release.assetUrls?.[CHECKSUM_MANIFEST_NAME] ?? null, maxBytes: ceilings.checksumManifestBytes },
      ],
      staging,
    )
    if (fetched.state !== 'ok') return refused('download', fetched.note, fetched.remedy)
    sink.step('checking')
    const archive = join(staging, asset)
    const looked = lookupChecksum(readFileSync(join(staging, CHECKSUM_MANIFEST_NAME), 'utf8'), asset)
    if (looked.state !== 'ok') return refused('checksum', `${CHECKSUM_MANIFEST_NAME} has no single line for ${asset}`, 'the release is inconsistent; nothing was installed')
    const got = await sha256Of(archive)
    if (got !== looked.sha256) return refused('checksum', `SHA-256 mismatch for ${asset} (expected ${looked.sha256.slice(0, 12)}…, got ${got.slice(0, 12)}…)`, 'nothing was installed; `mercury update` downloads it again')
    sink.step('unpacking')
    const unpacked = join(staging, 'unpacked')
    const extracted = await extractArchive(archive, unpacked, roots.isWindows, ceilings)
    if (extracted.state === 'refused') return refused('unpack', extracted.reason, 'nothing was installed')
    if (extracted.state !== 'ok') return refused('unpack', extracted.note, 'nothing was installed; `mercury update` tries again')
    const launcher = join(unpacked, 'mercury', roots.isWindows ? 'mercury.cmd' : 'mercury')
    if (!existsSync(launcher)) return refused('unpack', `the archive has no launcher at mercury/${roots.isWindows ? 'mercury.cmd' : 'mercury'}`, 'nothing was installed')
    sink.step(`installing Mercury ${pick.version}`)
    const installed = await run(shellBinarySpec(launcher, ['install', '--force', ...installArgs(allowUnsigned)], hostEnv().ComSpec), sink.output)
    if (installed.code !== 0) {
      return refused('install', installed.error !== undefined ? `its \`mercury install\` could not run (${installed.error})` : `its \`mercury install\` exited ${installed.code}`, 'its own words are above; Mercury 1.1 stays as it was')
    }
    const command = newStableCommand(roots.isWindows)
    const answered = existsSync(command) ? await versionAnswer(command) : null
    if (answered === null || (parsePrivateVersion(answered)?.major ?? 0) < NEW_LINE_MAJOR) {
      return refused('install', `${command} does not answer as the new Mercury`, 'Mercury 1.1 stays as it was; `mercury update` tries again')
    }
    retireShimSet(roots)
    return { state: 'ported', road, from, to: answered, command }
  } catch (error) {
    return refused('install', errorMessage(error), 'Mercury 1.1 stays as it was; `mercury update` tries again')
  } finally {
    rmSync(staging, { recursive: true, force: true })
  }
}
