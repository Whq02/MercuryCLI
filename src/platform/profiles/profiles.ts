import { existsSync, lstatSync, mkdirSync, readFileSync, rmSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { z } from 'zod/v4'
import { getMercuryHome } from '../environment/envUtils.js'
import { errorMessage, isENOENT } from '../errors/errors.js'
import { passedOver } from '../errors/passedOver.js'
import { foldPathCase, pathModuleFor, toNativeSeparators } from '../host-os/paths.js'
import { envPathDirs } from '../host-os/programs.js'
import { logError } from '../logs/errorLog.js'
import { readSettingsFileUncached } from '../settings/settings.js'
import { publishAtomicSync } from '../substrate/fileStore.js'
import { flagEnv, flagPair } from '../substrate/flagRegistry.js'
import { bootEnvPath, readBootEnvChoices, writeBootEnvChoice } from '../substrate/startupMenu.js'
import { keptNativeCommand, pathEntryEquals, powershellEntryIsMercurys, reconcileManagedShims, resolveLayoutRoots, runsCurrentVersion, sameDirectory, shimStatus, WIN32_NATIVE_COMMAND, WIN32_POWERSHELL_ENTRY, type LayoutRoots } from '../update-channel/installLayout.js'
import { resolveInstallProvenance } from '../update-channel/installProvenance.js'
import { firstHome } from '../update-channel/newMercuryNote.js'
import { realpathSafe } from '../update-channel/provenanceNotice.js'

export type ProfileRow = { id: number; name: string; home: string; command: string | null; offPath?: string; current: boolean; unlisted?: true }
type ProfileRefusal = { ok: false; reason: string }

const RECORD = 'profiles.json'
const HOME_MARKER = 'profile.json'
const COMMAND_MARKER = 'mercury-managed-profile'
const SETTINGS = 'settings.json'
const SOVEREIGN_ROW = 'MERCURY_SKIP_PERMISSIONS'
const NOT_INSTALLED = 'Profiles need Mercury started through its installed `mercury` command, and this session was not: start it that way, then try again.'

const recordShape = () => z.object({ profiles: z.array(z.object({ id: z.number().int().min(1), name: z.string().optional() })) })
const markerShape = () => z.object({ first: z.string().min(1), id: z.number().int().min(2) })

type Labels = z.infer<ReturnType<typeof recordShape>>['profiles']
type Claim = { first: string; id: number }
type Standing = (Claim & { kind: 'profile'; marked: boolean }) | { kind: 'estranged'; reason: string }
type Family = { first: string; currentId: number; labels: Labels; listed: boolean }
type PowershellRoad = { runs: string; otherwise?: string; why?: string }
type Install = { bin: string; command: string; program: Record<string, string>; userHome: string; held?: string } & ({ isWindows: false } | { isWindows: true; powershell: PowershellRoad })
type CommandFile = { path: string; text: string; pin: string }

const refused = (reason: string): ProfileRefusal => ({ ok: false, reason })
const notDone = (did: string, again: string) => (error: unknown): ProfileRefusal => refused(`The profile was not ${did} (${errorMessage(error)}): mend that, then ${again} it again.`)
export const homeOf = (first: string, id: number): string => (id === 1 ? first : `${first}${id}`)
const wordOf = (id: number): string => (id === 1 ? 'mercury' : `mercury${id}`)
const labelOf = (labels: Labels, id: number): string => labels.find(row => row.id === id)?.name ?? `Profile ${id}`
const markerLine = (path: string, id: number): string =>
  `${path.toLowerCase().endsWith('.cmd') ? 'rem' : '#'} ${COMMAND_MARKER} ${id}`
const carries = (file: CommandFile, text: string | undefined, id: number): boolean => {
  if (text === undefined) return false
  const want = markerLine(file.path, id)
  const body = file.path.toLowerCase().endsWith('.ps1') && text.startsWith('\uFEFF') ? text.slice(1) : text
  return body.includes(file.pin) && body.split(/\r?\n/).some(line => line === want)
}
const strange = (file: CommandFile, id: number): boolean => existsSync(file.path) && !carries(file, textAt(file.path), id)

function textAt(path: string): string | undefined {
  try {
    return readFileSync(path, 'utf8')
  } catch (error) {
    if (isENOENT(error)) return undefined
    throw error
  }
}

function stored<T>(path: string, shape: () => z.ZodType<T>): T | undefined {
  const text = textAt(path)
  if (text === undefined) return undefined
  try {
    return shape().parse(JSON.parse(text))
  } catch (error) {
    throw new Error(`${path} does not read as Mercury wrote it`, { cause: error })
  }
}

function spelledBeside(home: string): Claim[] {
  const digits = /[0-9]+$/.exec(home)?.[0] ?? ''
  const claims: Claim[] = []
  for (let kept = digits.length - 1; kept >= 0; kept--) {
    const first = home.slice(0, home.length - digits.length + kept)
    const id = Number(digits.slice(kept))
    if (digits[kept] === '0' || id < 2 || !Number.isSafeInteger(id) || /(?:^|[\\/])$/.test(first)) continue
    claims.push({ first, id })
  }
  return claims
}

function standingOf(home: string, mode: 'strict' | 'lenient'): Standing {
  const read = <T>(path: string, shape: () => z.ZodType<T>): T | undefined => {
    try {
      return stored(path, shape)
    } catch (error) {
      if (mode === 'strict') throw error
      passedOver(error)
      return undefined
    }
  }
  const markerPath = join(home, HOME_MARKER)
  const marker = read(markerPath, markerShape)
  const settled = marker !== undefined && (homeOf(marker.first, marker.id) === home || sameDirectory(homeOf(marker.first, marker.id), home, process.platform === 'win32'))
  if (marker !== undefined && settled && existsSync(marker.first)) return { kind: 'profile', first: marker.first, id: marker.id, marked: true }
  const beside = spelledBeside(home).flatMap(claim => {
    const rows = read(join(claim.first, RECORD), recordShape)?.profiles
    return rows === undefined ? [] : [{ ...claim, listed: rows.some(row => row.id === claim.id) }]
  })
  const spelled = beside.find(claim => claim.listed) ?? (marker === undefined ? beside[0] : undefined)
  if (spelled !== undefined) return { kind: 'profile', first: spelled.first, id: spelled.id, marked: false }
  if (marker === undefined) return { kind: 'profile', first: home, id: 1, marked: false }
  return {
    kind: 'estranged',
    reason: settled
      ? `${home} is profile ${marker.id} of the family whose first home is ${marker.first}, and that folder is not there. If the first home was moved, put this folder beside it under the first home's name with ${marker.id} on the end; to keep this folder as a home of its own, remove ${markerPath}.`
      : `${markerPath} says this folder is profile ${marker.id} of the family at ${marker.first}, whose folder is ${homeOf(marker.first, marker.id)}, and this folder is ${home}: it was copied or moved. Start that profile with its own command, or remove ${markerPath} to keep this folder as a home of its own.`,
  }
}

function standsAs(): Claim {
  const home = getMercuryHome()
  const stands = standingOf(home, 'lenient')
  return stands.kind === 'profile' ? stands : { first: home, id: 1 }
}

export function firstProfileHome(): string {
  return standsAs().first
}

export function currentProfileId(): number {
  return standsAs().id
}

export function familyHomes(): readonly { readonly id: number; readonly home: string; readonly name: string; readonly offTheList?: true }[] {
  const { first, id } = standsAs()
  let labels: Labels = []
  let read = true
  try {
    labels = stored(join(first, RECORD), recordShape)?.profiles ?? []
  } catch (error) {
    passedOver(error)
    read = false
  }
  const listed = !read || id === 1 || labels.some(row => row.id === id)
  return [...new Set([id, 1, ...labels.map(row => row.id)])].map(each => ({
    id: each,
    home: each === id ? getMercuryHome() : homeOf(first, each),
    name: labelOf(labels, each),
    ...(each === id && !listed ? { offTheList: true as const } : {}),
  }))
}

function mark(home: string, claim: Claim): void {
  publishAtomicSync(join(home, HOME_MARKER), `${JSON.stringify({ first: claim.first, id: claim.id })}\n`, { mode: 0o600 })
}

function family(mode: 'read' | 'remember' = 'remember'): Family | ProfileRefusal {
  const home = getMercuryHome()
  const stands = standingOf(home, 'strict')
  if (stands.kind === 'estranged') return refused(stands.reason)
  const labels = stored(join(stands.first, RECORD), recordShape)?.profiles ?? []
  const listed = stands.id === 1 || labels.some(row => row.id === stands.id)
  if (mode === 'remember' && listed && stands.id !== 1 && !stands.marked) {
    try {
      mark(home, stands)
    } catch (error) {
      logError(new Error(`the marker of profile ${stands.id} could not be written in ${home} (${errorMessage(error)}); the home is still read as that profile of ${stands.first}`))
    }
  }
  return { first: stands.first, currentId: stands.id, labels, listed }
}

export function isListedSibling(home: string): boolean {
  try {
    const known = family('read')
    if ('ok' in known || !known.listed || home === getMercuryHome()) return false
    return [1, ...known.labels.map(row => row.id)].some(id => id !== known.currentId && homeOf(known.first, id) === home)
  } catch (error) {
    passedOver(error)
    return false
  }
}

export function keepProfileMarker(): void {
  try {
    family()
  } catch (error) {
    passedOver(error)
  }
}

function save(first: string, labels: Labels): void {
  const path = join(first, RECORD)
  if (labels.length === 0) rmSync(path, { force: true })
  else publishAtomicSync(path, `${JSON.stringify({ profiles: [...labels].sort((a, b) => a.id - b.id) }, null, 2)}\n`, { mode: 0o600 })
}

function powershellRoad(roots: LayoutRoots): PowershellRoad {
  const cmd = basename(roots.shimPath)
  if (keptNativeCommand(roots) !== null) return { runs: WIN32_NATIVE_COMMAND, otherwise: cmd }
  if (powershellEntryIsMercurys(roots)) return { runs: WIN32_POWERSHELL_ENTRY }
  return { runs: cmd, why: `this folder holds no ${WIN32_POWERSHELL_ENTRY} of Mercury's, and no ${WIN32_NATIVE_COMMAND} of Mercury's is kept here` }
}

function released(roots: LayoutRoots): Install {
  const found = { bin: roots.binDir, command: roots.shimPath, program: flagPair('MERCURY_VERSIONS_DIR', roots.versionsDir), userHome: homedir() }
  return roots.isWindows ? { ...found, isWindows: true, powershell: powershellRoad(roots) } : { ...found, isWindows: false }
}

function install(first: string): Install | null {
  const bundle = process.argv[1]
  if (bundle === undefined) return null
  const bin = join(first, 'bin')
  const launcher = join(bin, 'mercury')
  const builds = join(first, 'runtime', 'builds')
  if (existsSync(launcher) && existsSync(builds) && dirname(dirname(realpathSafe(bundle))) === realpathSafe(builds)) {
    return { bin, command: launcher, program: {}, isWindows: false, userHome: homedir() }
  }
  const roots = resolveLayoutRoots()
  return resolveInstallProvenance().kind === 'managed' && shimStatus(roots) === 'managed' ? released(roots) : null
}

function commandFiles(found: Install, id: number, home: string): CommandFile[] {
  const pinned = Object.entries(flagPair('MERCURY_CONFIG_DIR', home))
  const env = [...pinned, ...Object.entries(found.program)]
  const pathMod = found.isWindows && (found.bin.includes('\\') || /^[A-Za-z]:/.test(found.bin))
    ? pathModuleFor('win32')
    : pathModuleFor()
  const word = pathMod.join(found.bin, wordOf(id))
  const mark = `${COMMAND_MARKER} ${id}`
  const sh = (value: string): string => `'${value.replace(/'/g, `'\\''`)}'`
  const assign = (pairs: Array<[string, string]>): string => pairs.map(([name, value]) => `${name}=${sh(value)}`).join(' ')
  if (!found.isWindows) return [{ path: word, pin: assign(pinned), text: `#!/bin/sh\n# ${mark}\n${assign(env)} exec ${sh(found.held ?? found.command)} "$@"\n` }]
  const ps = (value: string): string => `'${value.replace(/'/g, "''")}'`
  const own = `${toNativeSeparators(found.userHome, 'win32').replace(/\\+$/, '')}\\`
  const batch = (value: string): string => {
    const spelt = toNativeSeparators(value, 'win32')
    return foldPathCase(spelt, 'win32').startsWith(foldPathCase(own, 'win32')) ? `%USERPROFILE%\\${spelt.slice(own.length).replace(/%/g, '%%')}` : value.replace(/%/g, '%%')
  }
  const entry = '& $mercuryCommand @args'
  const set = (pairs: Array<[string, string]>): string[] => pairs.map(([name, value]) => `set "${name}=${batch(value)}"`)
  const sets = set(env)
  const points = (pairs: Array<[string, string]>): string[] => pairs.map(([name, value]) => `$env:${name} = ${ps(value)}`)
  return [
    { path: `${word}.cmd`, pin: set(pinned).join('\r\n'), text: ['@echo off', `rem ${mark}`, ...(sets.some(line => /[^\x00-\x7f]/.test(line)) ? ['"%SystemRoot%\\System32\\chcp.com" 65001 >nul 2>nul'] : []), 'setlocal DisableDelayedExpansion', ...sets, found.held === undefined ? '"%~dp0mercury.cmd" %*' : `"${batch(found.held)}" %*`, ''].join('\r\n') },
    { path: word, pin: assign(pinned), text: `#!/bin/sh\n# ${mark}\n${assign(env)} exec ${found.held === undefined ? '"$(dirname "$0")/mercury"' : sh(found.held.replaceAll('\\', '/'))} "$@"\n` },
    {
      path: `${word}.ps1`,
      pin: points(pinned).join('\r\n'),
      text: `\uFEFF${[
        `# ${mark}`,
        ...(found.held !== undefined
          ? [`$mercuryCommand = ${ps(found.held)}`]
          : [
              ...(found.powershell.why === undefined ? [] : [`# ${found.powershell.why}: this command runs ${found.powershell.runs}`]),
              `$mercuryCommand = Join-Path $PSScriptRoot '${found.powershell.runs}'`,
              ...(found.powershell.otherwise === undefined ? [] : [`if (-not (Test-Path -LiteralPath $mercuryCommand -PathType Leaf)) { $mercuryCommand = Join-Path $PSScriptRoot '${found.powershell.otherwise}' }`]),
            ]),
        ...env.map(([name]) => `$kept_${name} = $env:${name}`),
        ...points(env),
        `try { if ($MyInvocation.ExpectingInput) { $input | ${entry} } else { ${entry} } }`,
        `finally { ${env.map(([name]) => `$env:${name} = $kept_${name}`).join('; ')} }`,
        'exit $LASTEXITCODE',
        '',
      ].join('\r\n')}`,
    },
  ]
}

function rowOf(known: Family, found: Install | null, id: number): ProfileRow {
  const stands = found !== null && existsSync(join(found.bin, `${wordOf(id)}${found.isWindows ? '.cmd' : ''}`))
  const off = stands && id !== 1 && !envPathDirs().some(entry => pathEntryEquals(entry, found.bin, found.isWindows))
  return {
    id,
    name: labelOf(known.labels, id),
    home: homeOf(known.first, id),
    command: stands ? wordOf(id) : null,
    ...(off ? { offPath: join(found.bin, wordOf(id)) } : {}),
    current: id === known.currentId,
    ...(id === known.currentId && !known.listed ? { unlisted: true as const } : {}),
  }
}

export function listProfiles(): { ok: true; profiles: ProfileRow[] } | ProfileRefusal {
  try {
    const known = family()
    if ('ok' in known) return known
    const found = install(known.first)
    const ids = new Set([1, known.currentId, ...known.labels.map(row => row.id)])
    return { ok: true, profiles: [...ids].sort((a, b) => a - b).map(id => rowOf(known, found, id)) }
  } catch (error) {
    return refused(`The profile list could not be read (${errorMessage(error)}): mend that file or move it away, then try again.`)
  }
}

export function profileCommands(roots: LayoutRoots, profiles: readonly ProfileRow[]): string[] {
  return profiles
    .filter(row => row.id !== 1)
    .flatMap(row => commandFiles(released(roots), row.id, row.home).filter(file => carries(file, textAt(file.path), row.id)))
    .map(file => file.path)
}

function rewritten(found: Install, id: number, home: string): boolean {
  let changed = false
  for (const file of commandFiles(found, id, home)) {
    try {
      let stat: ReturnType<typeof lstatSync>
      try {
        stat = lstatSync(file.path)
      } catch (error) {
        if (isENOENT(error)) continue
        throw error
      }
      if (!stat.isFile()) continue
      const existing = textAt(file.path)
      if (existing === undefined || existing === file.text || !carries(file, existing, id)) continue
      publishAtomicSync(file.path, file.text, { mode: 0o755, parent: 'must-stand', ...(found.isWindows ? { platform: 'win32' as const } : {}) })
      changed = true
    } catch (error) {
      logError(new Error(`profile ${id} command at ${file.path} could not be refreshed (${errorMessage(error)}); the existing file stays as it was`))
    }
  }
  return changed
}

function listedBesideFirst(): number[] {
  const labels = stored(join(firstHome(), RECORD), recordShape)?.profiles ?? []
  return [...new Set(labels.map(row => row.id))].filter(id => id > 1).sort((a, b) => a - b)
}

export function refreshProfileCommands(roots: LayoutRoots): void {
  try {
    if (shimStatus(roots) !== 'managed') return
    const known = family()
    if ('ok' in known) return
    const ids = [...new Set(known.labels.map(row => row.id))].filter(id => id > 1).sort((a, b) => a - b)
    if (ids.length === 0) return
    const found = released(roots)
    for (const id of ids) rewritten(found, id, homeOf(known.first, id))
  } catch (error) {
    logError(new Error(`profile commands in ${roots.binDir} could not be checked (${errorMessage(error)}); they stay as they were`))
  }
}

export function holdProfileCommands(roots: LayoutRoots): string[] {
  try {
    const found = { ...released(roots), held: join(roots.versionsDir, MACRO.VERSION, roots.isWindows ? 'mercury.cmd' : 'mercury') }
    return listedBesideFirst().filter(id => rewritten(found, id, homeOf(firstHome(), id))).map(wordOf)
  } catch (error) {
    logError(new Error(`profile commands in ${roots.binDir} could not be held on Mercury ${MACRO.VERSION} (${errorMessage(error)}); they stay as they were`))
    return []
  }
}

export function releaseProfileCommand(roots: LayoutRoots): string | null {
  try {
    const { first, id } = standsAs()
    return id > 1 && first === firstHome() && rewritten(released(roots), id, homeOf(first, id)) ? wordOf(id) : null
  } catch (error) {
    logError(new Error(`this profile's command in ${roots.binDir} could not be given to the new Mercury (${errorMessage(error)}); it stays as it was`))
    return null
  }
}

export function currentProfileWord(): string | null {
  const { first, id } = standsAs()
  return first === firstHome() ? wordOf(id) : null
}

export function homesOnThisMachine(): string[] {
  let beside: number[] = []
  try {
    beside = listedBesideFirst()
  } catch (error) {
    passedOver(error)
  }
  return [...new Set([getMercuryHome(), firstHome(), ...beside.map(id => homeOf(firstHome(), id)), ...familyHomes().map(member => member.home)])]
}

export async function reconcileManagedCommands(roots: LayoutRoots = resolveLayoutRoots(), opts: { silent?: boolean } = {}): Promise<void> {
  await reconcileManagedShims(roots, { ...opts, beforeRetire: () => refreshProfileCommands(roots) })
  if (runsCurrentVersion(roots)) refreshProfileCommands(roots)
}

function inheritSavedMode(first: string, home: string): void {
  const row = flagEnv(SOVEREIGN_ROW, readBootEnvChoices(bootEnvPath(first)) ?? {})
  if (row !== undefined) {
    const kept = writeBootEnvChoice(SOVEREIGN_ROW, row, bootEnvPath(home))
    if (!kept.ok) passedOver(new Error(kept.reason))
  }
  const mode = readSettingsFileUncached(join(first, SETTINGS)).settings?.guardrails?.mode
  if (mode !== undefined) publishAtomicSync(join(home, SETTINGS), `${JSON.stringify({ guardrails: { mode } }, null, 2)}\n`, { mode: 0o600 })
}

function removeMadeHere(paths: readonly string[]): void {
  for (const path of paths) {
    try {
      rmSync(path, { recursive: true, force: true })
    } catch (error) {
      passedOver(error)
    }
  }
}

export function createProfile(): { ok: true; profile: ProfileRow } | ProfileRefusal {
  const madeHere: string[] = []
  try {
    const known = family()
    if ('ok' in known) return known
    const found = install(known.first)
    if (found === null) return refused(NOT_INSTALLED)
    let id = known.listed ? 2 : known.currentId
    while (known.labels.some(row => row.id === id)) id++
    const home = homeOf(known.first, id)
    const files = commandFiles(found, id, home)
    const stranger = files.find(file => strange(file, id))
    if (stranger !== undefined) return refused(`The file ${stranger.path} is already there and is not this profile's command: move it away, then create the profile again.`)
    const born = !existsSync(home)
    mkdirSync(home, { recursive: true, mode: 0o700 })
    if (born) {
      madeHere.push(home)
      inheritSavedMode(known.first, home)
    }
    mark(home, { first: known.first, id })
    for (const file of files) {
      const fresh = !existsSync(file.path)
      publishAtomicSync(file.path, file.text, { mode: 0o755 })
      if (fresh) madeHere.push(file.path)
    }
    const labels = [...known.labels, { id }]
    save(known.first, labels)
    return { ok: true, profile: rowOf({ ...known, labels, listed: true }, found, id) }
  } catch (error) {
    removeMadeHere(madeHere)
    return notDone('created', 'create')(error)
  }
}

export function renameProfile(id: number, name: string): { ok: true } | ProfileRefusal {
  try {
    const known = family()
    if ('ok' in known) return known
    if (id !== 1 && !known.labels.some(row => row.id === id)) return refused(`Profile ${id} is not in the list: press n to put it back, then rename it.`)
    const label = name.replace(/\s+/g, ' ').trim()
    const plain = label === '' || label === `Profile ${id}`
    const row = plain ? (id === 1 ? [] : [{ id }]) : [{ id, name: label }]
    save(known.first, [...known.labels.filter(kept => kept.id !== id), ...row])
    return { ok: true }
  } catch (error) {
    return notDone('renamed', 'rename')(error)
  }
}

export function removeProfile(id: number): { ok: true; keptHome: string; keptFiles?: string[] } | ProfileRefusal {
  try {
    const known = family()
    if ('ok' in known) return known
    if (id === 1) return refused('Profile 1 is the home Mercury starts in by default and is never removed: remove a profile numbered 2 or above.')
    if (id === known.currentId) return refused(`This session runs in profile ${id}: start Mercury with \`mercury\` and remove it from there.`)
    if (!known.labels.some(row => row.id === id)) return refused(`There is no profile ${id}: pick one from the list.`)
    const found = install(known.first)
    if (found === null) return refused(NOT_INSTALLED)
    const home = homeOf(known.first, id)
    const files = commandFiles(found, id, home)
    const keptFiles = files.filter(file => strange(file, id)).map(file => file.path)
    rmSync(join(home, HOME_MARKER), { force: true })
    for (const file of files) if (carries(file, textAt(file.path), id)) rmSync(file.path)
    save(known.first, known.labels.filter(row => row.id !== id))
    return { ok: true, keptHome: home, ...(keptFiles.length > 0 ? { keptFiles } : {}) }
  } catch (error) {
    return notDone('removed', 'remove')(error)
  }
}
