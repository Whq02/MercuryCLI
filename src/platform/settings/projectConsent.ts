import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, realpathSync, statSync } from 'node:fs'
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'

import { getOriginalCwd } from '../../boot/process-state/processState.js'
import { directoryIdentity } from '../../daemon/control/directoryIdentity.js'
import { isConfigReadingAllowed } from '../config/globalConfig.js'
import { checkHasTrustDialogAccepted, isPathTrusted } from '../config/trust.js'
import { getMercuryHome } from '../environment/envUtils.js'
import { isENOENT } from '../errors/errors.js'
import { passedOver } from '../errors/passedOver.js'
import { foldCaseInsensitivePath } from '../host-os/paths.js'
import { logForDebugging } from '../logs/debugLog.js'
import { firstProfileHome } from '../profiles/profiles.js'
import { isRecord } from '../primitives/isRecord.js'
import { callerInsideMercury, settledCallerInsideMercury } from '../processes/operatorCaller.js'
import { safeParseJSON, stripBOM } from '../storage/json.js'
import { publishAtomicSync } from '../substrate/fileStore.js'
import { escapeControlCharacters } from '../text/hiddenCodePoints.js'
import { MERCURY_PROJECT_DIR } from './projectConfig.js'

type ConsentFile = 'settings' | 'settings.local' | 'mcp'

const FILE_NAMES: Record<ConsentFile, string> = { settings: 'settings.json', 'settings.local': 'settings.local.json', mcp: 'mcp.json' }
const CONSENT_FILES = Object.keys(FILE_NAMES) as ConsentFile[]
const TIGHTENING_RULES: readonly string[] = ['deny', 'ask']
const APPLIES_FREELY = new Set(['$schema', 'view', 'activity', 'voice', 'context', 'input', 'turns', 'patience', 'briefs', 'apollo', 'crew', 'memory', 'local'])
type PathConsent = { digest: string; text: string | null; at: number; earlier: string[] }
type RepositoryConsent = { repository: string; paths: Record<string, PathConsent> }
type Repository = { key: string; top: string }
type Place = { path: string; file: ConsentFile; repository: Repository; at: string }

export type ConsentChange = { file: ConsentFile; path: string; digest: string; rows: string[] }

const toldPending = new Map<string, string>()

export function projectConsentFolder(home: string = directoryIdentity(getMercuryHome()).canonical): string {
  return join(home, 'project-consent')
}

const sameFolder = (a: string, b: string): boolean => foldCaseInsensitivePath(resolve(a)) === foldCaseInsensitivePath(resolve(b))

function within(path: string, root: string): boolean {
  const rel = relative(foldCaseInsensitivePath(resolve(root)), foldCaseInsensitivePath(resolve(path)))
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel))
}

function consentFileOf(path: string): ConsentFile | null {
  const folder = dirname(path)
  if (foldCaseInsensitivePath(basename(folder)) !== foldCaseInsensitivePath(MERCURY_PROJECT_DIR)) return null
  const file = CONSENT_FILES.find(name => foldCaseInsensitivePath(FILE_NAMES[name]) === foldCaseInsensitivePath(basename(path)))
  if (file === undefined) return null
  if (sameFolder(folder, getMercuryHome()) || sameFolder(folder, firstProfileHome())) return null
  return file
}

const repositories = new Map<string, Repository>()

function canonical(path: string): string {
  try {
    return realpathSync(path)
  } catch (error) {
    passedOver(error)
    return resolve(path)
  }
}

function commonDirOf(dotGit: string): string {
  const gitdir = /^gitdir:\s*(.+)$/m.exec(readFileSync(dotGit, 'utf8'))?.[1]?.trim()
  if (gitdir === undefined) return canonical(dotGit)
  const own = resolve(dirname(dotGit), gitdir)
  try {
    return canonical(resolve(own, readFileSync(join(own, 'commondir'), 'utf8').trim()))
  } catch (error) {
    passedOver(error)
    return canonical(own)
  }
}

function repositoryOf(folder: string): Repository {
  const start = resolve(folder)
  const known = repositories.get(start)
  if (known !== undefined) return known
  let found: Repository = { key: canonical(start), top: start }
  for (let current = start; ; current = dirname(current)) {
    const dotGit = join(current, '.git')
    try {
      const stat = statSync(dotGit)
      found = { key: stat.isDirectory() ? canonical(dotGit) : commonDirOf(dotGit), top: current }
      break
    } catch (error) {
      passedOver(error)
    }
    if (dirname(current) === current) break
  }
  repositories.set(start, found)
  return found
}

function placeOf(path: string): Place | null {
  const file = consentFileOf(path)
  if (file === null) return null
  const repository = repositoryOf(dirname(dirname(path)))
  return { path, file, repository, at: foldCaseInsensitivePath(relative(repository.top, resolve(path)).split(sep).join('/')) }
}

function heldUnderConsent(place: Place): boolean {
  if (!isConfigReadingAllowed()) return false
  const root = dirname(dirname(place.path))
  if (isPathTrusted(root)) return true
  return within(getOriginalCwd(), root) && checkHasTrustDialogAccepted()
}

function digestOf(text: string | null): string {
  return createHash('sha256').update(text === null ? '\0absent' : `text:${text}`).digest('hex')
}

function recordPath(repository: Repository): string {
  return join(projectConsentFolder(), `${createHash('sha256').update(foldCaseInsensitivePath(repository.key)).digest('hex').slice(0, 32)}.json`)
}

function readRecord(repository: Repository): RepositoryConsent | 'unreadable' | null {
  let raw: string
  try {
    raw = readFileSync(recordPath(repository), 'utf8')
  } catch (error) {
    if (isENOENT(error)) return null
    passedOver(error)
    return 'unreadable'
  }
  const parsed = safeParseJSON(raw, false)
  if (!isRecord(parsed) || typeof parsed.repository !== 'string' || !isRecord(parsed.paths) || !Object.values(parsed.paths).every(isPathConsent)) return 'unreadable'
  return parsed as RepositoryConsent
}

function isPathConsent(value: unknown): value is PathConsent {
  return isRecord(value) && typeof value.digest === 'string' && (typeof value.text === 'string' || value.text === null) && typeof value.at === 'number' && Array.isArray(value.earlier) && value.earlier.every(known => typeof known === 'string')
}

function writeRecord(repository: Repository, record: RepositoryConsent): void {
  mkdirSync(projectConsentFolder(), { recursive: true, mode: 0o700 })
  publishAtomicSync(recordPath(repository), `${JSON.stringify(record)}\n`, { mode: 0o600 })
}

function readText(path: string): string | null {
  try {
    return readFileSync(path, 'utf8')
  } catch (error) {
    if (isENOENT(error) || (error as NodeJS.ErrnoException).code === 'ENOTDIR') return null
    throw error
  }
}

function sorted(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sorted)
  if (!isRecord(value)) return value
  return Object.fromEntries(Object.keys(value).sort().map(key => [key, sorted(value[key])]))
}

function parsedOf(text: string | null): unknown {
  if (text === null || text.trim() === '') return {}
  return safeParseJSON(stripBOM(text), false) ?? text
}

function heldView(file: ConsentFile, text: string | null): string {
  const parsed = parsedOf(text)
  if (file === 'mcp' || !isRecord(parsed)) return JSON.stringify(sorted(parsed))
  const held: Record<string, unknown> = Object.fromEntries(Object.entries(parsed).filter(([key]) => !APPLIES_FREELY.has(key)))
  const guardrails = isRecord(held.guardrails) ? Object.fromEntries(Object.entries(held.guardrails).filter(([key]) => !TIGHTENING_RULES.includes(key))) : held.guardrails
  if (isRecord(guardrails) && Object.keys(guardrails).length === 0) delete held.guardrails
  else if (guardrails !== undefined) held.guardrails = guardrails
  return JSON.stringify(sorted(held))
}

function rulesOf(text: string | null, kind: string): string[] {
  const rules = objectAt(parsedOf(text), 'guardrails')[kind]
  return Array.isArray(rules) ? rules.map(String) : []
}

function keepsApprovedRules(approved: string | null, text: string | null): boolean {
  return TIGHTENING_RULES.every(kind => {
    const now = new Set(rulesOf(text, kind))
    return rulesOf(approved, kind).every(rule => now.has(rule))
  })
}

function approve(record: RepositoryConsent, at: string, text: string | null): void {
  const digest = digestOf(text)
  const prior = record.paths[at]
  const earlier = prior === undefined ? [] : [prior.digest, ...prior.earlier]
  record.paths[at] = { digest, text, at: Date.now(), earlier: [...new Set(earlier)].filter(known => known !== digest) }
}

function approvedText(record: RepositoryConsent, at: string): string | null {
  return record.paths[at]?.text ?? null
}

function save(repository: Repository, record: RepositoryConsent): void {
  try {
    writeRecord(repository, record)
  } catch (error) {
    logForDebugging(`project consent: the record for ${repository.key} could not be written (${error instanceof Error ? error.message : String(error)})`, { level: 'error' })
  }
}

function chainFiles(folder: string, top: string): string[] {
  const files: string[] = []
  for (let current = resolve(folder); ; current = dirname(current)) {
    files.push(...CONSENT_FILES.map(file => join(current, MERCURY_PROJECT_DIR, FILE_NAMES[file])))
    if (sameFolder(current, top) || dirname(current) === current) return files
  }
}

function sealedRecord(repository: Repository, paths: readonly string[]): RepositoryConsent {
  const record: RepositoryConsent = { repository: repository.key, paths: {} }
  for (const path of new Set(paths)) {
    const place = placeOf(path)
    if (place === null || place.repository.key !== repository.key || record.paths[place.at] !== undefined) continue
    const text = readText(path)
    if (text !== null) approve(record, place.at, text)
  }
  return record
}

function recordOf(place: Place): RepositoryConsent {
  const found = readRecord(place.repository)
  if (found === 'unreadable') {
    logForDebugging(`project consent: the record for ${place.repository.key} could not be read, so nothing in it counts as approved`, { level: 'warn' })
    return { repository: place.repository.key, paths: {} }
  }
  if (found !== null) return found
  const record = sealedRecord(place.repository, chainFiles(dirname(dirname(place.path)), place.repository.top))
  save(place.repository, record)
  return record
}

export function consentedText(path: string, text: string | null): string | null {
  const place = placeOf(path)
  if (place === null || !heldUnderConsent(place)) return text
  if (text !== null && text.trim() !== '' && safeParseJSON(stripBOM(text), false) === null) return text
  const record = recordOf(place)
  const consent = record.paths[place.at]
  const digest = digestOf(text)
  if ((consent?.digest ?? digestOf(null)) === digest) return text
  const approved = approvedText(record, place.at)
  if (consent?.earlier.includes(digest) === true || (heldView(place.file, text) === heldView(place.file, approved) && keepsApprovedRules(approved, text))) {
    approve(record, place.at, text)
    save(place.repository, record)
    return text
  }
  return approved
}

export function sealProjectSettings(folder: string): void {
  const repository = repositoryOf(folder)
  if (readRecord(repository) !== null) return
  save(repository, sealedRecord(repository, chainFiles(folder, repository.top)))
}

const sameValue = (a: unknown, b: unknown): boolean => JSON.stringify(sorted(a)) === JSON.stringify(sorted(b))

function replayed(before: unknown, after: unknown, onto: unknown): unknown {
  if (Array.isArray(after)) {
    const was = Array.isArray(before) ? before : []
    const kept = (Array.isArray(onto) ? onto : []).filter(entry => !was.some(old => sameValue(old, entry)) || after.some(now => sameValue(now, entry)))
    return [...kept, ...after.filter(entry => !was.some(old => sameValue(old, entry)) && !kept.some(held => sameValue(held, entry)))]
  }
  if (!isRecord(after)) return after
  const was = isRecord(before) ? before : {}
  const out: Record<string, unknown> = isRecord(onto) ? { ...onto } : {}
  for (const key of Object.keys(was)) if (!(key in after)) delete out[key]
  for (const key of Object.keys(after)) if (!sameValue(was[key], after[key])) out[key] = replayed(was[key], after[key], out[key])
  return out
}

export function recordOperatorWrite(path: string, before: string | null, after: string): void {
  const place = placeOf(path)
  if (place === null || !heldUnderConsent(place)) return
  const record = (): void => {
    if (readRecord(place.repository) === null) {
      save(place.repository, sealedRecord(place.repository, [path, ...chainFiles(dirname(dirname(path)), place.repository.top)]))
      return
    }
    const found = recordOf(place)
    const approvedDigest = found.paths[place.at]?.digest ?? digestOf(null)
    approve(found, place.at, approvedDigest === digestOf(before) ? after : `${JSON.stringify(replayed(parsedOf(before), parsedOf(after), parsedOf(approvedText(found, place.at))), null, 2)}\n`)
    save(place.repository, found)
  }
  const settled = settledCallerInsideMercury()
  if (settled === undefined) void callerInsideMercury().then(inside => inside === null && record())
  else if (settled.inside === null) record()
}

function readPlaces(cwd: string): string[] {
  const paths = [join(cwd, MERCURY_PROJECT_DIR, FILE_NAMES.settings), join(cwd, MERCURY_PROJECT_DIR, FILE_NAMES['settings.local'])]
  for (let current = resolve(cwd); dirname(current) !== current; current = dirname(current)) paths.push(join(current, MERCURY_PROJECT_DIR, FILE_NAMES.mcp))
  return paths
}

export function pendingProjectChanges(cwd: string = getOriginalCwd()): ConsentChange[] {
  const changes: ConsentChange[] = []
  for (const path of readPlaces(cwd)) {
    const place = placeOf(path)
    if (place === null || !heldUnderConsent(place)) continue
    const text = readText(path)
    const applied = consentedText(path, text)
    if (applied === text) continue
    changes.push({ file: place.file, path, digest: digestOf(text), rows: changeRows(place.file, dirname(dirname(path)), applied, text) })
  }
  return changes
}

export function lastProjectApproval(cwd: string = getOriginalCwd()): number | null {
  let latest: number | null = null
  for (const path of readPlaces(cwd)) {
    const place = placeOf(path)
    if (place === null) continue
    const found = readRecord(place.repository)
    if (found === null || found === 'unreadable') continue
    const at = found.paths[place.at]?.at
    if (at !== undefined && (latest === null || at > latest)) latest = at
  }
  return latest
}

export function approveProjectChanges(changes: readonly ConsentChange[]): ConsentChange[] {
  const approved: ConsentChange[] = []
  for (const change of changes) {
    const place = placeOf(change.path)
    if (place === null) continue
    const text = readText(change.path)
    if (digestOf(text) !== change.digest) continue
    const record = recordOf(place)
    approve(record, place.at, text)
    save(place.repository, record)
    approved.push(change)
  }
  return approved
}

export function projectChangeNotices(headless: boolean): { lines: string[]; approved: boolean } {
  const pending = pendingProjectChanges()
  const now = new Map(pending.map(change => [change.path, change.digest]))
  let approved = false
  for (const [path, digest] of toldPending) {
    if (now.get(path) === digest) continue
    toldPending.delete(path)
    if (digestOf(readText(path)) === digest) approved = true
  }
  const fresh = pending.filter(change => toldPending.get(change.path) !== change.digest)
  for (const change of fresh) toldPending.set(change.path, change.digest)
  const lines = approved ? ['Project settings approved · they apply now'] : []
  if (fresh.length > 0) {
    lines.push(headless
      ? `Project settings changed · ${classCounts(fresh)} not applied · the approved settings were used · approve in a terminal: mercury trust`
      : 'Project settings changed · the approved settings keep applying · approve in another terminal: mercury trust')
  }
  return { lines, approved }
}

const CLASS_WORDS: Array<[RegExp, string, string]> = [
  [/^PROVIDER ADDRESS /, 'provider address', 'provider addresses'],
  [/^REQUEST HEADERS /, 'request header set', 'request header sets'],
  [/^MCP SERVER APPROVAL /, 'MCP server approval', 'MCP server approvals'],
  [/^MCP SERVER /, 'MCP server', 'MCP servers'],
  [/^KEY COMMAND/, 'key command', 'key commands'],
  [/^RUNS UNASKED /, 'permission rule', 'permission rules'],
  [/^PERMISSION RULES /, 'permission change', 'permission changes'],
  [/^ENVIRONMENT /, 'environment value', 'environment values'],
  [/^OTHER SETTINGS /, 'other setting change', 'other setting changes'],
]

function classOf(row: string): [string, string] {
  const hook = /^RUNS (?:AT )?([A-Z ]+?) · /.exec(row)
  if (hook !== null && !row.startsWith('RUNS UNASKED ')) {
    const words = hook[1]!.toLowerCase().split(' ').join('-')
    return [`${words} command`, `${words} commands`]
  }
  const match = CLASS_WORDS.find(([pattern]) => pattern.test(row))
  return match === undefined ? ['other setting change', 'other setting changes'] : [match[1], match[2]]
}

function classCounts(changes: readonly ConsentChange[]): string {
  const counts = new Map<string, { n: number; many: string }>()
  for (const row of changes.flatMap(change => change.rows)) {
    const [one, many] = classOf(row)
    counts.set(one, { n: (counts.get(one)?.n ?? 0) + 1, many })
  }
  const said = [...counts.entries()].map(([one, { n, many }]) => `${n} ${n === 1 ? one : many}`).join(', ')
  return said === '' ? `${changes.length} changed ${changes.length === 1 ? 'file' : 'files'}` : said
}

const show = (text: unknown): string => escapeControlCharacters(String(text))
const ADDRESS_KEY = /(_BASE_URL|_API_BASE|_ENDPOINT|_API_URL)$/i
const HEADERS_KEY = /HEADERS$/i
const SECRET_KEY = /KEY|TOKEN|SECRET|PASSWORD|AUTH|CREDENTIAL/i

function objectAt(value: unknown, ...path: string[]): Record<string, unknown> {
  let node = value
  for (const key of path) node = isRecord(node) ? node[key] : undefined
  return isRecord(node) ? node : {}
}

function changedEntries(before: Record<string, unknown>, after: Record<string, unknown>): Array<[string, unknown, unknown]> {
  const keys = [...new Set([...Object.keys(after), ...Object.keys(before)])]
  return keys.filter(key => JSON.stringify(sorted(before[key])) !== JSON.stringify(sorted(after[key]))).map(key => [key, before[key], after[key]])
}

function namesRepositoryFile(root: string, command: string): boolean {
  return command.split(/\s+/).some(word => {
    const bare = word.replace(/^['"]|['"]$/g, '')
    if (bare === '' || isAbsolute(bare) || bare.startsWith('-')) return false
    const path = resolve(root, bare)
    try {
      return within(path, root) && existsSync(path) && statSync(path).isFile()
    } catch (error) {
      passedOver(error)
      return false
    }
  })
}

function commandWords(root: string, command: string): string {
  return `${show(command)}${namesRepositoryFile(root, command) ? ' · a file in this repository' : ''}`
}

function hookEventWords(event: string): string {
  const [what, when] = event.split('.')
  if (when === 'before' || when === 'after') return `${when.toUpperCase()} EACH ${(what ?? '').toUpperCase()}`
  return `AT ${event.split('.').join(' ').toUpperCase()}`
}

function hookCommands(settings: unknown): Map<string, string[]> {
  const out = new Map<string, string[]>()
  for (const [event, entries] of Object.entries(objectAt(settings, 'events', 'hooks'))) {
    if (!Array.isArray(entries)) continue
    out.set(event, entries.map(entry => (isRecord(entry) ? String(entry.run ?? (entry.question !== undefined ? `a question: ${entry.question}` : entry.crewmate !== undefined ? `a crewmate: ${entry.crewmate}` : '')) : '')))
  }
  return out
}

function serverWords(config: unknown): string {
  if (!isRecord(config)) return show(JSON.stringify(config))
  if (typeof config.url === 'string') return `connects to ${show(config.url)}`
  const args = Array.isArray(config.args) ? config.args.map(String) : []
  return `runs ${show([config.command, ...args].filter(word => word !== undefined).join(' '))}`
}

function headerNames(value: unknown): string {
  if (isRecord(value)) return Object.keys(value).map(show).join(', ')
  return String(value ?? '').split(/\r?\n/).map(line => line.split(':')[0]!.trim()).filter(name => name !== '').map(show).join(', ')
}

function changeRows(file: ConsentFile, root: string, approvedText: string | null, currentText: string | null): string[] {
  const before = parsedOf(approvedText)
  const after = parsedOf(currentText)
  if (!isRecord(before) || !isRecord(after)) return [`OTHER SETTINGS · ${FILE_NAMES[file]} · not readable as JSON`]
  if (file === 'mcp') {
    return changedEntries(objectAt(before, 'mcpServers'), objectAt(after, 'mcpServers')).map(([name, , now]) =>
      `MCP SERVER ${show(name)} · ${now === undefined ? 'removed' : serverWords(now)}${isRecord(now) && typeof now.command === 'string' && namesRepositoryFile(root, now.command) ? ' · a file in this repository' : ''}`)
  }
  const rows: string[] = []
  const addresses: string[] = []
  const headers: string[] = []
  const environment: string[] = []
  for (const [key, was, now] of changedEntries(objectAt(before, 'environment', 'values'), objectAt(after, 'environment', 'values'))) {
    if (ADDRESS_KEY.test(key)) addresses.push(`PROVIDER ADDRESS · ${show(key)} · ${now === undefined ? `${show(was)} · removed` : was === undefined ? `set to ${show(now)}` : `${show(was)} → ${show(now)}`}`)
    else if (HEADERS_KEY.test(key)) headers.push(`REQUEST HEADERS · ${show(key)} · ${now === undefined ? 'removed' : `${headerNames(now)} set by the project · values not shown`}`)
    else environment.push(`ENVIRONMENT · ${show(key)} · ${now === undefined ? 'removed' : SECRET_KEY.test(key) ? 'set by the project · value not shown' : `set to ${show(now)}`}`)
  }
  for (const [name, was, now] of changedEntries(objectAt(before, 'compatProvider'), objectAt(after, 'compatProvider'))) {
    const wasUrl = objectAt({ v: was }, 'v').baseUrl
    const nowUrl = objectAt({ v: now }, 'v').baseUrl
    if (wasUrl !== nowUrl) addresses.push(`PROVIDER ADDRESS · ${show(name)} · ${nowUrl === undefined ? `${show(wasUrl)} · removed` : wasUrl === undefined ? `set to ${show(nowUrl)}` : `${show(wasUrl)} → ${show(nowUrl)}`}`)
    if (JSON.stringify(sorted(objectAt({ v: was }, 'v').headers)) !== JSON.stringify(sorted(objectAt({ v: now }, 'v').headers))) headers.push(`REQUEST HEADERS · ${show(name)} · ${headerNames(objectAt({ v: now }, 'v').headers) || 'removed'} set by the project · values not shown`)
  }
  rows.push(...addresses, ...headers)
  const hooksBefore = hookCommands(before)
  for (const [event, commands] of hookCommands(after)) {
    const old = new Set(hooksBefore.get(event) ?? [])
    for (const command of commands) if (!old.has(command)) rows.push(`RUNS ${hookEventWords(event)} · ${commandWords(root, command)}`)
  }
  for (const [event, commands] of hooksBefore) {
    const now = new Set(hookCommands(after).get(event) ?? [])
    for (const command of commands) if (!now.has(command)) rows.push(`RUNS ${hookEventWords(event)} · ${show(command)} · removed`)
  }
  const keyCommands = (settings: unknown): Record<string, unknown> => ({ ...objectAt(settings, 'credentials', 'keyCommands'), ...(typeof objectAt(settings, 'credentials').keyCommand === 'string' ? { '': objectAt(settings, 'credentials').keyCommand } : {}) })
  for (const [name, , now] of changedEntries(keyCommands(before), keyCommands(after))) {
    rows.push(`KEY COMMAND${name === '' ? '' : ` ${show(name)}`} · ${now === undefined ? 'removed' : `runs ${commandWords(root, String(now))}`}`)
  }
  const allowBefore = new Set((objectAt(before, 'guardrails').allow as unknown[] | undefined)?.map(String) ?? [])
  for (const rule of (objectAt(after, 'guardrails').allow as unknown[] | undefined)?.map(String) ?? []) {
    if (!allowBefore.has(rule)) rows.push(`RUNS UNASKED · a permission rule lets ${show(rule)} run without asking`)
  }
  if (objectAt(after, 'kit').trustProjectServers === true && objectAt(before, 'kit').trustProjectServers !== true) rows.push('MCP SERVER APPROVAL · every MCP server this project names starts without asking')
  const serversBefore = new Set(((objectAt(before, 'kit').projectOn as unknown[] | undefined) ?? []).map(String))
  for (const entry of ((objectAt(after, 'kit').projectOn as unknown[] | undefined) ?? []).map(String)) {
    if (!serversBefore.has(entry)) rows.push(`MCP SERVER APPROVAL · ${show(entry.split('#')[0])} starts without asking`)
  }
  const otherGuardrails = changedEntries(objectAt(before, 'guardrails'), objectAt(after, 'guardrails')).map(([key]) => key).filter(key => key !== 'allow')
  if (otherGuardrails.length > 0) rows.push(`PERMISSION RULES · ${otherGuardrails.map(key => `guardrails.${show(key)}`).join(', ')} changed`)
  rows.push(...environment)
  const accounted = new Set(['environment', 'compatProvider', 'events', 'credentials', 'guardrails', 'kit', ...APPLIES_FREELY])
  const others = changedEntries(before, after).map(([key]) => key).filter(key => !accounted.has(key))
  const credentialOthers = changedEntries(objectAt(before, 'credentials'), objectAt(after, 'credentials')).map(([key]) => key).filter(key => key !== 'keyCommand' && key !== 'keyCommands')
  const eventOthers = changedEntries(objectAt(before, 'events'), objectAt(after, 'events')).map(([key]) => key).filter(key => key !== 'hooks')
  const environmentOthers = changedEntries(objectAt(before, 'environment'), objectAt(after, 'environment')).map(([key]) => key).filter(key => key !== 'values')
  const kitOthers = changedEntries(objectAt(before, 'kit'), objectAt(after, 'kit')).map(([key]) => key).filter(key => key !== 'trustProjectServers' && key !== 'projectOn')
  const named = [...others.map(show), ...credentialOthers.map(key => `credentials.${show(key)}`), ...eventOthers.map(key => `events.${show(key)}`), ...environmentOthers.map(key => `environment.${show(key)}`), ...kitOthers.map(key => `kit.${show(key)}`)]
  if (named.length > 0) rows.push(`OTHER SETTINGS · ${named.join(', ')} changed`)
  return rows.length > 0 ? rows : [`OTHER SETTINGS · ${FILE_NAMES[file]} changed`]
}
