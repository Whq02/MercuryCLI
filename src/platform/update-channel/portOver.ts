import { spawn, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { createReadStream, existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { lstat, readdir, readFile, rm, stat } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { createInterface } from 'node:readline'
import { hostEnv } from '../environment/hostEnv.js'
import { subprocessEnv } from '../processes/subprocessEnv.js'
import { shellBinarySpec } from '../host-os/spawn.js'
import { flagEnv } from '../substrate/flagRegistry.js'
import { scrubSessionEnvStamps } from '../substrate/envStamps.js'
import { errorMessage } from '../errors/errors.js'
import { passedOver } from '../errors/passedOver.js'
import { sleep } from '../async/sleep.js'
import { startInterval, startTimeout, stopInterval } from '../async/timers.js'
import { familyHomes } from '../profiles/profiles.js'
import { canonicalHomeSpelling, defaultMercuryHome, getMercuryHome } from '../environment/envUtils.js'
import { daemonControlRpc, readDaemonState } from '../../daemon/control/controlSocket.js'
import { isProcessAlive } from '../../daemon/control/ownerWatch.js'
import { stopEveryDaemon } from '../../daemon/control/stopDaemons.js'
import { doorPortOf, listensAt } from '../../daemon/phone-door/place.js'
import { familyDoorFolder, readDoorRecord } from '../../daemon/phone-door/record.js'
import { verifyArchiveSignature } from './artifactSigning.js'
import { CHECKSUM_MANIFEST_NAME, comparePrivateVersions, formatPrivateVersion, lookupChecksum, parsePrivateVersion, type ChannelRelease, type PrivateVersion } from './channelCore.js'
import { channelRepoSlug, downloadChannelAssets, listEveryRelease, type ChannelAccessRefusal, type ChannelRoadName } from './channelTransport.js'
import { archiveNameFor, releaseTargetFor } from './releaseTarget.js'
import { updateCeilings } from './archiveListing.js'
import { extractArchive } from './updateService.js'
import { resolveLayoutRoots, retireShimSet, shimStatus, type LayoutRoots } from './installLayout.js'
import { commandOnPath, npmWrapperOnPath } from './installPath.js'
import { NIX_UPDATE_WORDS, resolveInstallProvenance } from './installProvenance.js'
import { notedCommand, noteNewMercury, readNewMercuryNote } from './newMercuryNote.js'
import { quietUpdateCheckArmed } from './quietUpdateNotice.js'
import { trustedSigningKeys } from './signingTrust.js'

const NEW_LINE_MAJOR = 2
const NEW_LINE_TAG = /^v?(\d+\.\d+\.\d+)$/
const NEW_LINE_WINDOWS_FOLDER = 'Quicksilver'
const VERSION_ANSWER = /Mercury (\d+\.\d+\.\d+(?:-[0-9A-Za-z.]+)?)/
const START_LOOK_WITHIN_MS = 3000
const DAEMONS_END_WITHIN_MS = 12_000
const DOOR_OPENS_WITHIN_MS = 20_000
const DOOR_LOOK_EVERY_MS = 200
const PROGRESS_EVERY_MS = 150
const STAGING_PREFIX = 'mercury-port-over-'
const STAGING_OWNER = 'owner'
const STAGING_OUTLIVED_MS = 24 * 60 * 60 * 1000
const OLD_LINE_PINS = new Set(['MERCURY_VERSIONS_DIR', 'MERCURY_CONFIG_DIR', 'MERCURY_HOME'])

function inFirstHome(): boolean {
  return getMercuryHome() === canonicalHomeSpelling(defaultMercuryHome())
}

export function portsOver(): boolean {
  return resolveInstallProvenance().kind !== 'development' && inFirstHome()
}

export function movedTo(): string | null {
  const command = notedCommand()
  return command !== null && shimStatus(resolveLayoutRoots()) !== 'managed' ? command : null
}

export function handsOverTo(): string | null {
  const { kind } = resolveInstallProvenance()
  return (kind === 'homebrew' || kind === 'npm') && inFirstHome() ? movedTo() : null
}

async function removeLeftStagings(): Promise<void> {
  const names = await readdir(tmpdir()).catch(() => [])
  for (const name of names) {
    if (!name.startsWith(STAGING_PREFIX)) continue
    const folder = join(tmpdir(), name)
    const owner = join(folder, STAGING_OWNER)
    try {
      const found = await lstat(folder)
      if (!found.isDirectory() || (process.getuid !== undefined && found.uid !== process.getuid())) continue
      const pid = Number(await readFile(owner, 'utf8'))
      if (Number.isInteger(pid) && isProcessAlive(pid) && Date.now() - (await stat(owner)).mtimeMs < STAGING_OUTLIVED_MS) continue
      await rm(folder, { recursive: true, force: true })
    } catch (error) {
      passedOver(error)
    }
  }
}

export async function newMercuryAtStart(): Promise<string | null> {
  if (!portsOver() || portOverRoad() === 'nix') return null
  void removeLeftStagings()
  const note = readNewMercuryNote()
  if (note.answer === 'no' || movedTo() !== null) return null
  if (note.seen !== undefined) return note.seen
  if (!quietUpdateCheckArmed()) return null
  const waited = new Promise<null>(resolve => startTimeout(() => resolve(null), START_LOOK_WITHIN_MS).unref?.())
  const check = await Promise.race([checkNewLine(), waited])
  if (check === null || check.state !== 'available') return null
  noteNewMercury({ seen: check.version })
  return check.version
}

export function answerNo(): void {
  noteNewMercury({ answer: 'no' })
}

export function movedWords(moved: { to: string; unfinished: readonly string[] }): string {
  const sentences = moved.unfinished.map(words => `${words.charAt(0).toUpperCase()}${words.slice(1)}.`)
  return [`Mercury ${moved.to} is installed. Type \`mercury\` to start it.`, 'It takes over your settings and sign-ins when it starts.', ...sentences, ''].join('\n')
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
  | { state: 'ported'; road: PortOverRoad; from: string; to: string; command: string; unfinished: string[] }
  | { state: 'not-yet'; road: PortOverRoad; note: string }
  | { state: 'by-hand'; road: PortOverRoad; note: string }
  | { state: 'refused'; road: PortOverRoad; stage: string; reason: string; remedy: string; holds: string }

export interface PortOverSink {
  step: (words: string) => void
  output: 'inherit' | ((line: string) => void)
  progress?: (got: number, of: number | null) => void
}

export function portOverRoad(): PortOverRoad {
  const provenance = resolveInstallProvenance()
  if (provenance.kind === 'nix') return 'nix'
  if (provenance.kind === 'homebrew') return 'homebrew'
  if (provenance.kind === 'npm') return 'npm'
  return npmWrapperOnPath(commandOnPath(resolveLayoutRoots())) === null ? 'installers' : 'npm'
}

export async function portOver(sink: PortOverSink, opts: { allowUnsigned?: boolean } = {}): Promise<PortOverOutcome> {
  const road = portOverRoad()
  const outcome: PortOverOutcome =
    road === 'nix' ? { state: 'by-hand', road, note: `Nix owns this install: ${NIX_UPDATE_WORDS}, to the new Mercury` } : await archiveRoad(road, sink, opts.allowUnsigned === true)
  if (outcome.state !== 'ported') return outcome
  noteNewMercury({ command: outcome.command, version: outcome.to })
  try {
    const door = keptDoorPort()
    const running = await readDaemonState()
    if (running !== null || door !== null) sink.step(`ending the background daemon of Mercury ${MACRO.VERSION}`)
    if (!(await endDaemons(running?.pid ?? null, door))) {
      outcome.unfinished.push(`the background daemon of Mercury ${MACRO.VERSION} did not end${running === null ? '' : ` (process ${running.pid})`}${door === null ? '' : ` and may still hold the phone's door on port ${door}`}`)
    } else if (door !== null) {
      sink.step("opening the phone's door in the new Mercury")
      if (!(await openDoorOfNewMercury(outcome.command, door))) outcome.unfinished.push(`the phone's door did not open in the new Mercury on port ${door}`)
    }
  } catch (error) {
    outcome.unfinished.push(`the background daemon of Mercury ${MACRO.VERSION} was not ended (${errorMessage(error)})`)
  }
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

async function openDoorOfNewMercury(command: string, port: number): Promise<boolean> {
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
  return listensAt(port)
}

async function endDaemons(running: number | null, door: number | null): Promise<boolean> {
  const own = getMercuryHome()
  await Promise.all([
    stopEveryDaemon(DAEMONS_END_WITHIN_MS),
    ...familyHomes()
      .filter(member => member.home !== own)
      .map(member => daemonControlRpc({ op: 'shutdown', reapWorkers: true }, { timeoutMs: DAEMONS_END_WITHIN_MS, daemonDir: join(member.home, 'daemon') })),
  ])
  const stillThere = async (): Promise<boolean> => (running !== null && isProcessAlive(running)) || (door !== null && (await listensAt(door)))
  for (const until = Date.now() + DAEMONS_END_WITHIN_MS; Date.now() < until && (await stillThere()); ) await sleep(DOOR_LOOK_EVERY_MS)
  return !(await stillThere())
}

function withoutOldPins(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  return Object.fromEntries(Object.entries(env).filter(([name]) => !OLD_LINE_PINS.has(name.toUpperCase())))
}

function handedEnv(): NodeJS.ProcessEnv {
  return withoutOldPins(scrubSessionEnvStamps(subprocessEnv()).env)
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

export function startNewMercury(command: string, args: readonly string[]): number {
  const env = { ...withoutOldPins(scrubSessionEnvStamps(hostEnv()).env), MERCURY_MOVED_FROM: MACRO.VERSION }
  if (process.platform !== 'win32' && typeof process.execve === 'function') process.execve(command, [command, ...args], env)
  const spec = shellBinarySpec(command, [...args], hostEnv().ComSpec)
  const ran = spawnSync(spec.file, spec.args, { stdio: 'inherit', env, ...(spec.windowsVerbatimArguments ? { windowsVerbatimArguments: true } : {}) })
  return ran.status ?? 1
}

function newStableCommand(isWindows: boolean): string {
  if (!isWindows) return join(homedir(), '.local', 'bin', 'mercury')
  return join(hostEnv().LOCALAPPDATA || join(homedir(), 'AppData', 'Local'), NEW_LINE_WINDOWS_FOLDER, 'bin', 'mercury.cmd')
}

function forwardOldCommands(oldCommand: string, command: string): void {
  const native = join(dirname(command), 'mercury.exe').replaceAll('\\', '/')
  try {
    writeFileSync(oldCommand, ['@echo off', `"${command}" %*`, ''].join('\r\n'))
    writeFileSync(join(dirname(oldCommand), 'mercury'), `#!/bin/sh\nexec "${native}" "$@"\n`)
  } catch (error) {
    passedOver(error)
  }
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

async function oldLineNow(roots: LayoutRoots): Promise<string> {
  const stays = `Mercury ${MACRO.VERSION} stays as it was`
  const managed = resolveInstallProvenance().kind === 'managed'
  const found = commandOnPath(roots)
  const typed = found.state !== 'absent' ? found.resolved : managed ? roots.shimPath : null
  if (typed === null) return stays
  const answers = existsSync(typed) ? await versionAnswer(typed) : null
  if (answers === MACRO.VERSION) return stays
  const back = managed ? `: \`${join(roots.versionsDir, MACRO.VERSION, roots.isWindows ? 'mercury.cmd' : 'mercury')} install --force\` puts Mercury ${MACRO.VERSION} back` : ''
  return `${typed} ${answers === null ? 'does not answer now' : `answers Mercury ${answers} now`}${back}`
}

async function archiveRoad(road: Exclude<PortOverRoad, 'nix'>, sink: PortOverSink, allowUnsigned: boolean): Promise<PortOverOutcome> {
  const from = MACRO.VERSION
  const refused = (stage: string, reason: string, remedy: string, holds = `Mercury ${from} stays as it was`): PortOverOutcome => ({ state: 'refused', road, stage, reason, remedy, holds })
  const roots = resolveLayoutRoots()
  const slug = channelRepoSlug()
  sink.step(`reading the release list of ${slug}`)
  const listed = await listEveryRelease(slug)
  if (listed.state !== 'ok') return refused('release list', listed.access.note, listed.access.remedy)
  const pick = newestNewLine(listed.releases)
  if (pick === null) return { state: 'not-yet', road, note: `the new Mercury is not on ${slug} yet; \`mercury update\` moves over once it is` }
  const target = releaseTargetFor(process.platform, process.arch)
  if (target === null) return refused('platform', `the new Mercury has no archive for ${process.platform}/${process.arch}`, 'build it from its source')
  const asset = archiveNameFor(pick.version, target)
  if (!pick.release.assetNames.includes(asset)) return refused('release', `${pick.tag} has no ${asset}`, 'the release is incomplete; `mercury update` tries again')
  if (!pick.release.assetNames.includes(CHECKSUM_MANIFEST_NAME)) return refused('release', `${pick.tag} has no ${CHECKSUM_MANIFEST_NAME}`, 'the release is incomplete; `mercury update` tries again')
  const signature = `${asset}.sig`
  const signed = pick.release.assetNames.includes(signature)
  if (!signed && !allowUnsigned) return refused('signature', `${pick.tag} has no ${signature}, so nothing vouches for ${asset}`, 'nothing was downloaded; `mercury update` tries again')
  const ceilings = updateCeilings()
  await removeLeftStagings()
  const staging = mkdtempSync(join(tmpdir(), STAGING_PREFIX))
  try {
    writeFileSync(join(staging, STAGING_OWNER), String(process.pid))
    sink.step(`downloading ${asset}`)
    const archive = join(staging, asset)
    const size = pick.release.assetSizes?.[asset] ?? null
    const progress = sink.progress
    const watch = progress === undefined ? null : startInterval(() => progress(statSync(archive, { throwIfNoEntry: false })?.size ?? 0, size), PROGRESS_EVERY_MS)
    const fetched = await downloadChannelAssets(
      listed.road,
      slug,
      pick.tag,
      [
        { name: asset, url: pick.release.assetUrls?.[asset] ?? null, maxBytes: ceilings.archiveBytes },
        { name: CHECKSUM_MANIFEST_NAME, url: pick.release.assetUrls?.[CHECKSUM_MANIFEST_NAME] ?? null, maxBytes: ceilings.checksumManifestBytes },
        ...(signed ? [{ name: signature, url: pick.release.assetUrls?.[signature] ?? null, maxBytes: ceilings.checksumManifestBytes }] : []),
      ],
      staging,
    ).finally(() => {
      if (watch !== null) stopInterval(watch)
    })
    if (fetched.state !== 'ok') return refused('download', fetched.note, fetched.remedy)
    sink.step('checking the download')
    const looked = lookupChecksum(readFileSync(join(staging, CHECKSUM_MANIFEST_NAME), 'utf8'), asset)
    if (looked.state !== 'ok') return refused('checksum', `${CHECKSUM_MANIFEST_NAME} has no single line for ${asset}`, 'the release is inconsistent; nothing was installed')
    const got = await sha256Of(archive)
    if (got !== looked.sha256) return refused('checksum', `SHA-256 mismatch for ${asset} (expected ${looked.sha256.slice(0, 12)}…, got ${got.slice(0, 12)}…)`, 'nothing was installed; `mercury update` downloads it again')
    if (signed) {
      sink.step('checking the signature')
      const verdict = verifyArchiveSignature(readFileSync(join(staging, signature), 'utf8'), asset, got, trustedSigningKeys())
      if (verdict.state !== 'signed') {
        const reason = verdict.state === 'unrecognized-key' ? `${signature} is signed by key ${verdict.keyId}, which is not a Mercury release key` : `${signature} does not vouch for the downloaded ${asset}: ${verdict.note}`
        return refused('signature', reason, 'nothing was unpacked and nothing was run; `mercury update` tries again')
      }
    } else {
      sink.step(`${pick.tag} has no ${signature}: going on unsigned, as --allow-unsigned says`)
    }
    sink.step('unpacking')
    const unpacked = join(staging, 'unpacked')
    const extracted = await extractArchive(archive, unpacked, roots.isWindows, ceilings)
    if (extracted.state === 'refused') return refused('unpack', extracted.reason, 'nothing was installed')
    if (extracted.state !== 'ok') return refused('unpack', extracted.note, 'nothing was installed; `mercury update` tries again')
    const launcher = join(unpacked, 'mercury', roots.isWindows ? 'mercury.cmd' : 'mercury')
    if (!existsSync(launcher)) return refused('unpack', `the archive has no launcher at mercury/${roots.isWindows ? 'mercury.cmd' : 'mercury'}`, 'nothing was installed')
    sink.step(`installing Mercury ${pick.version}`)
    const { output } = sink
    let said = ''
    const installed = await run(
      shellBinarySpec(launcher, ['install', '--force', ...installArgs(allowUnsigned)], hostEnv().ComSpec),
      output === 'inherit'
        ? output
        : line => {
            if (/^\S/.test(line)) said = line.trim()
            output(line)
          },
    )
    const itsWords = output === 'inherit' ? '; its own words are above' : said === '' ? '' : ` and said: ${said}`
    const complaint = installed.error !== undefined ? `its \`mercury install\` could not run (${installed.error})` : installed.code !== 0 ? `its \`mercury install\` exited ${installed.code}${itsWords}` : null
    const command = newStableCommand(roots.isWindows)
    const answered = existsSync(command) ? await versionAnswer(command) : null
    if (answered === null || (parsePrivateVersion(answered)?.major ?? 0) < NEW_LINE_MAJOR) {
      const holds = await oldLineNow(roots)
      return refused('install', complaint ?? `${command} does not answer as the new Mercury`, `${holds}; \`mercury update\` tries again`, holds)
    }
    if (roots.isWindows) {
      retireShimSet(roots)
      forwardOldCommands(roots.shimPath, command)
    }
    return { state: 'ported', road, from, to: answered, command, unfinished: complaint === null ? [] : [complaint] }
  } catch (error) {
    const holds = await oldLineNow(roots)
    return refused('install', errorMessage(error), `${holds}; \`mercury update\` tries again`, holds)
  } finally {
    rmSync(staging, { recursive: true, force: true })
  }
}
