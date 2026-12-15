import { createHash } from 'node:crypto'
import { isAbsolute, relative, sep } from 'node:path'
import {
  CREW_PAYLOAD_BOUNDS,
  CREW_PAYLOAD_LIMITS,
  CREW_PAYLOAD_SCHEMA,
  parseCrewPayloadBody,
  type CREW_MERGE_REASONS,
  type CREW_MERGE_STAGES,
  type CREW_MERGE_STATUSES,
  type CREW_SYMBOL_ACTIONS,
  type CREW_SYMBOL_KINDS,
  type CREW_VERIFICATION_STATES,
  type CrewPayloadBody,
  type CrewPayloadKind,
  type ObservedPayload,
} from './contracts.js'

type Fields<K extends CrewPayloadKind> = Omit<CrewPayloadBody<K>, 'schema' | 'kind'>

const clip = (text: string, limit: number): string => (text.length <= limit ? text : `${text.slice(0, limit - 1)}…`)
const clipTail = (text: string, limit: number): string => (text.length <= limit ? text : `…${text.slice(text.length - limit + 1)}`)
const oneLine = (text: string): string => text.replace(/\s+/g, ' ').trim()
const bytesOf = (value: unknown): number => Buffer.byteLength(JSON.stringify(value), 'utf8')

const isKind = <K extends CrewPayloadKind>(payload: ObservedPayload, kind: K): payload is ObservedPayload<K> => payload.kind === kind

function stamp<K extends CrewPayloadKind>(kind: K, source: readonly string[], fields: Fields<K>): ObservedPayload<K> {
  const checked = parseCrewPayloadBody(`observed ${kind}`, { schema: CREW_PAYLOAD_SCHEMA, kind, ...fields })
  if (!checked.ok) throw new Error(`A ${kind} record Mercury derived does not fit its own schema: ${checked.reason}`)
  const payload = { ...checked.body, origin: 'observed' as const, source: source.slice(0, CREW_PAYLOAD_BOUNDS.sources).map(ref => clip(ref, 200)) } as ObservedPayload
  if (!isKind(payload, kind)) throw new Error(`A ${kind} record Mercury derived came back as ${payload.kind}.`)
  return payload
}

const AGENT_STAMP_ROOM = 512
const RECORD_BUDGET = CREW_PAYLOAD_LIMITS.payloadBytes - AGENT_STAMP_ROOM

function fitted<K extends CrewPayloadKind>(room: number, build: (dropped: number) => ObservedPayload<K>): ObservedPayload<K> {
  let payload = build(0)
  for (let dropped = 1; dropped <= room && bytesOf(payload) > RECORD_BUDGET; dropped++) payload = build(dropped)
  return payload
}

export function repositoryPath(root: string, file: string): string | null {
  const spelled = isAbsolute(file) ? relative(root, file) : file
  const posix = spelled.split(sep).join('/').replace(/^\.\//, '')
  return posix === '' || posix.startsWith('../') || posix === '..' || isAbsolute(posix) || posix.length > 512 ? null : posix
}

export function observedOf(agentId: string, records: readonly ObservedPayload[]): ObservedPayload[] {
  return records.map(record => ({ ...record, agent: clip(agentId, 160) }))
}

export type TestRunFact = {
  id: string
  framework: string
  command: readonly string[]
  cwd: string
  counts: { passed: number; failed: number; skipped: number; errored: number }
  cases: ReadonlyArray<{ id: string; outcome: string; message?: string; file?: string; line?: number }>
  failures: readonly string[]
  exitCode: number | null
  verdict?: 'no-match' | 'zero-run' | 'uncollected'
  tree?: string | null
}

const FRAME = /^(?:Traceback \(most recent call last\):|File "[^"]+", line \d+(?:, in .+)?|at .+:\d+:\d+\)?|\^+|~+\^*~*)$/

function failureWords(message: string, root: string): string {
  const rooted = `${root.replace(/[\\/]+$/, '')}/`
  const lines = message.split('\n').map(line => oneLine(line.split(rooted).join(''))).filter(line => line !== '' && !FRAME.test(line))
  const whole = lines.join(' · ')
  return whole.length <= 300 ? whole : `${whole.slice(0, 190)} … ${clipTail(lines.at(-1) ?? '', 100)}`
}

function failureLine(message: string, file: string | undefined): number | undefined {
  if (file === undefined) return undefined
  const name = file.split(/[\\/]/).at(-1) ?? file
  const frames = [...message.matchAll(/File "([^"]+)", line (\d+)|\(?([^\s()]+):(\d+):\d+\)?/g)].filter(match => (match[1] ?? match[3] ?? '').endsWith(name))
  const last = frames.at(-1)
  const line = last === undefined ? Number.NaN : Number(last[2] ?? last[4])
  return Number.isInteger(line) && line >= 1 ? line : undefined
}

export function observedTestResults(record: TestRunFact, repositoryRoot?: string): ObservedPayload<'test_results'> {
  const root = repositoryRoot ?? record.cwd
  const failed = record.cases.filter(entry => entry.outcome === 'failed' || entry.outcome === 'errored')
  const detailed = new Set(failed.map(entry => entry.id))
  const all = [...failed, ...record.failures.filter(id => !detailed.has(id)).map(id => ({ id, outcome: 'failed' }))] as TestRunFact['cases']
  const command = record.command.length <= CREW_PAYLOAD_BOUNDS.command && record.command.every(word => word.length <= 400) ? [...record.command] : undefined
  const tree = record.tree === undefined || record.tree === null ? record.tree : /^[a-f0-9]{40,64}$/.test(record.tree) ? record.tree : null
  const keep = Math.min(all.length, CREW_PAYLOAD_BOUNDS.failures)
  return fitted(keep + 1, dropped => {
    const shown = all.slice(0, Math.max(0, keep - dropped))
    return stamp('test_results', [`mercury://test/run/${record.id}`], {
      runId: clip(record.id, 120),
      framework: clip(record.framework, 40),
      passed: record.counts.passed,
      failed: record.counts.failed,
      skipped: record.counts.skipped,
      ...(record.counts.errored > 0 ? { errored: record.counts.errored } : {}),
      exitCode: record.exitCode,
      ...(record.verdict === undefined ? {} : { verdict: record.verdict }),
      ...(command === undefined || dropped > keep / 2 ? {} : { command }),
      ...(tree === undefined ? {} : { tree }),
      failures: shown.map(entry => {
        const file = entry.file === undefined || entry.file === '' ? null : repositoryPath(root, entry.file) ?? clip(entry.file, 512)
        const line = entry.line !== undefined && Number.isInteger(entry.line) && entry.line >= 1 ? entry.line : failureLine(entry.message ?? '', entry.file)
        return {
          node: clip(entry.id, 400),
          ...(file === null ? {} : { file }),
          ...(line === undefined ? {} : { line }),
          message: failureWords(entry.message ?? '', root),
          digest: createHash('sha256').update(entry.message ?? '').digest('hex').slice(0, 16),
        }
      }),
      ...(all.length > shown.length ? { omittedFailures: all.length - shown.length } : {}),
    })
  })
}

export type SymbolChangeFact = {
  name: string
  kind: (typeof CREW_SYMBOL_KINDS)[number]
  signature: string
  action: (typeof CREW_SYMBOL_ACTIONS)[number]
  lineRange: [number, number]
  previousName?: string
  previousSignature?: string
}
export type ChangedFileFact = { path: string; sha256: string | null; since?: string; symbols: readonly SymbolChangeFact[] }
type SymbolDeltaFact = { receipts: readonly string[]; base: string | null; files: readonly ChangedFileFact[] }

export function observedChangedSymbols(delta: SymbolDeltaFact): ObservedPayload<'changed_symbols'> | null {
  if (delta.files.length === 0 || delta.receipts.length === 0) return null
  const files = delta.files.slice(0, CREW_PAYLOAD_BOUNDS.files).map(file => ({ path: file.path, sha256: file.sha256, since: file.since, symbols: file.symbols.slice(0, CREW_PAYLOAD_BOUNDS.symbolsPerFile), omitted: Math.max(0, file.symbols.length - CREW_PAYLOAD_BOUNDS.symbolsPerFile) }))
  let omittedFiles = delta.files.length - files.length
  const build = (): ObservedPayload<'changed_symbols'> => stamp('changed_symbols', delta.receipts.slice(-CREW_PAYLOAD_BOUNDS.sources).map(id => `mercury://receipt/${id}`), {
    ...(delta.base !== null && /^[a-f0-9]{7,64}$/.test(delta.base) ? { base: delta.base } : {}),
    files: files.map(file => ({
      path: file.path,
      sha256: file.sha256,
      ...(file.since === undefined ? {} : { since: file.since }),
      symbols: file.symbols.map(entry => ({
        name: clip(entry.name, 200),
        kind: entry.kind,
        signature: clip(oneLine(entry.signature), 400),
        action: entry.action,
        lineRange: entry.lineRange,
        ...(entry.previousName === undefined ? {} : { previousName: clip(entry.previousName, 200) }),
        ...(entry.previousSignature === undefined ? {} : { previousSignature: clip(oneLine(entry.previousSignature), 400) }),
      })),
      ...(file.omitted > 0 ? { omittedSymbols: file.omitted } : {}),
    })),
    ...(omittedFiles > 0 ? { omittedFiles } : {}),
  })
  let payload = build()
  while (bytesOf(payload) > RECORD_BUDGET) {
    const widest = files.reduce((best, file) => (file.symbols.length > best.symbols.length ? file : best), files[0]!)
    if (widest.symbols.length > 0) {
      widest.symbols = widest.symbols.slice(0, -1)
      widest.omitted += 1
    } else if (files.length > 1) {
      files.pop()
      omittedFiles += 1
    } else break
    payload = build()
  }
  return payload
}

export type DiagnosticFact = { path: string; line: number; code?: string; message: string; source?: string }
type DiagnosticReportFact = { servers: readonly string[]; errors: readonly DiagnosticFact[]; checked: number; unchecked: readonly string[] }

export function observedDiagnostics(report: DiagnosticReportFact): ObservedPayload<'diagnostics'> {
  const keep = Math.min(report.errors.length, CREW_PAYLOAD_BOUNDS.errors)
  const named = Math.min(report.unchecked.length, CREW_PAYLOAD_BOUNDS.unchecked)
  const source = report.servers.length > 0 ? report.servers.map(server => `lsp-diagnostics:${server}`) : ['lsp-diagnostics']
  return fitted(keep + named, dropped => {
    const shown = report.errors.slice(0, Math.max(0, keep - dropped))
    const listed = report.unchecked.slice(0, Math.max(0, named - Math.max(0, dropped - keep)))
    return stamp('diagnostics', source, {
      errors: shown.map(error => ({
        path: error.path,
        line: Math.max(1, Math.trunc(error.line)),
        ...(error.code === undefined || error.code === '' ? {} : { code: clip(error.code, 80) }),
        message: clip(oneLine(error.message), 400) || 'no message',
        ...(error.source === undefined || error.source === '' ? {} : { source: clip(error.source, 80) }),
      })),
      ...(report.errors.length > shown.length ? { omittedErrors: report.errors.length - shown.length } : {}),
      checked: report.checked,
      ...(listed.length > 0 ? { unchecked: listed } : {}),
      ...(report.unchecked.length > listed.length ? { omittedUnchecked: report.unchecked.length - listed.length } : {}),
    })
  })
}

export type LeaseHandoffFact = { record: string; paths: readonly string[]; fromAgent: string; toAgent: string; commitSha: string | null }

export function observedLeaseHandoffs(transfer: LeaseHandoffFact): ObservedPayload<'lease_handoff'>[] {
  const groups: string[][] = []
  for (const path of transfer.paths) {
    const open = groups.at(-1)
    if (open === undefined || open.length >= CREW_PAYLOAD_BOUNDS.paths || bytesOf([...open, path]) > CREW_PAYLOAD_LIMITS.payloadBytes / 2) groups.push([path])
    else open.push(path)
  }
  return groups.map(paths => stamp('lease_handoff', [transfer.record], { paths, fromAgent: transfer.fromAgent, toAgent: transfer.toAgent, commitSha: transfer.commitSha }))
}

export type MergeVerdictFact = {
  record: string
  laneId: string
  status: (typeof CREW_MERGE_STATUSES)[number]
  reason?: (typeof CREW_MERGE_REASONS)[number]
  target: string
  baseSha?: string
  laneTip?: string
  commitSha?: string
  laneBranch?: string
  stage?: (typeof CREW_MERGE_STAGES)[number]
  conflicts?: ReadonlyArray<{ path: string; regions?: number }>
  paths?: readonly string[]
  verification: { state: (typeof CREW_VERIFICATION_STATES)[number]; command?: string; started?: true; exitCode?: number | null; durationMs?: number; diagnostics?: number; checked?: number; unchecked?: number; outputTail?: string }
  reconciler?: { ran: boolean }
  waitedMs?: number
  next?: string
}

export function observedMergeVerdict(verdict: MergeVerdictFact): ObservedPayload<'merge_verdict'> {
  const paths = verdict.paths ?? []
  const conflicts = verdict.conflicts ?? []
  const keep = Math.min(paths.length, CREW_PAYLOAD_BOUNDS.paths)
  const named = Math.min(conflicts.length, CREW_PAYLOAD_BOUNDS.conflicts)
  const whole = (value: number | undefined): number | undefined => (value === undefined ? undefined : Math.max(0, Math.round(value)))
  return fitted(keep + 1 + named, dropped => {
    const shown = paths.slice(0, Math.max(0, keep - dropped))
    const clashing = conflicts.slice(0, Math.max(0, named - Math.max(0, dropped - keep - 1)))
    const tail = verdict.verification.outputTail === undefined ? undefined : clipTail(verdict.verification.outputTail, dropped > keep ? 200 : 600)
    const durationMs = whole(verdict.verification.durationMs)
    const waitedMs = whole(verdict.waitedMs)
    return stamp('merge_verdict', [verdict.record], {
      laneId: verdict.laneId,
      status: verdict.status,
      ...(verdict.reason === undefined ? {} : { reason: verdict.reason }),
      target: verdict.target,
      ...(verdict.baseSha === undefined ? {} : { baseSha: verdict.baseSha }),
      ...(verdict.laneTip === undefined ? {} : { laneTip: verdict.laneTip }),
      ...(verdict.commitSha === undefined ? {} : { commitSha: verdict.commitSha }),
      ...(verdict.laneBranch === undefined ? {} : { laneBranch: verdict.laneBranch }),
      ...(verdict.stage === undefined ? {} : { stage: verdict.stage }),
      ...(clashing.length === 0 ? {} : { conflicts: clashing.map(conflict => ({ path: conflict.path, ...(conflict.regions === undefined ? {} : { regions: conflict.regions }) })) }),
      ...(conflicts.length > clashing.length ? { omittedConflicts: conflicts.length - clashing.length } : {}),
      ...(shown.length === 0 ? {} : { paths: shown }),
      ...(paths.length > shown.length ? { omittedPaths: paths.length - shown.length } : {}),
      verification: {
        state: verdict.verification.state,
        ...(verdict.verification.command === undefined ? {} : { command: clip(verdict.verification.command, 400) }),
        ...(verdict.verification.started === true ? { started: true as const } : {}),
        ...(verdict.verification.exitCode === undefined ? {} : { exitCode: verdict.verification.exitCode }),
        ...(durationMs === undefined ? {} : { durationMs }),
        ...(verdict.verification.diagnostics === undefined ? {} : { diagnostics: verdict.verification.diagnostics }),
        ...(verdict.verification.checked === undefined ? {} : { checked: verdict.verification.checked }),
        ...(verdict.verification.unchecked === undefined ? {} : { unchecked: verdict.verification.unchecked }),
        ...(tail === undefined || tail === '' ? {} : { outputTail: tail }),
      },
      ...(verdict.reconciler === undefined ? {} : { reconciler: { ran: verdict.reconciler.ran } }),
      ...(waitedMs === undefined ? {} : { waitedMs }),
      ...(verdict.next === undefined || verdict.next === '' ? {} : { next: clip(verdict.next, 300) }),
    })
  })
}

export type CitationFact =
  | { path: string; lineRange: [number, number]; sha256: string; lines: readonly string[]; omittedLines: number; changedSince?: boolean }
  | { path: string; lineRange: [number, number]; unresolved: string }

export function observedCitedSource(record: string, cited: readonly CitationFact[]): ObservedPayload<'cited_source'> | null {
  if (cited.length === 0) return null
  const keep = Math.min(cited.length, CREW_PAYLOAD_BOUNDS.citations)
  return fitted(keep - 1 + CREW_PAYLOAD_BOUNDS.citedLines - 1, dropped => {
    const shown = cited.slice(0, Math.max(1, keep - dropped))
    const room = CREW_PAYLOAD_BOUNDS.citedLines - Math.max(0, dropped - (keep - 1))
    return stamp('cited_source', [record], {
      citations: shown.map(citation => {
        if ('unresolved' in citation) return { path: clip(citation.path, 512), lineRange: citation.lineRange, unresolved: clip(oneLine(citation.unresolved), 200) }
        const lines = citation.lines.slice(0, room)
        const omitted = citation.omittedLines + citation.lines.length - lines.length
        return {
          path: clip(citation.path, 512),
          lineRange: citation.lineRange,
          sha256: citation.sha256,
          text: lines.map(line => clip(line.replace(/[\r\n]+$/, ''), CREW_PAYLOAD_BOUNDS.citedLineChars)).join('\n'),
          ...(omitted > 0 ? { omittedLines: omitted } : {}),
          ...(citation.changedSince ? { changedSince: true as const } : {}),
        }
      }),
      ...(cited.length > shown.length ? { omittedCitations: cited.length - shown.length } : {}),
    })
  })
}
