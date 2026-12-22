import { spawn, spawnSync, type ChildProcess } from 'node:child_process'
import { createHash } from 'node:crypto'
import { createReadStream, existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { lstat, readdir, readFile, rm } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { createInterface } from 'node:readline'
import { hostEnv } from '../environment/hostEnv.js'
import { subprocessEnv } from '../processes/subprocessEnv.js'
import { registerCleanup } from '../processes/cleanupRegistry.js'
import { holdShutdown, isShuttingDown } from '../processes/gracefulShutdown.js'
import { endProcessGroupOnly, win32TaskkillCommand } from '../processes/processGroup.js'
import { shellBinarySpec } from '../host-os/spawn.js'
import { flagEnv } from '../substrate/flagRegistry.js'
import { scrubSessionEnvStamps } from '../substrate/envStamps.js'
import { errorMessage } from '../errors/errors.js'
import { passedOver } from '../errors/passedOver.js'
import { sleep } from '../async/sleep.js'
import { startImmediate, startInterval, startTimeout, stopInterval, stopTimeout } from '../async/timers.js'
import { currentProfileWord, holdProfileCommands, homesOnThisMachine, releaseProfileCommand } from '../profiles/profiles.js'
import { getMercuryHome } from '../environment/envUtils.js'
import { daemonControlRpc } from '../../daemon/control/controlSocket.js'
import { getProcessStartTokenAsync, isProcessAlive } from '../../daemon/control/ownerWatch.js'
import { doorPortOf, listensAt } from '../../daemon/phone-door/place.js'
import { familyDoorFolder, readDoorRecord } from '../../daemon/phone-door/record.js'
import { verifyArchiveSignature } from './artifactSigning.js'
import { CHECKSUM_MANIFEST_NAME, comparePrivateVersions, formatPrivateVersion, lookupChecksum, parsePrivateVersion, type ChannelRelease, type PrivateVersion } from './channelCore.js'
import { channelListWords, channelRepoSlug, downloadChannelAssets, listEveryRelease, type ChannelAccessRefusal, type ChannelRoadName } from './channelTransport.js'
import { archiveNameFor, releaseTargetFor } from './releaseTarget.js'
import { updateCeilings } from './archiveListing.js'
import { extractArchive } from './updateService.js'
import { powershellEntryIsMercurys, resolveLayoutRoots, retireShimSet, shimStatus, SHIM_MARKER_FAMILY, WIN32_NATIVE_COMMAND, WIN32_POWERSHELL_ENTRY, type LayoutRoots } from './installLayout.js'
import { commandOnPath, npmWrapperOnPath } from './installPath.js'
import { NIX_UPDATE_WORDS, resolveInstallProvenance } from './installProvenance.js'
import { firstHome, forgetMove, notedCommand, notePath, noteNewMercury, readNewMercuryNote } from './newMercuryNote.js'
import { quietUpdateCheckArmed } from './quietUpdateNotice.js'
import { trustedSigningKeys } from './signingTrust.js'

const NEW_LINE_MAJOR = 2
const NEW_LINE_TAG = /^v?(\d+\.\d+\.\d+)$/
const NEW_LINE_WINDOWS_FOLDER = 'Quicksilver'
const VERSION_ANSWER = /Mercury (\d+\.\d+\.\d+(?:-[0-9A-Za-z.]+)?)/
const CARRIES_PROFILES = 'profiles-of-1.1'
const CARRIES_CHATS = 'chats-and-memory-of-1.1'
const CARRIES_OWN_FOLDER = 'own-folder-of-1.1'
const CARRIED_HOME_TAIL = /^(?:-[A-Za-z0-9][A-Za-z0-9_-]*|[2-9]|[1-9]\d{1,14})?$/
const NEW_DAEMON_ENDED = 'shutdown acknowledged'
const LOOK_EVERY_MS = 24 * 60 * 60 * 1000
const ANSWER_WITHIN_MS = 10_000
const INSTALLS_WITHIN_MS = 15 * 60 * 1000
const INSTALLER_ENDS_WITHIN_MS = 500
const INSTALL_FLAG = /^--[a-z][a-z-]*$/
const DAEMONS_END_WITHIN_MS = 12_000
const DOOR_OPENS_WITHIN_MS = 20_000
const DOOR_LOOK_EVERY_MS = 200
const PROGRESS_EVERY_MS = 150
const STAGING = /^\.port-over-(\d+)$/
const STAGING_OUTLIVED_MS = 24 * 60 * 60 * 1000
const INSTALLER_MARK = 'installer.pid'
const OLD_LINE_PINS = new Set(['MERCURY_VERSIONS_DIR', 'MERCURY_CONFIG_DIR', 'MERCURY_HOME'])
const HANDED_TO_THE_INSTALLER = new Set([
  'HOME',
  'USER',
  'LOGNAME',
  'SHELL',
  'PATH',
  'LANG',
  'LANGUAGE',
  'TERM',
  'COLORTERM',
  'TZ',
  'TMPDIR',
  'TEMP',
  'TMP',
  'USERPROFILE',
  'HOMEDRIVE',
  'HOMEPATH',
  'USERNAME',
  'USERDOMAIN',
  'LOCALAPPDATA',
  'APPDATA',
  'PROGRAMDATA',
  'PROGRAMFILES',
  'PROGRAMFILES(X86)',
  'SYSTEMROOT',
  'SYSTEMDRIVE',
  'WINDIR',
  'COMSPEC',
  'PATHEXT',
  'OS',
  'PROCESSOR_ARCHITECTURE',
  'NUMBER_OF_PROCESSORS',
  'HTTP_PROXY',
  'HTTPS_PROXY',
  'ALL_PROXY',
  'NO_PROXY',
  'SSL_CERT_FILE',
  'SSL_CERT_DIR',
])

function inFirstHome(): boolean {
  return getMercuryHome() === firstHome()
}

function newMercuryFindsThisHome(): boolean {
  const windows = process.platform === 'win32'
  const pin = flagEnv('MERCURY_CONFIG_DIR') ?? ''
  const user = (windows ? hostEnv().USERPROFILE : hostEnv().HOME) ?? ''
  if (pin === '' || user === '') return false
  const base = `${user}${windows ? '\\' : '/'}.mercury`
  const folded = (path: string): string => (windows ? path.replaceAll('/', '\\').toLowerCase() : path)
  return folded(pin.slice(0, base.length)) === folded(base) && CARRIED_HOME_TAIL.test(pin.slice(base.length))
}

function ownFolder(): boolean {
  return !inFirstHome() && !newMercuryFindsThisHome()
}

function carryOfThisHome(): string {
  return ownFolder() ? CARRIES_OWN_FOLDER : CARRIES_PROFILES
}

export function portsOver(): boolean {
  return resolveInstallProvenance().kind !== 'development'
}

export function movedTo(): string | null {
  const command = notedCommand()
  return command !== null && shimStatus(resolveLayoutRoots()) !== 'managed' ? command : null
}

function newMercuryHere(): string | null {
  const roots = resolveLayoutRoots()
  const managed = resolveInstallProvenance().kind === 'managed'
  if (managed && shimStatus(roots) === 'managed') return null
  const noted = [readNewMercuryNote().installed, notedCommand(), notedCommand(firstHome())].find(command => typeof command === 'string' && existsSync(command))
  if (noted !== undefined && noted !== null) return noted
  const stable = newStableCommand(roots.isWindows)
  return managed && shimStatus(roots) === 'foreign' && existsSync(stable) ? stable : null
}

function heldBack(): string | null {
  return inFirstHome() || notedCommand() !== null ? null : newMercuryHere()
}

export function handsOverTo(): string | null {
  const { kind } = resolveInstallProvenance()
  return kind === 'homebrew' || kind === 'npm' ? movedTo() : null
}

function installerRuns(staging: string): boolean {
  try {
    const pid = Number(readFileSync(join(staging, INSTALLER_MARK), 'utf8'))
    return Number.isInteger(pid) && pid > 1 && isProcessAlive(pid)
  } catch (error) {
    passedOver(error)
    return false
  }
}

async function removeLeftStagings(): Promise<void> {
  const { versionsDir } = resolveLayoutRoots()
  const names = await readdir(versionsDir).catch(() => [])
  for (const name of names) {
    const pid = Number(STAGING.exec(name)?.[1])
    if (!Number.isInteger(pid) || pid === process.pid) continue
    const folder = join(versionsDir, name)
    try {
      const found = await lstat(folder)
      if (!found.isDirectory() || (process.getuid !== undefined && found.uid !== process.getuid())) continue
      if ((isProcessAlive(pid) || installerRuns(folder)) && Date.now() - found.mtimeMs < STAGING_OUTLIVED_MS) continue
      await rm(folder, { recursive: true, force: true })
    } catch (error) {
      passedOver(error)
    }
  }
}

async function lookForNewLine(): Promise<void> {
  const since = Date.now() - (readNewMercuryNote().looked ?? 0)
  if (since >= 0 && since < LOOK_EVERY_MS) return
  try {
    const check = await checkNewLine()
    if (check.state === 'access-unavailable') return
    noteNewMercury({ looked: Date.now(), ...(check.state === 'update-available' ? { seen: check.version } : {}), ...(check.state === 'this-line' ? { ahead: check.version } : {}) })
  } catch (error) {
    passedOver(error)
  }
}

function newerThanThisBuild(version: string | undefined): boolean {
  const theirs = version === undefined ? null : parsePrivateVersion(version)
  const ours = parsePrivateVersion(MACRO.VERSION)
  return theirs !== null && ours !== null && comparePrivateVersions(theirs, ours) > 0
}

async function askWhetherCarried(command: string): Promise<void> {
  try {
    const version = await versionAnswer(command)
    if (version === null) return
    const carries = await carriesOf(command)
    if (carries.includes(carryOfThisHome())) noteNewMercury({ carries, seen: version })
  } catch (error) {
    passedOver(error)
  }
}

export type NewMercuryAsked = { version: string; installed: boolean; chats: boolean }

export function newMercuryAtStart(): NewMercuryAsked | null {
  if (!portsOver() || portOverRoad() === 'nix') return null
  void removeLeftStagings()
  if (!quietUpdateCheckArmed()) return null
  const note = readNewMercuryNote()
  if (note.answer === 'no' || movedTo() !== null) return null
  const installed = heldBack()
  if (installed !== null) {
    void askWhetherCarried(installed)
    const carries = note.carries ?? []
    return carries.includes(carryOfThisHome()) && note.seen !== undefined ? { version: note.seen, installed: true, chats: carries.includes(CARRIES_CHATS) } : null
  }
  if (ownFolder() || newMercuryHere() !== null) return null
  void lookForNewLine()
  return note.seen === undefined || newerThanThisBuild(note.ahead) ? null : { version: note.seen, installed: false, chats: false }
}

export function answerNo(): void {
  noteNewMercury({ answer: 'no' })
}

export async function versionOnTheList(): Promise<string | null> {
  try {
    const check = await checkNewLine()
    if (check.state !== 'update-available') return null
    noteNewMercury({ looked: Date.now(), seen: check.version })
    return check.version
  } catch (error) {
    passedOver(error)
    return null
  }
}

function homesOfThisMove(): string[] {
  return heldBack() === null ? homesOnThisMachine() : [getMercuryHome()]
}

export async function schedulesThatStay(): Promise<number> {
  try {
    const { waitingSchedules } = await import('./moveCuts.js')
    return waitingSchedules(homesOfThisMove())
  } catch (error) {
    passedOver(error)
    return 0
  }
}

export function staysWords(waiting: number): string | null {
  return waiting === 0 ? null : `${waiting} ${waiting === 1 ? 'schedule' : 'schedules'} will not run after the move.`
}

export async function anotherWindowWorks(): Promise<boolean> {
  try {
    const { turnAtWork } = await import('./moveCuts.js')
    return turnAtWork(homesOfThisMove())
  } catch (error) {
    passedOver(error)
    return false
  }
}

function spelt(path: string): string {
  const home = `${homedir()}/`
  const short = process.platform !== 'win32' && path.startsWith(home) ? `~/${path.slice(home.length)}` : path
  return /\s/.test(short) ? `"${short}"` : short
}

export function wayBack(): string {
  const roots = resolveLayoutRoots()
  if (resolveInstallProvenance().kind === 'managed') return `${spelt(join(roots.versionsDir, MACRO.VERSION, roots.isWindows ? 'mercury.cmd' : 'mercury'))} install --force`
  return `remove ${spelt(notePath())} and ${spelt(newStableCommand(roots.isWindows))}`
}

function staysForNow(): string {
  return `${spelt(getMercuryHome())} stays on Mercury ${MACRO.VERSION} for now: the new Mercury does not take over this home yet`
}

export async function staysOnThisLine(): Promise<string | null> {
  if (!ownFolder()) return null
  const installed = heldBack()
  return installed !== null && (await carriesOf(installed)).includes(CARRIES_OWN_FOLDER) ? null : staysForNow()
}

export function heldWords(held: readonly string[]): string {
  const all = held.length < 2 ? held.join('') : `${held.slice(0, -1).join(', ')} and ${held.at(-1)}`
  return `${all} ${held.length === 1 ? 'stays' : 'stay'} on ${MACRO.VERSION} for now`
}

export function takenOver(chats: boolean): string {
  return chats ? 'your settings, sign-ins, chats and memory' : 'your settings and sign-ins'
}

export function movedWords(moved: { to: string; word: string | null; held: readonly string[]; unfinished: readonly string[]; chats: boolean }): string {
  const sentences = moved.unfinished.map(words => `${words.charAt(0).toUpperCase()}${words.slice(1)}.`)
  return [
    `Mercury ${moved.to} is installed. ${moved.word === null ? 'Open this profile with its own command.' : `Type \`${moved.word}\` to start it.`}`,
    `It takes over ${takenOver(moved.chats)}.`,
    ...(moved.held.length === 0 ? [] : [`${heldWords(moved.held)}.`]),
    ...sentences,
    '',
  ].join('\n')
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

function aheadOnThisLine(releases: readonly ChannelRelease[]): string | null {
  const ours = parsePrivateVersion(MACRO.VERSION)
  if (ours === null) return null
  let best: PrivateVersion | null = null
  for (const release of releases) {
    const version = release.isDraft || !release.tagName.startsWith('v') ? null : parsePrivateVersion(release.tagName.slice(1))
    if (version === null || version.major !== ours.major || (ours.label === '' && version.label !== '')) continue
    if (comparePrivateVersions(version, best ?? ours) > 0) best = version
  }
  return best === null ? null : formatPrivateVersion(best)
}

export type NewLineCheck =
  | { state: 'update-available'; tag: string; version: string; channelRepo: string; road: ChannelRoadName }
  | { state: 'current'; channelRepo: string; road: ChannelRoadName }
  | { state: 'this-line'; version: string }
  | { state: 'access-unavailable'; access: ChannelAccessRefusal }

export async function checkNewLine(): Promise<NewLineCheck> {
  const slug = channelRepoSlug()
  const listed = await listEveryRelease(slug)
  if (listed.state !== 'ok') return { state: 'access-unavailable', access: listed.access }
  const ahead = aheadOnThisLine(listed.releases)
  if (ahead !== null) return { state: 'this-line', version: ahead }
  const pick = newestNewLine(listed.releases)
  return pick === null
    ? { state: 'current', channelRepo: slug, road: listed.road }
    : { state: 'update-available', tag: pick.tag, version: pick.version, channelRepo: slug, road: listed.road }
}

export type PortOverRoad = 'installers' | 'npm' | 'homebrew' | 'nix'

export type PortOverOutcome =
  | { state: 'ported'; road: PortOverRoad; from: string; to: string; command: string; word: string | null; held: string[]; unfinished: string[]; chats: boolean }
  | { state: 'not-yet'; road: PortOverRoad; note: string }
  | { state: 'by-hand'; road: PortOverRoad; note: string }
  | { state: 'this-line'; road: PortOverRoad; version: string }
  | { state: 'refused'; road: PortOverRoad; stage: string; reason: string; remedy: string; holds: string }

export type MoveStop = 'open' | 'changing' | 'closed'

export interface PortOverSink {
  step: (words: string, stop?: MoveStop) => void
  output: (line: string) => void
  failed?: (said: readonly string[]) => void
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
  if (road === 'nix') return { state: 'by-hand', road, note: `Nix owns this install: ${NIX_UPDATE_WORDS}, to the new Mercury` }
  const installed = heldBack()
  if (installed !== null) return handProfileOver(road, installed, sink)
  if (ownFolder()) {
    const check = await checkNewLine()
    return check.state === 'this-line' ? { state: 'this-line', road, version: check.version } : { state: 'not-yet', road, note: staysForNow() }
  }
  return archiveRoad(road, sink, opts.allowUnsigned === true)
}

async function leaveOldLine(outcome: PortOverOutcome & { state: 'ported' }, homes: readonly string[], sink: PortOverSink): Promise<void> {
  try {
    const door = keptDoorPort()
    const leaving = await daemonsOf(homes)
    if (leaving.length > 0) sink.step(`ending the background daemon of Mercury ${MACRO.VERSION}`, 'closed')
    const stayed = await endDaemons(homes, leaving)
    if (stayed.length > 0) {
      outcome.unfinished.push(`the background daemon of Mercury ${MACRO.VERSION} did not end (process ${stayed.join(', ')})${door === null ? '' : ` and may still hold the phone's door on port ${door}`}`)
    } else if (door !== null && !(await listensAt(door))) {
      sink.step("opening the phone's door in the new Mercury", 'closed')
      if (!(await openDoorOfNewMercury(outcome.command, door))) outcome.unfinished.push(`the phone's door did not open in the new Mercury on port ${door}`)
    }
  } catch (error) {
    outcome.unfinished.push(`the background daemon of Mercury ${MACRO.VERSION} was not ended (${errorMessage(error)})`)
  }
}

async function handProfileOver(road: PortOverRoad, command: string, sink: PortOverSink): Promise<PortOverOutcome> {
  const from = MACRO.VERSION
  const stays = `this profile stays on Mercury ${from}`
  sink.step('asking the new Mercury on this machine')
  const version = await versionAnswer(command)
  if (version === null) return { state: 'refused', road, stage: 'the new Mercury', reason: `${command} does not answer as the new Mercury`, remedy: `${stays}; \`mercury update\` in your first profile installs it again`, holds: stays }
  const carries = await carriesOf(command)
  if (!carries.includes(carryOfThisHome())) return { state: 'not-yet', road, note: ownFolder() ? staysForNow() : `Mercury ${version} on this machine does not carry profiles yet; ${stays} until it does` }
  sink.step('handing this profile to the new Mercury', 'changing')
  const word = releaseProfileCommand(resolveLayoutRoots()) ?? currentProfileWord()
  noteNewMercury({ command, version, carries })
  const outcome: PortOverOutcome & { state: 'ported' } = { state: 'ported', road, from, to: version, command, word, held: [], unfinished: [], chats: carries.includes(CARRIES_CHATS) }
  const own = [getMercuryHome()]
  const stayed = await endDaemons(own, await daemonsOf(own))
  if (stayed.length > 0) outcome.unfinished.push(`the background daemon of Mercury ${from} did not end (process ${stayed.join(', ')})`)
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
    env: withoutOldPins(scrubSessionEnvStamps(subprocessEnv()).env),
    windowsHide: true,
    ...(spec.windowsVerbatimArguments ? { windowsVerbatimArguments: true } : {}),
  })
  child.once('error', passedOver)
  child.unref()
  for (const until = Date.now() + DOOR_OPENS_WITHIN_MS; Date.now() < until && !(await listensAt(port)); ) await sleep(DOOR_LOOK_EVERY_MS)
  return listensAt(port)
}

type RunningDaemon = { pid: number; startToken: string | null }

async function daemonsOf(homes: readonly string[]): Promise<RunningDaemon[]> {
  const found: RunningDaemon[] = []
  for (const home of homes) {
    try {
      const state = JSON.parse(await readFile(join(home, 'daemon', 'daemon.json'), 'utf8')) as { pid?: unknown; startToken?: unknown }
      if (typeof state.pid !== 'number') continue
      const daemon = { pid: state.pid, startToken: typeof state.startToken === 'string' ? state.startToken : null }
      if (await stillRuns(daemon)) found.push(daemon)
    } catch (error) {
      passedOver(error)
    }
  }
  return found
}

async function stillRuns(daemon: RunningDaemon): Promise<boolean> {
  if (!isProcessAlive(daemon.pid)) return false
  if (daemon.startToken === null) return true
  const now = await getProcessStartTokenAsync(daemon.pid, daemon.startToken)
  return now === null || now === daemon.startToken
}

async function endDaemons(homes: readonly string[], running: readonly RunningDaemon[]): Promise<number[]> {
  const stop = (home: string): Promise<unknown> => daemonControlRpc({ op: 'shutdown', reapWorkers: true }, { timeoutMs: DAEMONS_END_WITHIN_MS, daemonDir: join(home, 'daemon') })
  await Promise.all(homes.map(stop))
  const stayed = async (): Promise<number[]> => {
    const alive: number[] = []
    for (const daemon of running) if (await stillRuns(daemon)) alive.push(daemon.pid)
    return alive
  }
  for (const until = Date.now() + DAEMONS_END_WITHIN_MS; Date.now() < until && (await stayed()).length > 0; ) await sleep(DOOR_LOOK_EVERY_MS)
  return stayed()
}

function withoutOldPins(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  return Object.fromEntries(Object.entries(env).filter(([name]) => !OLD_LINE_PINS.has(name.toUpperCase())))
}

function installerEnv(): NodeJS.ProcessEnv {
  return Object.fromEntries(
    Object.entries(hostEnv()).filter(([name]) => {
      const key = name.toUpperCase()
      return HANDED_TO_THE_INSTALLER.has(key) || key.startsWith('LC_') || key.startsWith('XDG_')
    }),
  )
}

type Ran = { code: number | null; error?: string; late?: true }

function end(child: ChildProcess, signal: NodeJS.Signals = 'SIGTERM'): void {
  if (child.pid === undefined) return
  if (process.platform !== 'win32') {
    endProcessGroupOnly(child.pid, signal)
    return
  }
  const { file, args } = win32TaskkillCommand(child.pid)
  spawn(file, args, { stdio: 'ignore', windowsHide: true }).once('error', passedOver)
}

function ended(child: ChildProcess | null): Promise<void> {
  if (child === null) return Promise.resolve()
  return new Promise(resolve => {
    const waited = startTimeout(() => {
      end(child, 'SIGKILL')
      resolve()
    }, INSTALLER_ENDS_WITHIN_MS)
    child.once('close', () => {
      stopTimeout(waited)
      resolve()
    })
    end(child)
  })
}

function run(spec: { file: string; args: readonly string[]; windowsVerbatimArguments?: boolean }, cwd: string, said: { out: (line: string) => void; err: (line: string) => void }, withinMs: number, started?: (child: ChildProcess) => void): Promise<Ran> {
  return new Promise(resolve => {
    const child = spawn(spec.file, spec.args, {
      cwd,
      stdio: ['ignore', 'pipe', 'pipe'],
      env: installerEnv(),
      detached: process.platform !== 'win32',
      windowsHide: true,
      ...(spec.windowsVerbatimArguments ? { windowsVerbatimArguments: true } : {}),
    })
    started?.(child)
    let late = false
    const timers: ReturnType<typeof startTimeout>[] = []
    const over = (ran: Ran): void => {
      for (const timer of timers) stopTimeout(timer)
      resolve(late ? { ...ran, late } : ran)
    }
    timers.push(
      startTimeout(() => {
        late = true
        end(child)
        timers.push(
          startTimeout(() => {
            end(child, 'SIGKILL')
            over({ code: null })
          }, INSTALLER_ENDS_WITHIN_MS),
        )
      }, withinMs),
    )
    if (child.stdout) createInterface({ input: child.stdout }).on('line', said.out)
    if (child.stderr) createInterface({ input: child.stderr }).on('line', said.err)
    child.once('error', error => over({ code: null, error: error.message }))
    child.once('close', code => over({ code }))
  })
}

async function answerOf(command: string, args: readonly string[]): Promise<string | null> {
  let printed = ''
  const ran = await run(shellBinarySpec(command, [...args], hostEnv().ComSpec), homedir(), { out: line => void (printed += `${line}\n`), err: () => {} }, ANSWER_WITHIN_MS)
  return ran.code === 0 ? printed : null
}

async function versionAnswer(command: string): Promise<string | null> {
  const printed = await answerOf(command, ['--version'])
  return printed === null ? null : (VERSION_ANSWER.exec(printed)?.[1] ?? null)
}

async function carriesOf(command: string): Promise<string[]> {
  const printed = await answerOf(command, ['install', '--dry-run', '--json'])
  if (printed === null) return []
  try {
    const told: unknown = JSON.parse(printed)
    if (typeof told !== 'object' || told === null || Array.isArray(told)) return []
    const { carries } = told as { carries?: unknown }
    return Array.isArray(carries) ? carries.filter((entry): entry is string => typeof entry === 'string') : []
  } catch (error) {
    passedOver(error)
    return []
  }
}

export function startNewMercury(command: string, args: readonly string[]): number {
  const pin = inFirstHome() ? undefined : flagEnv('MERCURY_CONFIG_DIR') || flagEnv('MERCURY_HOME')
  const env = { ...withoutOldPins(scrubSessionEnvStamps(hostEnv()).env), ...(pin ? { MERCURY_CONFIG_DIR: pin } : {}), MERCURY_MOVED_FROM: MACRO.VERSION }
  if (process.platform !== 'win32' && typeof process.execve === 'function') process.execve(command, [command, ...args], env)
  const spec = shellBinarySpec(command, [...args], hostEnv().ComSpec)
  const ran = spawnSync(spec.file, spec.args, { stdio: 'inherit', env, ...(spec.windowsVerbatimArguments ? { windowsVerbatimArguments: true } : {}) })
  return ran.status ?? 1
}

function newStableCommand(isWindows: boolean): string {
  if (!isWindows) return join(homedir(), '.local', 'bin', 'mercury')
  return join(hostEnv().LOCALAPPDATA || join(homedir(), 'AppData', 'Local'), NEW_LINE_WINDOWS_FOLDER, 'bin', 'mercury.cmd')
}

function forwardOldCommands(oldCommand: string, command: string, powershell: boolean): void {
  const local = hostEnv().LOCALAPPDATA ?? ''
  const called = local !== '' && command.toLowerCase().startsWith(`${local.toLowerCase()}\\`) ? `%LOCALAPPDATA%${command.slice(local.length)}` : command
  const native = join(dirname(command), WIN32_NATIVE_COMMAND)
  const quoted = (path: string): string => `'${path.replaceAll("'", "''")}'`
  try {
    writeFileSync(oldCommand, ['@echo off', `"${called}" %*`, ''].join('\r\n'))
    writeFileSync(join(dirname(oldCommand), 'mercury'), `#!/bin/sh\nexec "${native.replaceAll('\\', '/')}" "$@"\n`)
    if (powershell) {
      const lines = [
        `# ${SHIM_MARKER_FAMILY}: the command of this folder starts the new Mercury`,
        `$mercuryCommand = ${quoted(native)}`,
        `if (-not (Test-Path -LiteralPath $mercuryCommand -PathType Leaf)) { $mercuryCommand = ${quoted(command)} }`,
        'if ($MyInvocation.ExpectingInput) { $input | & $mercuryCommand @args } else { & $mercuryCommand @args }',
        'exit $LASTEXITCODE',
        '',
      ]
      writeFileSync(join(dirname(oldCommand), WIN32_POWERSHELL_ENTRY), `\uFEFF${lines.join('\r\n')}`)
    }
  } catch (error) {
    passedOver(error)
  }
}

function installArgs(allowUnsigned: boolean): string[] {
  const given = (flagEnv('MERCURY_INSTALL_ARGS') ?? '').split(/\s+/).filter(arg => INSTALL_FLAG.test(arg))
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

async function oldLineNow(roots: LayoutRoots): Promise<string> {
  const stays = `Mercury ${MACRO.VERSION} stays as it was`
  const managed = resolveInstallProvenance().kind === 'managed'
  const found = commandOnPath(roots)
  const stable = newStableCommand(roots.isWindows)
  const typed = roots.isWindows && existsSync(stable) ? stable : found.state !== 'absent' ? found.resolved : managed ? roots.shimPath : null
  if (typed === null) return stays
  const answers = existsSync(typed) ? await versionAnswer(typed) : null
  if (answers === MACRO.VERSION) return stays
  const back = managed ? `: \`${wayBack()}\` puts Mercury ${MACRO.VERSION} back` : ''
  return `${typed} ${answers === null ? 'does not answer now' : `answers Mercury ${answers} now`}${back}`
}

type Settled = { moves: boolean; held: string[]; homes: string[]; chats: boolean }

async function settle(roots: LayoutRoots, command: string, version: string): Promise<Settled> {
  if (roots.isWindows) {
    const powershell = powershellEntryIsMercurys(roots)
    retireShimSet(roots)
    forwardOldCommands(roots.shimPath, command, powershell)
  }
  const carries = await carriesOf(command)
  const carried = carries.includes(CARRIES_PROFILES)
  const moves = carried || inFirstHome()
  if (!inFirstHome()) noteNewMercury({ command, version }, firstHome())
  noteNewMercury(moves ? { command, version, ...(carries.length > 0 ? { carries } : {}) } : { installed: command })
  return { moves, held: carried ? [] : holdProfileCommands(roots), homes: carried ? homesOnThisMachine() : [firstHome()], chats: carries.includes(CARRIES_CHATS) }
}

export async function endDaemonOfNewMercury(): Promise<boolean> {
  const command = notedCommand(firstHome())
  if (command === null || shimStatus(resolveLayoutRoots()) === 'managed') return false
  let printed = ''
  const heard = (line: string): void => void (printed += `${line}\n`)
  const ran = await run(shellBinarySpec(command, ['daemon', 'stop'], hostEnv().ComSpec), homedir(), { out: heard, err: heard }, ANSWER_WITHIN_MS)
  return ran.code === 0 && printed.includes(NEW_DAEMON_ENDED)
}

export function backOnThisLine(roots: LayoutRoots): string[] {
  const aside: string[] = []
  const command = newStableCommand(roots.isWindows)
  if (roots.isWindows && readNewMercuryNote(firstHome()).command === command) {
    for (const path of [command, join(dirname(command), 'mercury.exe')]) {
      try {
        renameSync(path, `${path}.bak`)
        aside.push(path)
      } catch (error) {
        passedOver(error)
      }
    }
  }
  for (const home of new Set([firstHome(), getMercuryHome()])) forgetMove(home)
  return aside
}

async function archiveRoad(road: Exclude<PortOverRoad, 'nix'>, sink: PortOverSink, allowUnsigned: boolean): Promise<PortOverOutcome> {
  const from = MACRO.VERSION
  const refused = (stage: string, reason: string, remedy: string, holds = `Mercury ${from} stays as it was`): PortOverOutcome & { state: 'refused' } => ({ state: 'refused', road, stage, reason, remedy, holds })
  const roots = resolveLayoutRoots()
  const slug = channelRepoSlug()
  await removeLeftStagings()
  sink.step(`reading the release list of ${channelListWords(slug)}`)
  const listed = await listEveryRelease(slug)
  if (listed.state !== 'ok') return refused('release list', listed.access.note, listed.access.remedy)
  const ahead = aheadOnThisLine(listed.releases)
  if (ahead !== null) return { state: 'this-line', road, version: ahead }
  const pick = newestNewLine(listed.releases)
  if (pick === null) return { state: 'not-yet', road, note: `the new Mercury is not on ${slug} yet; \`mercury update\` moves over once it is` }
  noteNewMercury({ looked: Date.now(), seen: pick.version })
  const target = releaseTargetFor(process.platform, process.arch)
  if (target === null) return refused('platform', `the new Mercury has no archive for ${process.platform}/${process.arch}`, 'build it from its source')
  const asset = archiveNameFor(pick.version, target)
  if (!pick.release.assetNames.includes(asset)) return refused('release', `${pick.tag} has no ${asset}`, 'the release is incomplete; `mercury update` tries again')
  if (!pick.release.assetNames.includes(CHECKSUM_MANIFEST_NAME)) return refused('release', `${pick.tag} has no ${CHECKSUM_MANIFEST_NAME}`, 'the release is incomplete; `mercury update` tries again')
  const signature = `${asset}.sig`
  const signed = pick.release.assetNames.includes(signature)
  if (!signed && !allowUnsigned) return refused('signature', `${pick.tag} has no ${signature}, so nothing vouches for ${asset}`, 'nothing was downloaded; `mercury update` tries again')
  const ceilings = updateCeilings()
  const staging = join(roots.versionsDir, `.port-over-${process.pid}`)
  const command = newStableCommand(roots.isWindows)
  const move: { at: string; installer: ChildProcess | null; installing: Promise<Ran> | null; settled: Promise<Settled> | null } = { at: 'staging', installer: null, installing: null, settled: null }
  const over = Promise.withResolvers<void>()
  const arrive = async (): Promise<{ answered: string; settled: Settled } | null> => {
    const answered = existsSync(command) ? await versionAnswer(command) : null
    if (answered === null || (parsePrivateVersion(answered)?.major ?? 0) < NEW_LINE_MAJOR) return null
    move.settled ??= settle(roots, command, answered)
    return { answered, settled: await move.settled }
  }
  const installerGoesOn = async (): Promise<boolean> => {
    let there = move.installer === null ? null : await arrive()
    const goesOn = there !== null
    if (!goesOn) {
      await ended(move.installer)
      there = await arrive()
    }
    if (there !== null) await Promise.all(there.settled.homes.map(home => daemonControlRpc({ op: 'shutdown', reapWorkers: true }, { timeoutMs: DAEMONS_END_WITHIN_MS, daemonDir: join(home, 'daemon') }).catch(passedOver)))
    return goesOn
  }
  const removeStaging = (): void => {
    try {
      rmSync(staging, { recursive: true, force: true })
    } catch (error) {
      passedOver(error)
    }
  }
  const cutShort = registerCleanup(async () => {
    if (await installerGoesOn()) await move.installing
    removeStaging()
  })
  const endsItself = holdShutdown(async () => {
    if (move.at !== 'install') return
    await installerGoesOn().catch(passedOver)
    await over.promise
  })
  try {
    rmSync(staging, { recursive: true, force: true })
    mkdirSync(staging, { recursive: true, mode: 0o700 })
    move.at = 'download'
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
    move.at = 'checksum'
    sink.step('checking the download')
    const looked = lookupChecksum(readFileSync(join(staging, CHECKSUM_MANIFEST_NAME), 'utf8'), asset)
    if (looked.state !== 'ok') return refused('checksum', `${CHECKSUM_MANIFEST_NAME} has no single line for ${asset}`, 'the release is inconsistent; nothing was installed')
    const got = await sha256Of(archive)
    if (got !== looked.sha256) return refused('checksum', `SHA-256 mismatch for ${asset} (expected ${looked.sha256.slice(0, 12)}…, got ${got.slice(0, 12)}…)`, 'nothing was installed; `mercury update` downloads it again')
    move.at = 'signature'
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
    move.at = 'unpack'
    sink.step('unpacking')
    const unpacked = join(staging, 'unpacked')
    const extracted = await extractArchive(archive, unpacked, roots.isWindows, ceilings)
    if (extracted.state === 'refused') return refused('unpack', extracted.reason, 'nothing was installed')
    if (extracted.state !== 'ok') return refused('unpack', extracted.note, 'nothing was installed; `mercury update` tries again')
    const launcher = join(unpacked, 'mercury', roots.isWindows ? 'mercury.cmd' : 'mercury')
    if (!existsSync(launcher)) return refused('unpack', `the archive has no launcher at mercury/${roots.isWindows ? 'mercury.cmd' : 'mercury'}`, 'nothing was installed')
    await new Promise<void>(resolve => startImmediate(() => startImmediate(resolve)))
    if (isShuttingDown()) return refused('install', `Mercury ${from} was told to end before the installer started`, 'nothing was installed; `mercury update` tries again')
    move.at = 'install'
    sink.step(`installing Mercury ${pick.version}`, 'changing')
    const said: string[] = []
    let last = ''
    const heard = (line: string): void => {
      if (/^\S/.test(line)) last = line.trim()
      said.push(line)
      sink.output(line)
    }
    move.installing = run(shellBinarySpec(launcher, ['install', '--force', ...installArgs(allowUnsigned)], hostEnv().ComSpec), staging, { out: heard, err: heard }, INSTALLS_WITHIN_MS, child => {
      move.installer = child
      try {
        writeFileSync(join(staging, INSTALLER_MARK), String(child.pid ?? ''))
      } catch (error) {
        passedOver(error)
      }
    })
    const installed = await move.installing
    move.installer = null
    const exited = !installed.late && installed.error === undefined && installed.code !== null && installed.code !== 0
    const why = installed.late
      ? `did not end in ${INSTALLS_WITHIN_MS / 60_000} minutes and was stopped`
      : installed.error !== undefined
        ? `could not run (${installed.error})`
        : installed.code === null
          ? 'was stopped'
          : exited
            ? `exited ${installed.code}`
            : null
    if (why !== null) sink.failed?.(said)
    const there = await arrive()
    if (there === null) {
      const holds = await oldLineNow(roots)
      const itsWords = !exited ? '' : sink.failed !== undefined ? '; its own words are above' : last === '' ? '' : ` and said: ${last}`
      return refused('install', why === null ? `${command} does not answer as the new Mercury` : `its \`mercury install\` ${why}${itsWords}`, `${holds}; \`mercury update\` tries again`, holds)
    }
    const outcome: PortOverOutcome & { state: 'ported' } = { state: 'ported', road, from, to: there.answered, command, unfinished: why === null ? [] : [`its \`mercury install\` ${why}: \`mercury update\` finishes the install`], held: there.settled.held, chats: there.settled.chats, word: there.settled.moves ? currentProfileWord() : 'mercury' }
    await leaveOldLine(outcome, there.settled.homes, sink)
    return outcome
  } catch (error) {
    const holds = await oldLineNow(roots)
    return refused(move.at, errorMessage(error), `${holds}; \`mercury update\` tries again`, holds)
  } finally {
    endsItself()
    cutShort()
    over.resolve()
    removeStaging()
  }
}
