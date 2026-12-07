
import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, unlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { logForDebugging } from '../../platform/logs/debugLog.js'
import { errorMessage, isENOENT } from '../../platform/errors/errors.js'
import { bufferTokens, currentBufferPath, readBuffer, type MnemeObservation } from './mnemeBuffer.js'
import { mnemeEnabled, mnemeLibraryDir } from './mnemeGates.js'
import { durableAtomicPublishSync, renameWithWin32RetrySync } from '../../platform/substrate/durablePublish.js'
import {
  HISTORY_HEADING,
  MAX_DOC_TOKENS,
  MIN_DOC_TOKENS,
  applyRevision,
  computeDocTokens,
  docFileName,
  emptyDoc,
  expandSeqRange,
  liveSeqs,
  mergeDocs,
  pickMergePartner,
  slugify,
  splitDoc,
  type MnemeEntry,
  type MnemeTopicDoc,
} from './mnemeTopicDocs.js'
import { listArchiveDocs, listTopicDocs, readLibraryMeta, writeDoc, writeLibraryMeta } from './mnemeLibrary.js'
import { tidyLibrary, type TidyResult } from './mnemeArchive.js'
import { publishFrontPage } from './mnemeFrontPage.js'
import { movePin, pinFact, readPins, readUsage, type PinRecord } from './mnemeUsage.js'
import { mergeProfile, profilesMerge, type MergeProfile } from './mnemeSimilarity.js'
import type { MemoryApplicability } from './memoryApplicability.js'
import { passedOver } from '../../platform/errors/passedOver.js'

export { libraryMetaPath, listArchiveDocs, listTopicDocs, readLibraryMeta, writeDoc, writeLibraryMeta } from './mnemeLibrary.js'

const oneLine = (s: string): string => s.replace(/[\r\n]+/g, ' ')
const sigSafe = (s: string): string => s.replace(/[,<>\r\n]+/g, '-')

export const CONSOLIDATE_TOKENS = 5000
export const CONSOLIDATE_AGE_MS = 24 * 60 * 60 * 1000
export const PINNED_ROW_WAITS = 'a pinned rule waits'

export function pinnedRowWaits(rows: readonly MnemeObservation[]): boolean {
  return rows.some(row => row.pin === true)
}

export interface AssignedRow extends MnemeObservation {
  seq: number
}

interface MnemeDraftEntry {
  text: string
  seq: number
  time: string
  source: string
  supersedes?: string
}

interface MnemeDraftBlock {
  topicSlug: string
  summary?: string
  heading?: string
  entries: MnemeDraftEntry[]
}

export interface MnemeDraft {
  blocks: MnemeDraftBlock[]
}

export type MnemeRewriter = (input: {
  rows: readonly AssignedRow[]
  catalog: ReadonlyArray<{ id: string; slug: string; summary: string }>
}) => MnemeDraft

export const deterministicRewriter: MnemeRewriter = ({ rows }) => {
  const bySlug = new Map<string, MnemeDraftBlock>()
  for (const r of rows) {
    const slug = slugify(r.topicHint ?? 'general')
    let block = bySlug.get(slug)
    if (!block) {
      block = { topicSlug: slug, summary: r.topicHint ?? 'general notes', heading: 'notes', entries: [] }
      bySlug.set(slug, block)
    }
    block.entries.push({ text: r.text, seq: r.seq, time: r.ts, source: r.source })
  }
  return { blocks: [...bySlug.values()] }
}

export function validateDraft(
  draft: MnemeDraft,
  input: { rows: readonly AssignedRow[]; libraryLiveSeqs: ReadonlySet<number>; userAskedSeqs?: ReadonlySet<number> },
): { ok: true } | { ok: false; reason: string } {
  if (!draft || !Array.isArray(draft.blocks)) return { ok: false, reason: 'draft is not {blocks[]}' }
  const bySeq = new Map(input.rows.map(r => [r.seq, r]))
  const seen = new Set<number>()
  const supersededBatch = new Map<number, number>()
  const supersededLib = new Set<number>()
  const userAsked = new Set([...(input.userAskedSeqs ?? []), ...input.rows.filter(r => r.pin || r.asked).map(r => r.seq)])
  for (const block of draft.blocks) {
    if (typeof block.topicSlug !== 'string' || slugify(block.topicSlug) !== block.topicSlug || !block.topicSlug) {
      return { ok: false, reason: `block slug not slug-safe: '${String(block.topicSlug)}'` }
    }
    if (!Array.isArray(block.entries) || block.entries.length === 0) {
      return { ok: false, reason: `block ${block.topicSlug} has no entries` }
    }
    for (const e of block.entries) {
      const row = bySeq.get(e.seq)
      if (!row) return { ok: false, reason: `entry seq ${e.seq} was not assigned in this batch (invention)` }
      if (seen.has(e.seq)) return { ok: false, reason: `seq ${e.seq} appears twice as a live entry` }
      seen.add(e.seq)
      if (!e.text || typeof e.text !== 'string' || !e.text.trim()) {
        return { ok: false, reason: `seq ${e.seq} has empty text (evidence lost)` }
      }
      if (e.time !== row.ts || e.source !== row.source) {
        return { ok: false, reason: `seq ${e.seq} signature cues rewritten (time/source must move with the entry)` }
      }
      if (e.supersedes !== undefined) {
        const targets = expandSeqRange(e.supersedes)
        if (targets.length === 0) return { ok: false, reason: `seq ${e.seq} has unparseable supersedes '${e.supersedes}'` }
        for (const t of targets) {
          if (userAsked.has(t)) return { ok: false, reason: `seq ${t} is a rule the user asked for — only the user changes it, in /memory` }
          if (bySeq.has(t)) {
            if (t === e.seq) return { ok: false, reason: `seq ${e.seq} supersedes itself` }
            if (supersededBatch.has(t)) return { ok: false, reason: `batch seq ${t} superseded twice` }
            supersededBatch.set(t, e.seq)
          } else if (!input.libraryLiveSeqs.has(t)) {
            return { ok: false, reason: `supersedes target ${t} is neither in this batch nor live in the library` }
          } else {
            if (supersededLib.has(t)) return { ok: false, reason: `library seq ${t} superseded twice in one draft` }
            supersededLib.add(t)
          }
        }
      }
    }
  }
  for (const r of input.rows) {
    if (!seen.has(r.seq) && !supersededBatch.has(r.seq)) {
      return { ok: false, reason: `input seq ${r.seq} dropped — neither live nor explicitly superseded (conservation)` }
    }
    if (seen.has(r.seq) && supersededBatch.has(r.seq)) {
      return { ok: false, reason: `input seq ${r.seq} is both live and superseded` }
    }
  }
  return { ok: true }
}

interface ConsolidateResult {
  consolidated: boolean
  reason: string
  docsTouched: string[]
  entries: number
  refusedDraft?: string
  tidy?: { archived: number; restored: number; merged: number; topicsArchived: string[]; conserved: boolean }
}

const LOCK_STALE_MS = 5 * 60 * 1000
const LOCK_DEAD_GRACE_MS = 15 * 1000

export function pidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === 'EPERM'
  }
}

export function acquireConsolidateLock(dir: string): boolean {
  const lock = join(dir, '.consolidate.lock')
  const take = (): boolean => {
    mkdirSync(dir, { recursive: true })
    mkdirSync(lock)
    try {
      writeFileSync(join(lock, 'pid'), String(process.pid), 'utf8')
    } catch (error) {
      passedOver(error)
    }
    return true
  }
  try {
    return take()
  } catch {
    try {
      const ageMs = Date.now() - statSync(lock).mtimeMs
      let holderDead = false
      try {
        const pid = Number(readFileSync(join(lock, 'pid'), 'utf8').trim())
        holderDead = Number.isInteger(pid) && pid > 0 && !pidAlive(pid)
      } catch (error) {
        passedOver(error)
      }
      if ((holderDead && ageMs > LOCK_DEAD_GRACE_MS) || ageMs > LOCK_STALE_MS) {
        rmSync(lock, { recursive: true, force: true })
        return take()
      }
    } catch (error) {
      passedOver(error)
    }
    return false
  }
}

export function releaseConsolidateLock(dir: string): void {
  const lock = join(dir, '.consolidate.lock')
  if (!consolidateLockOwnedBy(lock, process.pid)) return
  try {
    rmSync(lock, { recursive: true, force: true })
  } catch (error) {
    passedOver(error)
  }
}

export function consolidateLockOwnedBy(lock: string, pid: number): boolean {
  let raw: string
  try {
    raw = readFileSync(join(lock, 'pid'), 'utf8')
  } catch (e) {
    if (isENOENT(e)) return true
    logForDebugging(`mneme: the holder of the consolidation lock ${lock} could not be read (${errorMessage(e)}), so the lock is left to go stale`)
    return false
  }
  const holder = Number(raw.trim())
  return !Number.isInteger(holder) || holder <= 0 || holder === pid
}

function rowHash(r: { ts: string; source: string; text: string }): string {
  const s = `${r.ts}\u0000${r.source}\u0000${r.text}`
  let h = 0x811c9dc5
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i)
    h = Math.imul(h, 0x01000193)
  }
  return (h >>> 0).toString(16)
}

function allLibrarySeqs(dir: string): Set<number> {
  const out = new Set<number>()
  for (const d of [...listTopicDocs(dir), ...listArchiveDocs(dir)]) {
    for (const s of d.sections) for (const e of s.entries) out.add(e.seq)
    for (const e of d.history) out.add(e.seq)
  }
  return out
}

interface ManifestRow {
  seq: number
  h: string
  pin?: true
  asked?: true
  applicability?: MemoryApplicability
}

interface Consumed {
  files: string[]
  rows: MnemeObservation[]
  staleManifests: string[]
  landedCount: number
  landedPins: ManifestRow[]
}

export function claimBufferFile(dir: string, stem: string): string | null {
  const current = currentBufferPath(dir)
  if (!existsSync(current)) return null
  const claim = join(dir, `${stem}-${process.pid}-${Date.now().toString(36)}.jsonl`)
  try {
    renameWithWin32RetrySync(current, claim)
    return claim
  } catch (error) {
    if (isENOENT(error)) return null
    throw error
  }
}

function consumeBuffer(dir: string): Consumed {
  const files: string[] = []
  const staleManifests: string[] = []
  try {
    const names = readdirSync(dir)
    files.push(
      ...names
        .filter(n => /^consuming-.*\.jsonl$/.test(n))
        .sort()
        .map(n => join(dir, n)),
    )
    staleManifests.push(
      ...names
        .filter(n => /^batch-\d+-\d+\.json$/.test(n))
        .sort()
        .map(n => join(dir, n)),
    )
  } catch (error) {
    if (!isENOENT(error)) throw error
  }
  const current = currentBufferPath(dir)
  if (existsSync(current)) {
    const consuming = join(dir, `consuming-${process.pid}-${Date.now().toString(36)}.jsonl`)
    try {
      renameWithWin32RetrySync(current, consuming)
      files.push(consuming)
    } catch (error) {
      if (!isENOENT(error)) throw error
    }
  }
  const landedByHash = new Map<string, ManifestRow>()
  for (const m of staleManifests) {
    try {
      const parsed = JSON.parse(readFileSync(m, 'utf8')) as { rows?: ManifestRow[] }
      for (const r of parsed.rows ?? []) if (typeof r?.h === 'string' && typeof r?.seq === 'number') landedByHash.set(r.h, r)
    } catch {
      logForDebugging(`mneme consumeBuffer: unreadable batch manifest ${m}`)
    }
  }
  const librarySeqs = landedByHash.size > 0 ? allLibrarySeqs(dir) : null
  const rows: MnemeObservation[] = []
  const landedPins: ManifestRow[] = []
  let landedCount = 0
  const unread = new Set<string>()
  for (const f of files) {
    try {
      for (const line of readFileSync(f, 'utf8').split('\n')) {
        if (!line.trim()) continue
        try {
          const row = JSON.parse(line) as MnemeObservation
          if (typeof row?.text === 'string' && typeof row?.source === 'string' && typeof row?.ts === 'string') {
            if (librarySeqs) {
              const landed = landedByHash.get(rowHash(row))
              if (landed !== undefined && librarySeqs.has(landed.seq)) {
                landedCount++
                if (landed.pin === true) landedPins.push(landed)
                continue
              }
            }
            rows.push(row)
          }
        } catch {
          logForDebugging('mneme consumeBuffer: skipped malformed row')
        }
      }
    } catch (e) {
      if (!isENOENT(e)) {
        logForDebugging(`mneme consumeBuffer: ${f} could not be read (${errorMessage(e)}), so it is left for a later run`)
        unread.add(f)
      }
    }
  }
  if (unread.size > 0) files.splice(0, files.length, ...files.filter(f => !unread.has(f)))
  if (landedCount > 0) logForDebugging(`mneme consumeBuffer: ${landedCount} row(s) already landed pre-crash (manifest dedup)`)
  return { files, rows, staleManifests, landedCount, landedPins }
}

function replayLandedPins(dir: string, landedPins: readonly ManifestRow[], now: Date): void {
  const docs = [...listTopicDocs(dir), ...listArchiveDocs(dir)]
  const live = new Set<number>()
  const supersededBy = new Map<number, number>()
  for (const d of docs) {
    for (const s of liveSeqs(d)) live.add(s)
    for (const e of d.history) if (e.supersededBy !== undefined) supersededBy.set(e.seq, e.supersededBy)
  }
  for (const pin of readPins(dir)) {
    let seq = pin.seq
    let hops = 0
    while (!live.has(seq) && supersededBy.has(seq) && hops < 100) {
      seq = supersededBy.get(seq)!
      hops++
    }
    if (seq !== pin.seq && live.has(seq)) movePin(pin.seq, seq, dir)
  }
  for (const row of landedPins) {
    if (live.has(row.seq)) pinFact(row.seq, dir, now, { asked: row.asked === true, applicability: row.applicability })
  }
}

function unlinkConsumedFiles(files: readonly string[]): number {
  let left = 0
  for (const f of files) {
    try {
      unlinkSync(f)
    } catch (e) {
      if (isENOENT(e)) continue
      left++
      logForDebugging(`mneme consolidate: ${f} could not be removed (${errorMessage(e)}), so this run's batch manifests are kept to dedupe it next run`)
    }
  }
  return left
}

function unlinkBatchManifests(manifests: readonly string[]): void {
  for (const m of manifests) {
    try {
      unlinkSync(m)
    } catch (e) {
      if (!isENOENT(e)) logForDebugging(`mneme consolidate: the batch manifest ${m} could not be removed (${errorMessage(e)})`)
    }
  }
}

function restoreConsumed(dir: string, files: string[]): void {
  for (const f of files) {
    try {
      appendFileSync(currentBufferPath(dir), readFileSync(f, 'utf8'), 'utf8')
      unlinkSync(f)
    } catch (e) {
      logForDebugging(`mneme restoreConsumed left ${f} in place: ${String(e)}`)
    }
  }
}

function tidySummary(tidy: TidyResult): NonNullable<ConsolidateResult['tidy']> {
  return { archived: tidy.archived, restored: tidy.restored, merged: tidy.merged, topicsArchived: tidy.topicsArchived, conserved: tidy.conserved }
}

function replacementAllowed(target: number, pins: readonly PinRecord[], libraryLive: ReadonlySet<number>): boolean {
  const pin = pins.find(p => p.seq === target)
  return pin?.asked !== true && libraryLive.has(target)
}

function mergeRestatements(draft: MnemeDraft, rows: readonly AssignedRow[], docs: readonly MnemeTopicDoc[], pins: readonly PinRecord[]): void {
  const protectedSeqs = new Set([...pins.map(p => p.seq), ...rows.filter(r => r.pin || r.asked || r.replaces !== undefined).map(r => r.seq)])
  const entries = draft.blocks.flatMap(b => b.entries)
  const claimed = new Set(entries.flatMap(e => e.supersedes ? expandSeqRange(e.supersedes) : []))
  const candidates = [...entries, ...docs.flatMap(d => d.sections.flatMap(s => s.entries))]
  const profiles = new Map<MnemeEntry, MergeProfile>()
  const profileOf = (entry: MnemeEntry): MergeProfile => {
    let profile = profiles.get(entry)
    if (profile === undefined) profiles.set(entry, (profile = mergeProfile(entry.text)))
    return profile
  }
  for (const newer of [...entries].sort((a, b) => b.time.localeCompare(a.time) || b.seq - a.seq)) {
    if (claimed.has(newer.seq) || newer.supersedes) continue
    const targets: number[] = []
    for (const older of candidates) {
      if (older.seq === newer.seq || protectedSeqs.has(older.seq) || claimed.has(older.seq) || (older.supersedes && entries.includes(older))) continue
      const oldTime = Date.parse(older.time)
      const newTime = Date.parse(newer.time)
      if (!Number.isFinite(oldTime) || !Number.isFinite(newTime) || oldTime > newTime || (oldTime === newTime && older.seq > newer.seq)) continue
      if (!profilesMerge(profileOf(older), profileOf(newer))) continue
      targets.push(older.seq)
      claimed.add(older.seq)
    }
    if (targets.length) newer.supersedes = targets.sort((a, b) => a - b).join(',')
  }
  for (const block of draft.blocks) block.entries = block.entries.filter(e => !claimed.has(e.seq))
  draft.blocks = draft.blocks.filter(b => b.entries.length > 0)
}

function applyNamedReplacements(draft: MnemeDraft, rows: readonly AssignedRow[], pins: readonly PinRecord[], libraryLive: ReadonlySet<number>): void {
  const named = new Set<number>()
  for (const block of draft.blocks) {
    for (const e of block.entries) for (const t of e.supersedes ? expandSeqRange(e.supersedes) : []) named.add(t)
  }
  for (const row of rows) {
    const target = row.replaces
    if (target === undefined || named.has(target) || !replacementAllowed(target, pins, libraryLive)) continue
    for (const block of draft.blocks) {
      const entry = block.entries.find(e => e.seq === row.seq)
      if (!entry) continue
      entry.supersedes = entry.supersedes ? `${entry.supersedes},${target}` : String(target)
      named.add(target)
      break
    }
  }
}

function tidyUp(dir: string, now: Date, alreadyTouched: Set<string>): TidyResult {
  const topics = new Map(listTopicDocs(dir).map(d => [d.slug, d]))
  const archives = new Map(listArchiveDocs(dir).map(d => [d.slug, d]))
  const result = tidyLibrary({ topics, archives, pins: readPins(dir), usage: readUsage(dir), now })
  if (!result.conserved) {
    logForDebugging('memory tidy-up refused: the seq census changed — nothing written')
    return result
  }
  for (const [from, to] of result.pinMoves) movePin(from, to, dir)
  for (const slug of result.touchedTopics) {
    const doc = topics.get(slug)
    if (doc) writeDoc(doc, dir)
  }
  for (const slug of result.touchedArchives) {
    const doc = archives.get(slug)
    if (doc) writeDoc(doc, dir)
  }
  for (const slug of result.removedTopics) {
    const stale = join(dir, docFileName(slug))
    try {
      if (existsSync(stale)) unlinkSync(stale)
    } catch (e) {
      if (!isENOENT(e)) logForDebugging(`memory tidy-up: the merged topic page ${stale} could not be removed (${errorMessage(e)}), so its entries stand in two pages until a later tidy-up`)
    }
    alreadyTouched.delete(slug)
  }
  for (const slug of result.touchedTopics) alreadyTouched.add(slug)
  return result
}

export function maybeConsolidate(
  opts: {
    rewriter?: MnemeRewriter
    force?: boolean
    dir?: string
    now?: Date
  } = {},
): ConsolidateResult {
  const none = (reason: string): ConsolidateResult => ({ consolidated: false, reason, docsTouched: [], entries: 0 })
  if (!mnemeEnabled()) return none('memory off')
  const dir = opts.dir ?? mnemeLibraryDir()
  const peek = readBuffer(dir)
  let staleConsuming = false
  try {
    staleConsuming = readdirSync(dir).some(n => /^consuming-.*\.jsonl$/.test(n))
  } catch (error) {
    if (!isENOENT(error)) return none(`error: ${errorMessage(error).slice(0, 120)}`)
  }
  const now = opts.now ?? new Date()
  if (peek.length === 0 && !staleConsuming) {
    if (!opts.force) return none('buffer empty')
    if (!acquireConsolidateLock(dir)) return none('consolidation in progress (lock held)')
    try {
      mkdirSync(dir, { recursive: true })
      const tidy = tidyUp(dir, now, new Set())
      publishFrontPage(dir, now)
      return { ...none('tidy-up only (buffer empty)'), tidy: tidySummary(tidy) }
    } catch (e) {
      logForDebugging(`memory tidy-up failed: ${String(e)}`)
      return none(`error: ${String(e).slice(0, 120)}`)
    } finally {
      releaseConsolidateLock(dir)
    }
  }
  if (!opts.force && !staleConsuming) {
    const oldest = Date.parse(peek[0]!.ts)
    const dueBySize = bufferTokens(dir) >= CONSOLIDATE_TOKENS
    const dueByAge = Number.isFinite(oldest) && now.getTime() - oldest >= CONSOLIDATE_AGE_MS
    if (!dueBySize && !dueByAge && !pinnedRowWaits(peek)) return none('below thresholds')
  }
  if (!acquireConsolidateLock(dir)) return none('consolidation in progress (lock held)')
  let consumed: Consumed = { files: [], rows: [], staleManifests: [], landedCount: 0, landedPins: [] }
  try {
    consumed = consumeBuffer(dir)
    const rows = consumed.rows
    if (consumed.landedCount > 0) {
      replayLandedPins(dir, consumed.landedPins, now)
      publishFrontPage(dir, now)
    }
    if (rows.length === 0) {
      if (consumed.landedCount > 0) {
        const left = unlinkConsumedFiles(consumed.files)
        if (left === 0) unlinkBatchManifests(consumed.staleManifests)
        return none(left === 0 ? 'crashed batch had fully landed; cleanup completed' : `crashed batch had fully landed; cleanup left ${left} file(s) it could not remove`)
      }
      restoreConsumed(dir, consumed.files)
      return none('buffer empty')
    }
    const meta = readLibraryMeta(dir)
    const assigned: AssignedRow[] = rows.map((r, i) => ({ ...r, seq: meta.seqCounter + 1 + i }))
    const docs = listTopicDocs(dir)
    const archives = new Map(listArchiveDocs(dir).map(doc => [doc.id, doc]))
    const libraryDocs = [...docs, ...archives.values()]
    const catalog = docs.map(d => ({ id: d.id, slug: d.slug, summary: d.summary }))
    const libraryLive = new Set<number>()
    for (const d of libraryDocs) for (const s of liveSeqs(d)) libraryLive.add(s)
    const pinsBefore = readPins(dir)
    const userAskedSeqs = new Set<number>([...pinsBefore.filter(p => p.asked).map(p => p.seq), ...assigned.filter(r => r.asked === true).map(r => r.seq)])

    const rewriter = opts.rewriter ?? deterministicRewriter
    const draft = rewriter({ rows: assigned, catalog })
    applyNamedReplacements(draft, assigned, pinsBefore, libraryLive)
    if (rewriter === deterministicRewriter) mergeRestatements(draft, assigned, libraryDocs, pinsBefore)
    const verdict = validateDraft(draft, { rows: assigned, libraryLiveSeqs: libraryLive, userAskedSeqs })
    if (!verdict.ok) {
      restoreConsumed(dir, consumed.files)
      return { ...none(`draft refused: ${verdict.reason}`), refusedDraft: verdict.reason }
    }

    const nowIso = now.toISOString()
    writeLibraryMeta(
      { version: 1, seqCounter: meta.seqCounter + assigned.length, lastConsolidatedAt: nowIso },
      dir,
    )
    const manifestPath = join(dir, `batch-${meta.seqCounter + 1}-${meta.seqCounter + assigned.length}.json`)
    const manifestRows: ManifestRow[] = assigned.map(r => ({ seq: r.seq, h: rowHash(r), ...(r.pin === true ? { pin: true as const } : {}), ...(r.pin === true && r.asked === true ? { asked: true as const, ...(r.applicability ? { applicability: r.applicability } : {}) } : {}) }))
    durableAtomicPublishSync(manifestPath, JSON.stringify({ version: 1, rows: manifestRows }))
    const byId = new Map(docs.map(d => [d.slug, d]))
    const bySeq = new Map(assigned.map(r => [r.seq, r]))
    const supersededBatchSeqs = new Set<number>()
    for (const block of draft.blocks) {
      for (const e of block.entries) {
        for (const t of e.supersedes ? expandSeqRange(e.supersedes) : []) {
          if (bySeq.has(t)) supersededBatchSeqs.add(t)
        }
      }
    }
    const supersededInBatch = new Set(supersededBatchSeqs)
    const touched = new Set<string>()
    const touchedArchives = new Set<string>()
    const pinnedSeqs = new Set(readPins(dir).map(p => p.seq))
    const pinMoves: Array<[number, number]> = []
    let entries = 0
    for (const block of draft.blocks) {
      let doc = byId.get(block.topicSlug)
      if (!doc) {
        doc = emptyDoc(block.topicSlug, block.summary ?? block.topicSlug.replace(/-/g, ' '), nowIso)
        byId.set(block.topicSlug, doc)
      }
      let heading = oneLine(block.heading ?? '').trim() || 'notes'
      if (heading.toLowerCase() === HISTORY_HEADING) heading = 'notes'
      for (const e of block.entries) {
        const entry: MnemeEntry = { text: oneLine(e.text).trim(), seq: e.seq, time: e.time, source: sigSafe(e.source).trim(), supersedes: e.supersedes }
        const applied = applyRevision(doc, entry, heading)
        entries++
        for (const t of e.supersedes ? expandSeqRange(e.supersedes) : []) {
          if (pinnedSeqs.has(t)) pinMoves.push([t, e.seq])
        }
        const handled = new Set(applied.superseded)
        for (const t of e.supersedes ? expandSeqRange(e.supersedes) : []) {
          const origin = bySeq.get(t)
          if (origin && supersededBatchSeqs.has(t)) {
            doc.history.push({ text: oneLine(origin.text).trim(), seq: t, time: origin.ts, source: sigSafe(origin.source).trim(), supersededBy: e.seq })
            supersededBatchSeqs.delete(t)
            continue
          }
          if (bySeq.has(t) || handled.has(t)) continue
          for (const [otherSlug, other] of [...byId, ...archives]) {
            if (other === doc || !liveSeqs(other).has(t)) continue
            for (const s of other.sections) {
              const at = s.entries.findIndex(x => x.seq === t)
              if (at >= 0) {
                other.history.push({ ...s.entries[at]!, supersededBy: e.seq })
                s.entries.splice(at, 1)
                break
              }
            }
            other.updated = nowIso
            other.updateLog.push(`${nowIso} seq ${t} superseded by ${e.seq} (in topic-${doc.slug})`)
            if (archives.get(otherSlug) === other) touchedArchives.add(otherSlug)
            else touched.add(otherSlug)
            break
          }
        }
      }
      doc.updated = nowIso
      doc.updateLog.push(`${nowIso} +${block.entries.length} entr${block.entries.length === 1 ? 'y' : 'ies'} (seq ${block.entries[0]!.seq}–${block.entries[block.entries.length - 1]!.seq})`)
      touched.add(doc.slug)
    }

    mkdirSync(dir, { recursive: true })
    for (const slug of [...touched]) {
      const doc = byId.get(slug)!
      if (computeDocTokens(doc) > MAX_DOC_TOKENS) {
        const split = splitDoc(doc, nowIso, new Set(byId.keys()))
        if (split) {
          byId.set(split[0].slug, split[0])
          byId.set(split[1].slug, split[1])
          touched.add(split[0].slug)
          touched.add(split[1].slug)
        }
      }
    }
    for (const slug of [...touched]) {
      const doc = byId.get(slug)
      if (!doc || computeDocTokens(doc) >= MIN_DOC_TOKENS) continue
      const partner = pickMergePartner(doc, [...byId.values()])
      if (partner) {
        mergeDocs(partner, doc, nowIso)
        byId.delete(slug)
        touched.delete(slug)
        touched.add(partner.slug)
        const stale = join(dir, docFileName(slug))
        if (existsSync(stale)) unlinkSync(stale)
      }
    }

    for (const id of touchedArchives) writeDoc(archives.get(id)!, dir)
    for (const slug of touched) {
      const doc = byId.get(slug)
      if (doc) writeDoc(doc, dir)
    }
    let tidy: TidyResult = { archived: 0, restored: 0, merged: 0, topicsArchived: [], conserved: true, touchedTopics: new Set(), touchedArchives: new Set(), removedTopics: new Set(), pinMoves: [] }
    try {
      for (const [from, to] of pinMoves) movePin(from, to, dir)
      for (const row of assigned) {
        if (row.pin === true && !supersededInBatch.has(row.seq)) pinFact(row.seq, dir, now, { asked: row.asked === true, applicability: row.applicability })
      }
      tidy = tidyUp(dir, now, touched)
      publishFrontPage(dir, now)
      try {
        const { ensureEmbedIndex } = require('./mnemeIndex.js') as typeof import('./mnemeIndex.js')
        void ensureEmbedIndex(dir)
      } catch (error) {
        passedOver(error)
      }
    } catch (e) {
      logForDebugging(`memory tidy-up after the batch failed: ${String(e)}`)
    }
    if (unlinkConsumedFiles(consumed.files) === 0) unlinkBatchManifests([manifestPath, ...consumed.staleManifests])
    return { consolidated: true, reason: 'ok', docsTouched: [...touched].sort(), entries, tidy: tidySummary(tidy) }
  } catch (e) {
    logForDebugging(`mneme consolidate failed: ${String(e)}`)
    restoreConsumed(dir, consumed.files)
    return none(`error: ${String(e).slice(0, 120)}`)
  } finally {
    releaseConsolidateLock(dir)
  }
}
