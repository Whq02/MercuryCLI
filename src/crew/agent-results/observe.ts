import { createHash } from 'node:crypto'
import { readFile, stat } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import { parseOwnerKey, type OwnerKey } from '../../engine/run-owner/ownerKey.js'
import { processOwnerForLane } from '../../engine/run-owner/resolveOwner.js'
import { publishedReportsFor } from '../../integrations/lsp/LSPDiagnosticRegistry.js'
import { isENOENT } from '../../platform/errors/errors.js'
import { findGitRoot } from '../../platform/git/gitRoot.js'
import { readWorktreeBaseline } from '../../platform/git/worktree/baseline.js'
import { runGit } from '../../platform/git/worktree/git.js'
import { passedOverAs } from '../../platform/errors/passedOver.js'
import { logForDebugging } from '../../platform/logs/debugLog.js'
import { receiptCursor, receiptsFor } from '../../tools/engines/change-transaction/receipts.js'
import { CREW_PAYLOAD_LIMITS, type CrewPayload, type CrewPayloadKind, type ObservedPayload } from '../payloads/contracts.js'
import { observedChangedSymbols, observedCitedSource, observedDiagnostics, observedOf, repositoryPath, type ChangedFileFact, type CitationFact, type DiagnosticFact } from '../payloads/observed.js'
import { readCrewmateMetadata } from '../../sessions/transcripts/paths.js'
import { asAgentId } from '../../sessions/transcripts/ids.js'
import { MAIN_THREAD_AGENT } from '../../sessions/notices/unreadLedger.js'
import type { ToolPermissionContext } from '../../tools/kit/tool.js'
import { citedSourceOf } from './citations.js'
import { citationsTaken, contentBeforeFirstWrite, keepCitations, keepSettledRecords, notedPayloads, observedTestRuns, observedVersion, settledRecords, type CheckedFile, type SettledRecords } from './observedLedger.js'
import { symbolChanges, symbolsOf } from './symbols.js'

const CHANGED_FILES_READ = 64

type ChangedFile = { absolute: string; root: string; path: string; receipts: string[] }

function changedFilesOf(owner: OwnerKey): ChangedFile[] {
  const workspace = parseOwnerKey(owner).workspace
  const byPath = new Map<string, ChangedFile>()
  for (const receipt of receiptsFor(owner)) {
    if (receipt.effect.outcome !== 'succeeded') continue
    for (const changed of receipt.effect.changedPaths) {
      const absolute = resolve(changed)
      const known = byPath.get(absolute)
      if (known !== undefined) {
        known.receipts.push(receipt.id)
        continue
      }
      const root = findGitRoot(dirname(absolute)) ?? workspace
      const path = repositoryPath(root, absolute)
      if (path !== null) byPath.set(absolute, { absolute, root, path, receipts: [receipt.id] })
    }
  }
  return [...byPath.values()]
}

async function bytesOf(path: string): Promise<Buffer | null> {
  try {
    return await readFile(path)
  } catch (error) {
    if (isENOENT(error)) return null
    throw error
  }
}

type Earlier = { known: true; text: string | null; since?: string } | { known: false }

async function committedCopy(file: ChangedFile): Promise<Earlier> {
  if (findGitRoot(dirname(file.absolute)) === null) return { known: false }
  const named = (await readWorktreeBaseline(file.root).catch(passedOverAs(null))) ?? 'HEAD'
  const resolved = await runGit(['rev-parse', '--verify', '--quiet', `${named}^{commit}`], file.root, { suppressPrompts: true })
  const since = resolved.stdout.trim()
  if (resolved.code !== 0 || !/^[a-f0-9]{40,64}$/.test(since)) return { known: false }
  const shown = await runGit(['show', `${since}:${file.path}`], file.root, { suppressPrompts: true })
  if (shown.code === 0) return { known: true, text: shown.stdout, since }
  return /does not exist in|exists on disk, but not in/.test(shown.stderr) ? { known: true, text: null, since } : { known: false }
}

async function changedSymbolsOf(owner: OwnerKey, changed: readonly ChangedFile[]): Promise<ObservedPayload<'changed_symbols'> | null> {
  const files: ChangedFileFact[] = []
  const receipts = new Set<string>()
  for (const file of changed.slice(0, CHANGED_FILES_READ)) {
    const bytes = await bytesOf(file.absolute)
    const now = bytes === null ? null : bytes.toString('utf8')
    const written = contentBeforeFirstWrite(owner, file.absolute)
    const before: Earlier = written.known ? written : await committedCopy(file)
    if (before.known && before.text === now) continue
    const was = !before.known || before.text === null ? [] : await symbolsOf(file.absolute, before.text, file.root)
    const is = now === null ? [] : await symbolsOf(file.absolute, now, file.root)
    files.push({ path: file.path, sha256: bytes === null ? null : createHash('sha256').update(bytes).digest('hex'), ...(before.known && before.since !== undefined ? { since: before.since } : {}), symbols: !before.known || was === null || is === null ? [] : symbolChanges(was, is) })
    for (const id of file.receipts) receipts.add(id)
  }
  return observedChangedSymbols({ receipts: [...receipts], base: null, files })
}

async function writtenAt(path: string): Promise<number | null> {
  try {
    return (await stat(path)).mtimeMs
  } catch (error) {
    if (isENOENT(error)) return null
    throw error
  }
}

type Diagnosed = { record: ObservedPayload<'diagnostics'> | null; detail: NonNullable<SettledRecords['diagnostics']> }

async function diagnosticsOf(changed: readonly ChangedFile[]): Promise<Diagnosed> {
  const errors = new Map<string, DiagnosticFact>()
  const servers = new Set<string>()
  const unchecked: string[] = []
  const checked: CheckedFile[] = []
  let served = false
  for (const file of changed) {
    const written = await writtenAt(file.absolute)
    if (written === null) continue
    const reports = publishedReportsFor(file.absolute)
    if (reports.length > 0) served = true
    const fresh = reports.filter(report => report.sinceWrite && report.at >= Math.floor(written))
    if (fresh.length === 0) {
      unchecked.push(file.path)
      continue
    }
    checked.push({ path: file.path, absolute: file.absolute, reportedAt: Math.min(...fresh.map(report => report.at)) })
    for (const report of fresh) {
      servers.add(report.serverName)
      for (const found of report.file.diagnostics) {
        if (found.severity !== 'Error') continue
        const fact: DiagnosticFact = { path: file.path, line: found.range.start.line + 1, message: found.message, ...(found.code === undefined ? {} : { code: String(found.code) }), ...(found.source === undefined ? {} : { source: found.source }) }
        errors.set(`${fact.path}\u0000${fact.line}\u0000${fact.message}`, fact)
      }
    }
  }
  const detail = { servers: [...servers].sort(), errors: [...errors.values()], checked }
  return { record: served ? observedDiagnostics({ servers: detail.servers, errors: detail.errors, checked: checked.length, unchecked }) : null, detail }
}

const KEPT_FIRST: Record<CrewPayloadKind, number> = { merge_verdict: 0, changed_symbols: 1, test_results: 2, diagnostics: 3, lease_handoff: 4, cited_source: 5 }

function withinLimits(payloads: readonly ObservedPayload[]): ObservedPayload[] {
  const kept = new Set<ObservedPayload>()
  let bytes = 0
  for (const payload of [...payloads].sort((left, right) => KEPT_FIRST[left.kind] - KEPT_FIRST[right.kind])) {
    const size = Buffer.byteLength(JSON.stringify(payload), 'utf8')
    if (size > CREW_PAYLOAD_LIMITS.payloadBytes || kept.size >= CREW_PAYLOAD_LIMITS.count || bytes + size > CREW_PAYLOAD_LIMITS.totalBytes) continue
    kept.add(payload)
    bytes += size
  }
  return payloads.filter(payload => kept.has(payload))
}

async function part<T>(what: string, agentId: string, derive: () => T | Promise<T>): Promise<T | null> {
  try {
    return await derive()
  } catch (error) {
    logForDebugging(`observed payloads: ${what} of ${agentId} could not be derived and is left out: ${error instanceof Error ? error.message : String(error)}`)
    return null
  }
}

type SaidResult = { text: string; permission?: ToolPermissionContext }

async function citedSourceFor(agentId: string, owner: OwnerKey, said: SaidResult, changed: readonly ChangedFile[]): Promise<ObservedPayload<'cited_source'> | null> {
  const workspace = parseOwnerKey(owner).workspace
  const launch = await readCrewmateMetadata(asAgentId(agentId))
  const record = `mercury://agent/${agentId}?child=report`
  const taken = await citedSourceOf(said.text, launch?.worktreePath ?? launch?.cwd ?? workspace, said.permission, changed.map(file => file.absolute))
  keepCitations(owner, record, taken)
  return observedCitedSource(record, taken.map(citation => citation.fact))
}

async function citedAsOfNow(owner: OwnerKey): Promise<ObservedPayload<'cited_source'> | null> {
  const taken = citationsTaken(owner)
  if (taken === null) return null
  const facts: CitationFact[] = []
  for (const { fact, file } of taken.citations) {
    if ('unresolved' in fact || file === null) {
      facts.push(fact)
      continue
    }
    const bytes = await bytesOf(file).catch(passedOverAs(null))
    facts.push({ ...fact, changedSince: bytes === null || createHash('sha256').update(bytes).digest('hex') !== fact.sha256 })
  }
  return observedCitedSource(taken.record, facts)
}

async function settledOf(agentId: string, owner: OwnerKey, changed: readonly ChangedFile[]): Promise<SettledRecords> {
  const stamp = `${receiptCursor(owner)}.${observedVersion(owner)}`
  const settled = settledRecords(owner, stamp)
  if (settled !== null) return settled
  const symbols = changed.length === 0 ? null : await part('changed_symbols', agentId, () => changedSymbolsOf(owner, changed))
  const diagnosed = changed.length === 0 ? null : await part('diagnostics', agentId, () => diagnosticsOf(changed))
  const records: SettledRecords = {
    payloads: [...(symbols === null ? [] : [symbols]), ...observedTestRuns(owner), ...(diagnosed === null || diagnosed.record === null ? [] : [diagnosed.record])],
    diagnostics: diagnosed === null ? null : diagnosed.detail,
  }
  keepSettledRecords(owner, stamp, records)
  return records
}

export async function observedPayloadsOf(agentId: string, said?: SaidResult): Promise<ObservedPayload[]> {
  const owner = processOwnerForLane(agentId)
  const changed = (await part('the changed files', agentId, () => changedFilesOf(owner))) ?? []
  const settled = await settledOf(agentId, owner, changed)
  const cited = await part('cited_source', agentId, () => (said === undefined ? citedAsOfNow(owner) : citedSourceFor(agentId, owner, said, changed)))
  return withinLimits([...settled.payloads, ...notedPayloads(owner), ...(cited === null ? [] : [cited])])
}

export async function settleObservedPayloads(agentId: string, said?: SaidResult): Promise<CrewPayload[]> {
  return (await part('the result payloads', agentId, () => observedPayloadsOf(agentId, said))) ?? []
}

export async function passedOnRecordsOf(agentId: string): Promise<ObservedPayload[]> {
  const owner = processOwnerForLane(agentId === MAIN_THREAD_AGENT ? null : agentId)
  const changed = (await part('the changed files', agentId, () => changedFilesOf(owner))) ?? []
  const settled = (await part('the records to pass on', agentId, () => settledOf(agentId, owner, changed))) ?? { payloads: [], diagnostics: null }
  const cited = await part('cited_source', agentId, () => citedAsOfNow(owner))
  return withinLimits(observedOf(agentId, [...settled.payloads, ...notedPayloads(owner), ...(cited === null ? [] : [cited])]))
}

type LaneDiagnostics = { source: string[]; errors: DiagnosticFact[]; checked: string[]; unchecked: string[] }

export async function observedDiagnosticsOf(agentId: string, paths: readonly string[]): Promise<LaneDiagnostics | null> {
  const owner = processOwnerForLane(agentId)
  const taken = (await part('the diagnostics of a lane', agentId, async () => (await settledOf(agentId, owner, changedFilesOf(owner))).diagnostics)) ?? null
  if (taken === null) return null
  const asked = new Set(paths)
  const checked: string[] = []
  for (const file of taken.checked) {
    if (!asked.has(file.path)) continue
    const written = await writtenAt(file.absolute)
    if (written !== null && file.reportedAt >= Math.floor(written)) checked.push(file.path)
  }
  if (checked.length === 0) return null
  const standing = new Set(checked)
  return {
    source: taken.servers.map(server => `lsp-diagnostics:${server}`),
    errors: taken.errors.filter(error => standing.has(error.path)),
    checked,
    unchecked: paths.filter(path => !standing.has(path)),
  }
}
