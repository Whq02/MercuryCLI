import { CREW_FRAMES, proseForCaller } from '../../engine/message-shapes/crewFrames.js'
import { z } from 'zod/v4'
import { passedOver } from '../../platform/errors/passedOver.js'
import { cutForModel, ENVELOPE_CITED_SOURCE_CAP_CHARS } from '../../platform/text/cutOutput.js'

export const CREW_PAYLOAD_SCHEMA = 1
const CREW_PAYLOAD_KINDS = CREW_FRAMES.records
export type CrewPayloadKind = (typeof CREW_PAYLOAD_KINDS)[number]
export const CREW_PAYLOAD_LIMITS = { count: 8, payloadBytes: 8192, totalBytes: 24576 } as const
export const CREW_SYMBOL_KINDS = ['function', 'method', 'constructor', 'class', 'interface', 'type', 'enum', 'struct', 'trait', 'namespace', 'module', 'variable', 'constant', 'property', 'field', 'macro'] as const
export const CREW_SYMBOL_ACTIONS = ['added', 'removed', 'modified', 'renamed'] as const
export const CREW_MERGE_STATUSES = ['landed', 'set_aside', 'merge_blocked'] as const
export const CREW_MERGE_REASONS = ['verify_failed', 'verify_timed_out', 'diagnostics', 'conflicts', 'reconcile_failed', 'outside_leases', 'leased_elsewhere', 'target_overlap', 'target_moved', 'target_busy', 'no_target', 'lane_unreadable', 'interrupted'] as const
export const CREW_MERGE_STAGES = ['fast_forward', 'disjoint', 'line_merge', 'reconciled'] as const
export const CREW_VERIFICATION_STATES = ['verified', 'unverified', 'diagnostics_clean', 'failed', 'timed_out'] as const
export const CREW_PAYLOAD_BOUNDS = { files: 32, symbolsPerFile: 48, failures: 20, errors: 40, unchecked: 16, paths: 64, conflicts: 64, sources: 8, command: 64, citations: 12, citedLines: 12, citedLineChars: 200 } as const

const relativePath = z.string().min(1).max(512).refine(path => !path.startsWith('/') && !/^[A-Za-z]:[\\/]/.test(path) && !path.split(/[\\/]/).includes('..'), { error: 'write the path relative to the repository root, with no leading / and no ..' })
const sha256 = z.string().regex(/^[a-f0-9]{64}$/, { error: 'write the 64 lowercase hex characters of the file content sha256' })
const commitId = z.string().regex(/^[a-f0-9]{7,64}$/, { error: 'write a git commit id, 7 to 64 lowercase hex characters' })
const treeId = z.string().regex(/^[a-f0-9]{40,64}$/, { error: 'write a git tree id, 40 to 64 lowercase hex characters' })
const count = z.number().int().min(0)
const lineNumber = z.number().int().min(1)
const head = { schema: z.literal(CREW_PAYLOAD_SCHEMA) }
const lineRange = z.tuple([lineNumber, lineNumber], { error: 'write [firstLine, lastLine], both 1-based' })
const citedPath = z.string().min(1).max(512)

const symbol = z.strictObject({
  name: z.string().min(1).max(200),
  kind: z.enum(CREW_SYMBOL_KINDS),
  signature: z.string().max(400),
  action: z.enum(CREW_SYMBOL_ACTIONS),
  lineRange,
  previousName: z.string().min(1).max(200).optional(),
  previousSignature: z.string().max(400).optional(),
})
const bodies = {
  changed_symbols: z.strictObject({
    ...head,
    kind: z.literal('changed_symbols'),
    base: commitId.optional(),
    files: z.array(z.strictObject({ path: relativePath, sha256: sha256.nullable(), since: commitId.optional(), symbols: z.array(symbol).max(CREW_PAYLOAD_BOUNDS.symbolsPerFile), omittedSymbols: count.optional() })).min(1).max(CREW_PAYLOAD_BOUNDS.files),
    omittedFiles: count.optional(),
  }),
  test_results: z.strictObject({
    ...head,
    kind: z.literal('test_results'),
    runId: z.string().min(1).max(120),
    framework: z.string().min(1).max(40),
    passed: count,
    failed: count,
    skipped: count,
    errored: count.optional(),
    exitCode: z.number().int().nullable().optional(),
    verdict: z.enum(['no-match', 'zero-run', 'uncollected']).optional(),
    command: z.array(z.string().max(400)).max(CREW_PAYLOAD_BOUNDS.command).optional(),
    tree: treeId.nullable().optional(),
    failures: z.array(z.strictObject({ node: z.string().min(1).max(400), file: z.string().min(1).max(512).optional(), line: lineNumber.optional(), message: z.string().max(400), digest: z.string().regex(/^[a-f0-9]{16,64}$/, { error: 'write 16 to 64 lowercase hex characters of the sha256 of the whole failure message' }) })).max(CREW_PAYLOAD_BOUNDS.failures),
    omittedFailures: count.optional(),
  }),
  diagnostics: z.strictObject({
    ...head,
    kind: z.literal('diagnostics'),
    errors: z.array(z.strictObject({ path: relativePath, line: lineNumber, code: z.string().min(1).max(80).optional(), message: z.string().min(1).max(400), source: z.string().min(1).max(80).optional() })).max(CREW_PAYLOAD_BOUNDS.errors),
    omittedErrors: count.optional(),
    checked: count.optional(),
    unchecked: z.array(relativePath).max(CREW_PAYLOAD_BOUNDS.unchecked).optional(),
    omittedUnchecked: count.optional(),
  }),
  lease_handoff: z.strictObject({
    ...head,
    kind: z.literal('lease_handoff'),
    paths: z.array(relativePath).min(1).max(CREW_PAYLOAD_BOUNDS.paths),
    fromAgent: z.string().min(1).max(160),
    toAgent: z.string().min(1).max(160),
    commitSha: commitId.nullable(),
  }),
  merge_verdict: z.strictObject({
    ...head,
    kind: z.literal('merge_verdict'),
    laneId: z.string().min(1).max(160),
    status: z.enum(CREW_MERGE_STATUSES),
    reason: z.enum(CREW_MERGE_REASONS).optional(),
    target: z.string().min(1).max(200).optional(),
    baseSha: commitId.optional(),
    laneTip: commitId.optional(),
    commitSha: commitId.optional(),
    laneBranch: z.string().min(1).max(200).optional(),
    stage: z.enum(CREW_MERGE_STAGES).optional(),
    conflicts: z.array(z.strictObject({ path: relativePath, regions: count.optional() })).max(CREW_PAYLOAD_BOUNDS.conflicts).optional(),
    omittedConflicts: count.optional(),
    paths: z.array(relativePath).max(CREW_PAYLOAD_BOUNDS.paths).optional(),
    omittedPaths: count.optional(),
    verification: z.strictObject({ state: z.enum(CREW_VERIFICATION_STATES), command: z.string().min(1).max(400).optional(), started: z.literal(true).optional(), exitCode: z.number().int().nullable().optional(), durationMs: count.optional(), diagnostics: count.optional(), checked: count.optional(), unchecked: count.optional(), outputTail: z.string().max(600).optional() }).optional(),
    reconciler: z.strictObject({ ran: z.boolean() }).optional(),
    waitedMs: count.optional(),
    next: z.string().min(1).max(300).optional(),
  }),
  cited_source: z.strictObject({
    ...head,
    kind: z.literal('cited_source'),
    citations: z.array(z.union([
      z.strictObject({ path: citedPath, lineRange, sha256, text: z.string().max(CREW_PAYLOAD_BOUNDS.citedLines * (CREW_PAYLOAD_BOUNDS.citedLineChars + 2)), omittedLines: count.optional(), changedSince: z.literal(true).optional() }),
      z.strictObject({ path: citedPath, lineRange, unresolved: z.string().min(1).max(200) }),
    ])).min(1).max(CREW_PAYLOAD_BOUNDS.citations),
    omittedCitations: count.optional(),
  }),
} as const

type AnyBody = { [P in CrewPayloadKind]: z.infer<(typeof bodies)[P]> }[CrewPayloadKind]
type DeclaredStamp = { origin: 'declared' }
type ObservedStamp = { origin: 'observed'; source: string[]; agent?: string }
declare const sealed: unique symbol
type Sealed = { readonly [sealed]: 'crew-payload' }
type Each<Body, Stamp> = Body extends unknown ? Body & Stamp : never
export type CrewPayloadBody<K extends CrewPayloadKind = CrewPayloadKind> = Extract<AnyBody, { kind: K }>
export type CrewPayload<K extends CrewPayloadKind = CrewPayloadKind> = Extract<Each<AnyBody, DeclaredStamp | ObservedStamp>, { kind: K }>
type DeclaredPayload<K extends CrewPayloadKind = CrewPayloadKind> = Extract<Each<AnyBody, DeclaredStamp & Sealed>, { kind: K }>
export type ObservedPayload<K extends CrewPayloadKind = CrewPayloadKind> = Extract<Each<AnyBody, ObservedStamp & Sealed>, { kind: K }>
export type SealedPayload = DeclaredPayload | ObservedPayload
type CrewPayloadRefusal = { ok: false; reason: string }

const passOn = z.strictObject({ ...head, from: z.string().min(1).max(160), kinds: z.array(z.enum(CREW_PAYLOAD_KINDS)).min(1).max(CREW_PAYLOAD_KINDS.length).optional() })
type PassOn = z.infer<typeof passOn>
const PASS_ON_FIELDS = '{schema, from: a crewmate\'s id or name, "self" or "main", kinds?: the kinds to pass on}'
type PayloadSources = {
  agentNamed(name: string): Promise<string | null> | string | null
  observedOf(agentId: string): Promise<readonly ObservedPayload[]>
}

function parsedJson(text: string): unknown {
  try {
    return JSON.parse(text)
  } catch (error) {
    passedOver(error)
    return undefined
  }
}

const KIND_FIELDS: Record<CrewPayloadKind, string> = {
  changed_symbols: '{files: [{path, sha256, symbols: [{name, kind, signature, action: added|removed|modified|renamed, lineRange: [first, last], previousName?, previousSignature?}]}], base?}',
  test_results: '{runId, framework, passed, failed, skipped, failures: [{node, file?, line?, message, digest}], errored?, exitCode?, verdict?, command?, tree?}',
  diagnostics: '{errors: [{path, line, code?, message, source?}], checked?, unchecked?, omittedUnchecked?}',
  lease_handoff: '{paths, fromAgent, toAgent, commitSha}',
  merge_verdict: '{laneId, status: landed|set_aside|merge_blocked, reason?, target?, baseSha?, laneTip?, commitSha?, laneBranch?, stage?, conflicts?: [{path, regions?}], paths?, verification?: {state: verified|unverified|diagnostics_clean|failed|timed_out, command?, started?, exitCode?, durationMs?, diagnostics?, checked?, unchecked?}, next?}',
  cited_source: '{citations: [{path, lineRange: [first, last], sha256, text, changedSince?: true} or {path, lineRange, unresolved}]}',
}

const UNDERSTOOD = `this Mercury understands schema ${CREW_PAYLOAD_SCHEMA} with kinds ${CREW_PAYLOAD_KINDS.join(', ')}`
const utf8Bytes = (text: string): number => Buffer.byteLength(text, 'utf8')
const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)
const isKind = (value: unknown): value is CrewPayloadKind => typeof value === 'string' && (CREW_PAYLOAD_KINDS as readonly string[]).includes(value)

function fieldPath(where: string, path: readonly PropertyKey[]): string {
  return path.reduce<string>((spelled, key) => typeof key === 'number' ? `${spelled}[${key}]` : `${spelled}.${String(key)}`, where)
}

const STAMPED_KEYS: ReadonlySet<string> = new Set(['origin', 'source', 'agent'])

function issueWords(where: string, issue: z.core.$ZodIssue): string {
  if (issue.code === 'unrecognized_keys') {
    const stamped = issue.keys.filter(key => STAMPED_KEYS.has(key))
    const unknown = issue.keys.filter(key => !STAMPED_KEYS.has(key))
    const at = fieldPath(where, issue.path)
    return [
      ...(stamped.length ? [`${stamped.map(key => `${at}.${key}`).join(' and ')}: remove ${stamped.length === 1 ? 'it' : 'them'}; Mercury stamps origin itself, and a payload you write is recorded as declared`] : []),
      ...(unknown.length ? [`${unknown.map(key => `${at}.${key}`).join(', ')}: not a field of this kind; remove ${unknown.length === 1 ? 'it' : 'them'}`] : []),
    ].join('; ')
  }
  if (issue.code === 'invalid_union' && issue.errors.length > 0) {
    const nearest = issue.errors.reduce((best, branch) => (branch.length < best.length ? branch : best))
    return nearest.slice(0, 3).map(inner => issueWords(fieldPath(where, issue.path), inner)).join('; ')
  }
  return `${fieldPath(where, issue.path)}: ${issue.message}`
}

export function parseCrewPayloadBody(where: string, value: unknown): { ok: true; body: CrewPayloadBody } | CrewPayloadRefusal {
  if (!isRecord(value)) return { ok: false, reason: `${where}: write an object {schema: ${CREW_PAYLOAD_SCHEMA}, kind, ...}; ${UNDERSTOOD}` }
  if (value.schema !== CREW_PAYLOAD_SCHEMA) return { ok: false, reason: `${where}.schema is ${JSON.stringify(value.schema) ?? 'missing'}; ${UNDERSTOOD}. Resend it as schema ${CREW_PAYLOAD_SCHEMA}, or put what it cannot hold in the message text` }
  if (!isKind(value.kind)) return { ok: false, reason: `${where}.kind is ${JSON.stringify(value.kind) ?? 'missing'}; ${UNDERSTOOD}. Use one of those kinds, or put the rest in the message text` }
  const parsed = bodies[value.kind].safeParse(value)
  if (!parsed.success) return { ok: false, reason: `${parsed.error.issues.slice(0, 6).map(issue => issueWords(where, issue)).join('; ')}. ${value.kind} takes ${KIND_FIELDS[value.kind]}` }
  return { ok: true, body: parsed.data }
}

export function crewPayloadLimitRefusal(payloads: readonly CrewPayload[], where = 'payloads'): string | null {
  if (payloads.length > CREW_PAYLOAD_LIMITS.count) return `${where} holds ${payloads.length} records; the limit is ${CREW_PAYLOAD_LIMITS.count} per post or message. Send the rest in a second one`
  let total = 0
  for (const [index, payload] of payloads.entries()) {
    const bytes = utf8Bytes(JSON.stringify(payload))
    if (bytes > CREW_PAYLOAD_LIMITS.payloadBytes) return `${where}[${index}] is ${bytes} bytes as JSON; the limit is ${CREW_PAYLOAD_LIMITS.payloadBytes} bytes per record. Keep the entries the receiver must act on and count the rest in its omitted field`
    total += bytes
  }
  return total > CREW_PAYLOAD_LIMITS.totalBytes ? `${where} is ${total} bytes as JSON; the limit is ${CREW_PAYLOAD_LIMITS.totalBytes} bytes per post or message. Send fewer records, or split them over two` : null
}

export function crewPayloadGroups<P extends CrewPayload>(payloads: readonly P[]): P[][] {
  const groups: P[][] = []
  let bytes = 0
  for (const payload of payloads) {
    const size = utf8Bytes(JSON.stringify(payload))
    const open = groups.at(-1)
    if (open !== undefined && open.length < CREW_PAYLOAD_LIMITS.count && bytes + size <= CREW_PAYLOAD_LIMITS.totalBytes) {
      open.push(payload)
      bytes += size
      continue
    }
    groups.push([payload])
    bytes = size
  }
  return groups
}

export function writtenPayloads(input: unknown, where = 'payloads'): { ok: true; declared: DeclaredPayload[]; passedOn: PassOn[] } | CrewPayloadRefusal {
  if (input === undefined) return { ok: true, declared: [], passedOn: [] }
  if (!Array.isArray(input)) return { ok: false, reason: `${where}: write an array of records, each {schema: ${CREW_PAYLOAD_SCHEMA}, kind, ...}` }
  if (input.length > CREW_PAYLOAD_LIMITS.count) return { ok: false, reason: `${where} holds ${input.length} records; the limit is ${CREW_PAYLOAD_LIMITS.count} per post or message. Send the rest in a second one` }
  const declared: DeclaredPayload[] = []
  const passedOn: PassOn[] = []
  for (const [index, written] of input.entries()) {
    const at = `${where}[${index}]`
    const value = typeof written === 'string' ? parsedJson(written) : written
    if (typeof written === 'string' && !isRecord(value)) return { ok: false, reason: `${at}: write one JSON object as text, {"schema": ${CREW_PAYLOAD_SCHEMA}, "kind": …}; ${UNDERSTOOD}` }
    if (isRecord(value) && value.schema === CREW_PAYLOAD_SCHEMA && value.kind === undefined && value.from !== undefined) {
      const reference = passOn.safeParse(value)
      if (!reference.success) return { ok: false, reason: `${reference.error.issues.slice(0, 4).map(issue => issueWords(at, issue)).join('; ')}. A pass-on takes ${PASS_ON_FIELDS}` }
      passedOn.push(reference.data)
      continue
    }
    const parsed = parseCrewPayloadBody(at, value)
    if (!parsed.ok) return parsed
    declared.push({ ...parsed.body, origin: 'declared' } as DeclaredPayload)
  }
  const over = crewPayloadLimitRefusal(declared, where)
  return over === null ? { ok: true, declared, passedOn } : { ok: false, reason: over }
}

export async function sentPayloads(input: unknown, sources: PayloadSources, where = 'payloads'): Promise<{ ok: true; payloads: SealedPayload[] } | CrewPayloadRefusal> {
  const written = writtenPayloads(input, where)
  if (!written.ok) return written
  const passed: ObservedPayload[] = []
  for (const reference of written.passedOn) {
    const agentId = await sources.agentNamed(reference.from)
    if (agentId === null) return { ok: false, reason: `${where}: no crewmate "${reference.from}" is known here; write a crewmate's id or launch name, "self" or "main"` }
    const held = await sources.observedOf(agentId)
    const wanted = reference.kinds === undefined ? held : held.filter(record => reference.kinds?.includes(record.kind))
    if (wanted.length === 0) {
      const holds = held.length === 0 ? 'a record exists once that agent has written a file, run the Test tool or had a language-server report' : `it holds ${[...new Set(held.map(record => record.kind))].join(', ')}`
      return { ok: false, reason: `${where}: Mercury holds no observed ${reference.kinds === undefined ? 'record' : reference.kinds.join(' or ')} of ${reference.from}; ${holds}. Write the facts as records of your own, which arrive as declared, or put them in the message` }
    }
    passed.push(...wanted)
  }
  const payloads: SealedPayload[] = [...written.declared, ...passed]
  const over = crewPayloadLimitRefusal(payloads, where)
  if (over === null) return { ok: true, payloads }
  return { ok: false, reason: passed.length === 0 ? over : `${over}. ${passed.length} of them are passed on; "kinds" on the from entry narrows them` }
}

export function storedCrewPayloads(column: unknown): CrewPayload[] {
  if (typeof column !== 'string' || column === '') return []
  const rows = parsedJson(column)
  if (!Array.isArray(rows)) return []
  const payloads: CrewPayload[] = []
  for (const row of rows) {
    if (!isRecord(row)) continue
    const { origin, source, agent, ...fields } = row
    const parsed = parseCrewPayloadBody('stored', fields)
    if (!parsed.ok) continue
    if (origin === 'declared') payloads.push({ ...parsed.body, origin })
    else if (origin === 'observed' && Array.isArray(source) && source.every(ref => typeof ref === 'string')) payloads.push({ ...parsed.body, origin, source, ...(typeof agent === 'string' && agent !== '' ? { agent } : {}) })
  }
  return payloads
}

const CREW_PAYLOADS_FIELD_WORDS = `{"schema":${CREW_PAYLOAD_SCHEMA},"from":"<crewmate, self or main>"} passes on what Mercury observed of that agent's work. {"schema":${CREW_PAYLOAD_SCHEMA},"kind":…} declares one of ${CREW_PAYLOAD_KINDS.join(', ')}; a refusal names its fields.`

export const CREW_PAYLOADS_BRIEF_WORDS = `{"schema":${CREW_PAYLOAD_SCHEMA},"from":"<crewmate, self or main>"} adds what Mercury observed of that agent's work to the brief.`

export function crewPayloadsField(words: string = CREW_PAYLOADS_FIELD_WORDS) {
  return z.array(z.preprocess(record => (isRecord(record) ? JSON.stringify(record) : record), z.string())).optional().describe(words)
}

const short = (hex: string, length = 10): string => hex.slice(0, length)
const RENDERED_COMMAND = 100
const SIGIL: Record<(typeof CREW_SYMBOL_ACTIONS)[number], string> = { added: '+', removed: '-', modified: '~', renamed: '>' }
const more = (omitted: number | undefined, noun: string): string[] => omitted ? [`  … ${omitted} more ${noun}`] : []

export function unverifiedWords(command: string, started: boolean): string {
  return `unverified: ${command} ${started ? 'did not finish' : 'did not run'}`
}

function bodyLines(payload: CrewPayload): { head: string; rows: string[] } {
  if (payload.kind === 'changed_symbols') {
    return {
      head: payload.base === undefined ? '' : `since ${short(payload.base)}`,
      rows: [
        ...payload.files.map(file => {
          const total = file.symbols.length + (file.omittedSymbols ?? 0)
          const names =
            payload.origin === 'declared' && file.symbols.length > 0 && file.symbols.length <= 3 && !file.omittedSymbols
              ? `: ${file.symbols.map(entry => `${SIGIL[entry.action]} ${entry.name}`).join(', ')}`
              : ''
          return `  ${file.path} ${file.sha256 === null ? 'deleted' : `sha256 ${short(file.sha256, 12)}`}${file.since === undefined ? '' : ` since ${short(file.since)}`} (${total} ${total === 1 ? 'symbol' : 'symbols'}${names})`
        }),
        ...more(payload.omittedFiles, 'files'),
      ],
    }
  }
  if (payload.kind === 'test_results') {
    const facts = [
      `${payload.framework}: ${payload.passed} passed, ${payload.failed} failed, ${payload.skipped} skipped${payload.errored ? `, ${payload.errored} errored` : ''}`,
      ...(payload.verdict === undefined ? [] : [payload.verdict]),
      ...(payload.exitCode === undefined ? [] : [`exit ${payload.exitCode ?? 'none'}`]),
      ...(payload.tree === undefined || payload.tree === null ? [] : [`tree ${short(payload.tree)}`]),
      ...(payload.command === undefined || payload.command.join(' ').length > RENDERED_COMMAND ? [] : [`ran ${payload.command.join(' ')}`]),
    ]
    const named = payload.origin === 'observed' && payload.source.some(ref => ref.endsWith(`/${payload.runId}`))
    return {
      head: `${named ? '' : `${payload.runId} `}${facts.join('; ')}`,
      rows: [...payload.failures.map(failure => `  FAIL ${failure.node}${failure.file === undefined ? '' : ` (${failure.file}${failure.line === undefined ? '' : `:${failure.line}`})`}: ${failure.message}`), ...more(payload.omittedFailures, 'failures')],
    }
  }
  if (payload.kind === 'diagnostics') {
    const total = payload.errors.length + (payload.omittedErrors ?? 0)
    const unreported = (payload.unchecked?.length ?? 0) + (payload.omittedUnchecked ?? 0)
    return {
      head: `${total} ${total === 1 ? 'error' : 'errors'}${payload.checked === undefined ? '' : ` in ${payload.checked} checked ${payload.checked === 1 ? 'file' : 'files'}`}${unreported === 0 ? '' : `; no language-server report for ${payload.unchecked?.length ? `${payload.unchecked.join(', ')}${payload.omittedUnchecked ? ` and ${payload.omittedUnchecked} more` : ''}` : `${unreported} changed ${unreported === 1 ? 'file' : 'files'}`}`}`,
      rows: [...payload.errors.map(error => `  ${error.path}:${error.line}${error.code === undefined ? '' : ` ${error.code}`}${error.source === undefined ? '' : ` (${error.source})`}: ${error.message}`), ...more(payload.omittedErrors, 'errors')],
    }
  }
  if (payload.kind === 'lease_handoff') {
    return { head: `${payload.fromAgent} -> ${payload.toAgent}${payload.commitSha === null ? '' : ` at ${short(payload.commitSha)}`}: ${payload.paths.join(', ')}`, rows: [] }
  }
  if (payload.kind === 'cited_source') {
    const resolved = payload.citations.filter((cited): cited is Extract<typeof cited, { sha256: string }> => !('unresolved' in cited))
    if (resolved.length === 0) return { head: '', rows: [] }
    const rawRows = [
      ...resolved.flatMap(cited => {
        const where = `  ${cited.path}:${cited.lineRange[0]}${cited.lineRange[1] === cited.lineRange[0] ? '' : `-${cited.lineRange[1]}`}`
        return [
          `${where} sha256 ${short(cited.sha256, 12)}${cited.changedSince ? ' (the file has changed since these lines were taken)' : ''}`,
          ...cited.text.split('\n').map((line, index) => `    ${cited.lineRange[0] + index}| ${line}`),
          ...more(cited.omittedLines, 'lines').map(row => `  ${row}`),
        ]
      }),
      ...more(payload.omittedCitations, 'citations'),
    ]
    const sourceRef = payload.origin === 'observed' ? payload.source.at(-1) : undefined
    const capped = cutForModel(rawRows.join('\n'), {
      maxChars: ENVELOPE_CITED_SOURCE_CAP_CHARS,
      headShare: 1,
      noun: 'citations',
      road: sourceRef === undefined ? undefined : `Inspect(ref: ${JSON.stringify(sourceRef)})`,
    })
    return {
      head: '',
      rows: capped.text.split('\n'),
    }
  }
  const verification = payload.verification
  const covered = verification?.checked === undefined ? '' : ` in ${verification.checked} of ${verification.checked + (verification.unchecked ?? 0)} changed files`
  const proof = verification === undefined
    ? []
    : verification.state === 'diagnostics_clean'
      ? [`diagnostics clean${covered} (no verify command)`]
      : verification.state === 'unverified' && verification.command !== undefined
        ? [unverifiedWords(verification.command, verification.started === true)]
        : [`${verification.state}${verification.command === undefined ? '' : ` by ${verification.command}`}${verification.exitCode === undefined ? '' : `: exit ${verification.exitCode ?? 'none'}`}${verification.durationMs === undefined ? '' : ` in ${verification.durationMs}ms`}${verification.diagnostics === undefined ? '' : `, ${verification.diagnostics} diagnostics${covered}`}`]
  return {
    head: [
      `${payload.laneId} ${payload.status}${payload.reason === undefined ? '' : ` ${payload.reason}`}${payload.commitSha === undefined ? '' : ` ${short(payload.commitSha)}`}${payload.target === undefined ? '' : ` on ${payload.target}`}${payload.stage === undefined ? '' : ` (${payload.stage})`}`,
      ...proof,
      ...(payload.reconciler?.ran ? ['a reconciler round ran'] : []),
      ...(payload.laneBranch === undefined ? [] : [`work kept on ${payload.laneBranch}${payload.laneTip === undefined ? '' : ` at ${short(payload.laneTip)}`}`]),
      ...(payload.next === undefined ? [] : [`next: ${payload.next}`]),
    ].join('; '),
    rows: [
      ...(payload.conflicts ?? []).map(conflict => `  conflict ${conflict.path}${conflict.regions === undefined ? '' : ` (${conflict.regions} ${conflict.regions === 1 ? 'region' : 'regions'})`}`),
      ...more(payload.omittedConflicts, 'conflicts'),
      ...(payload.paths?.length ? [`  paths: ${payload.paths.join(', ')}${payload.omittedPaths ? ` and ${payload.omittedPaths} more` : ''}`] : []),
      ...(verification?.outputTail ? verification.outputTail.split('\n').map(line => `  | ${line}`) : []),
    ],
  }
}

const LINE_BREAKS = /\s*[\r\n\v\f\u0085\u2028\u2029]+\s*/g

const onOneRow = (written: string): string => proseForCaller(written.replace(LINE_BREAKS, ' '))

const OBSERVED_LEGEND = 'records Mercury observed:'
const MIXED_LEGEND = 'records (observed: Mercury recorded it; declared: the sender says so, unchecked):'

function renderCrewPayload(payload: CrewPayload): string | null {
  const { head, rows } = bodyLines(payload)
  if (payload.kind === 'cited_source' && rows.length === 0) return null
  const stamp = payload.origin === 'observed' ? `observed ${(payload.source.at(-1) ?? '').replace(LINE_BREAKS, ' ')}${payload.source.length > 1 ? ` +${payload.source.length - 1}` : ''}` : 'declared'
  return [`[${payload.kind} ${stamp}]${head === '' ? '' : ` ${onOneRow(head)}`}`, ...rows.map(onOneRow)].join('\n')
}

const agentOf = (payload: CrewPayload): string | undefined => (payload.origin === 'observed' ? payload.agent : undefined)

export function renderCrewPayloads(payloads: readonly CrewPayload[]): string {
  const own = payloads.filter(payload => agentOf(payload) === undefined)
  const renderedOwn = own.map(renderCrewPayload).filter((rendered): rendered is string => rendered !== null)
  const agents = [...new Set(payloads.map(agentOf).filter((agent): agent is string => agent !== undefined))]
  const renderedAgents = agents.flatMap(agent => {
    const blocks = payloads.filter(payload => agentOf(payload) === agent).map(renderCrewPayload).filter((rendered): rendered is string => rendered !== null)
    return blocks.length === 0 ? [] : [`records Mercury observed of mercury://agent/${agent}:`, ...blocks]
  })
  return [
    ...(renderedOwn.length === 0 ? [] : [own.every(payload => payload.origin === 'observed') ? OBSERVED_LEGEND : MIXED_LEGEND, ...renderedOwn]),
    ...renderedAgents,
  ].join('\n')
}
