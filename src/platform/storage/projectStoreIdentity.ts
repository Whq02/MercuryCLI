import { closeSync, openSync, readFileSync, readSync, readdirSync, realpathSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { directoryIdentity, directoryIdentityKey } from '../../daemon/control/directoryIdentity.js'
import { getErrnoCode } from '../errors/errors.js'
import { passedOver } from '../errors/passedOver.js'
import { isDirectory } from '../files/syncFileRead.js'

type StoreDirectoryIdentity = ReturnType<typeof directoryIdentity>

export type ProjectStoreReadFailure = { path: string; error: unknown }

type ReadFailureSink = (path: string, error: unknown) => void

function isAbsenceError(error: unknown): boolean {
  const code = getErrnoCode(error)
  return code === 'ENOENT' || code === 'ENOTDIR'
}

export type StoreSpellingRules = {
  fold: (dir: string) => string
  slugMatches: (name: string, spelling: string) => boolean
  spellingBody?: (name: string) => string | null
  foldCanMergeDistinctDirs?: (identityCanonical: string, spelling: string) => boolean
}

const SLUG_TAIL = /-[0-9a-f]{8}$/
const TRANSCRIPT_NAME = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.jsonl$/i
const CWD_FIELD = /"cwd"\s*:\s*"((?:[^"\\]|\\.)*)"/
const CWD_HEAD_FAST_BYTES = 4096
const CWD_HEAD_BYTES = 65536
const CARD_FILE = 'project.json'
export function resolveDirectoryIdentity(dir: string): StoreDirectoryIdentity {
  try {
    return directoryIdentity(dir)
  } catch {
    const canonical = dir.normalize('NFC')
    return { canonical, key: directoryIdentityKey(canonical, null), exists: false }
  }
}

export function projectDirectoryIdentity(dir: string, fold: (dir: string) => string): StoreDirectoryIdentity {
  const first = resolveDirectoryIdentity(fold(dir))
  const canonical = fold(first.canonical)
  return canonical === first.canonical ? first : resolveDirectoryIdentity(canonical)
}

function readHead(file: string, bytes: number, onFailure?: ReadFailureSink): string | null {
  let fd: number
  try {
    fd = openSync(file, 'r')
  } catch (error) {
    passedOver(error)
    if (!isAbsenceError(error)) onFailure?.(file, error)
    return null
  }
  try {
    const buffer = Buffer.allocUnsafe(bytes)
    const read = readSync(fd, buffer, 0, bytes, 0)
    return buffer.subarray(0, read).toString('utf8')
  } catch (error) {
    passedOver(error)
    onFailure?.(file, error)
    return null
  } finally {
    closeSync(fd)
  }
}

function cardDir(store: string): string | null {
  let text: string
  try {
    text = readFileSync(join(store, CARD_FILE), 'utf8')
  } catch (error) {
    passedOver(error)
    return null
  }
  try {
    const card = JSON.parse(text) as { dir?: unknown }
    return typeof card.dir === 'string' && card.dir.length > 0 ? card.dir : null
  } catch (error) {
    passedOver(error)
    return null
  }
}

function newestTranscriptCwd(store: string, onFailure?: ReadFailureSink): string | null {
  let names: string[]
  try {
    names = readdirSync(store)
  } catch (error) {
    passedOver(error)
    if (!isAbsenceError(error)) onFailure?.(store, error)
    return null
  }
  let newest: { file: string; mtime: number } | null = null
  for (const name of names) {
    if (!TRANSCRIPT_NAME.test(name)) continue
    const file = join(store, name)
    try {
      const facts = statSync(file)
      if (facts.size > 0 && (newest === null || facts.mtimeMs > newest.mtime)) newest = { file, mtime: facts.mtimeMs }
    } catch (error) {
      passedOver(error)
      if (!isAbsenceError(error)) onFailure?.(file, error)
    }
  }
  if (newest === null) return null
  const fastHead = readHead(newest.file, CWD_HEAD_FAST_BYTES, onFailure)
  if (fastHead === null) return null
  let match = CWD_FIELD.exec(fastHead)
  if (match === null && fastHead.length >= CWD_HEAD_FAST_BYTES) {
    const fullHead = readHead(newest.file, CWD_HEAD_BYTES, onFailure)
    match = fullHead === null ? null : CWD_FIELD.exec(fullHead)
  }
  if (match === null) return null
  try {
    return JSON.parse(`"${match[1]}"`) as string
  } catch (error) {
    passedOver(error)
    return null
  }
}

function spellingBody(name: string, rules: StoreSpellingRules): string | null {
  return rules.spellingBody === undefined ? (SLUG_TAIL.test(name) ? name.slice(0, -9) : null) : rules.spellingBody(name)
}

function caseVariantSpelling(name: string, canonical: string, rules: StoreSpellingRules): string | null {
  const body = spellingBody(name, rules)
  if (body === null || body.length !== canonical.length) return null
  let spelling = ''
  for (let index = 0; index < canonical.length; index++) {
    const own = canonical[index]!
    const theirs = body[index]!
    if (/[a-zA-Z]/.test(own)) {
      if (theirs.toLowerCase() !== own.toLowerCase()) return null
      spelling += theirs
    } else {
      spelling += own
    }
  }
  return spelling === canonical ? null : spelling
}

function keyedBySpelling(name: string, spelling: string, rules: StoreSpellingRules): boolean {
  const folded = rules.fold(spelling.normalize('NFC'))
  if (rules.slugMatches(name, folded)) return true
  try {
    const resolved = rules.fold(realpathSync(folded).normalize('NFC'))
    return resolved !== folded && rules.slugMatches(name, resolved)
  } catch (error) {
    passedOver(error)
    return false
  }
}

function sameIdentityFast(
  spelling: string,
  identity: StoreDirectoryIdentity,
  rules: StoreSpellingRules,
): boolean {
  const nfc = spelling.normalize('NFC')
  if (nfc === identity.canonical) return true
  const mayMergeDistinct = rules.foldCanMergeDistinctDirs !== undefined ? rules.foldCanMergeDistinctDirs(identity.canonical, nfc) : true
  if (identity.exists && identity.key.startsWith('file:') && !mayMergeDistinct) {
    try {
      const st = statSync(nfc, { bigint: true })
      return st.isDirectory() && directoryIdentityKey(nfc, st) === identity.key
    } catch (error) {
      if (isAbsenceError(error)) return false
      passedOver(error)
    }
  }
  return projectDirectoryIdentity(nfc, rules.fold).key === identity.key
}

function storeOwnsIdentity(
  store: string,
  name: string,
  identity: StoreDirectoryIdentity,
  rules: StoreSpellingRules,
  onFailure?: ReadFailureSink,
): boolean {
  const recorded = cardDir(store)
  if (recorded !== null) return sameIdentityFast(recorded, identity, rules)
  const claims = (spelling: string): boolean =>
    keyedBySpelling(name, spelling, rules) && sameIdentityFast(spelling, identity, rules)
  const variant = caseVariantSpelling(name, identity.canonical, rules)
  if (variant !== null && claims(variant)) return true
  const cwd = newestTranscriptCwd(store, onFailure)
  return cwd !== null && claims(cwd)
}

function olderSpellingStore(projects: string, identity: StoreDirectoryIdentity, candidate: string, rules: StoreSpellingRules, onFailure?: ReadFailureSink): string | null {
  let entries: import('node:fs').Dirent[]
  try {
    entries = readdirSync(projects, { withFileTypes: true })
  } catch (error) {
    passedOver(error)
    if (!isAbsenceError(error)) onFailure?.(projects, error)
    return null
  }
  let chosen: { name: string; mtime: number } | null = null
  for (const entry of entries) {
    const name = entry.name
    if (name === candidate || spellingBody(name, rules) === null) continue
    if (!entry.isDirectory() && !entry.isSymbolicLink()) continue
    const store = join(projects, name)
    if (entry.isSymbolicLink()) {
      try {
        if (!statSync(store).isDirectory()) continue
      } catch (error) {
        passedOver(error)
        if (!isAbsenceError(error)) onFailure?.(store, error)
        continue
      }
    }
    if (!storeOwnsIdentity(store, name, identity, rules, onFailure)) continue
    let mtime = 0
    try {
      mtime = statSync(store).mtimeMs
    } catch (error) {
      passedOver(error)
      if (!isAbsenceError(error)) onFailure?.(store, error)
      continue
    }
    if (chosen === null || mtime > chosen.mtime || (mtime === chosen.mtime && name < chosen.name)) chosen = { name, mtime }
  }
  return chosen === null ? null : join(projects, chosen.name)
}

export function resolveProjectStore(
  projects: string,
  identity: StoreDirectoryIdentity,
  candidate: string,
  rules: StoreSpellingRules,
  onReadFailure?: (failure: ProjectStoreReadFailure) => void,
): string {
  const own = join(projects, candidate)
  if (!identity.exists || isDirectory(own)) return own
  let firstFailure: ProjectStoreReadFailure | null = null
  const noteFailure: ReadFailureSink = (path, error) => {
    if (firstFailure === null) firstFailure = { path, error }
  }
  const older = olderSpellingStore(projects, identity, candidate, rules, noteFailure)
  if (older !== null) return older
  if (firstFailure !== null) onReadFailure?.(firstFailure)
  return own
}
