import type { PhoneLine } from '../phone-door/seam.js'
import { PendingQueueAck, type QueueAck } from '../runner-link/runnerConnection.js'
import { createHash, randomUUID } from 'node:crypto'
import { readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { LRUCache } from 'lru-cache'
import { partiallySanitizeUnicode } from '../../platform/text/unicodeSanitization.js'
import { keepDamagedFileAsideSync, recordRefusedDurableFile } from '../../platform/substrate/storeRecovery.js'
import { defineStore } from '../../platform/substrate/fileStore.js'
import { daemonHomeStands, publishInDaemonHome } from '../control/daemonHome.js'
import { logForDebugging } from '../../platform/logs/debugLog.js'
import { errorMessage, getErrnoCode, isENOENT } from '../../platform/errors/errors.js'
import { gitInitRefusal } from '../../platform/files/projectBoundary.js'
import { UUID_REGEX } from '../../platform/primitives/uuid.js'
import { daemonDir } from '../control/controlSocket.js'
import { isProcessAlive } from '../control/ownerWatch.js'
import { onceParkLands } from './park.js'
import { decideTransition, type ConcourseSessionState } from './concourseLifecycle.js'
import {
  canonicalWorkspaceId,
  operatorTookSessionBack,
  resolveDefaultedAdmission,
  readSessionWorkers,
  readSessionWorkersSnapshot,
  recordCollisionEvidence,
  retirementFenced,
  unwrittenSessionRecordsRefusal,
  withDaemonStoreLock,
  type ConcourseAdmitRequest,
  type ConcourseAdmitResult,
  type ConcourseMoveV1,
} from './concourseWorkers.js'
import type { ConcourseReviveOutcome } from './concourseWorkers.js'
import { SESSION_VERBS } from '../runner-wire/sessionVerbs.js'

type ConcourseReviveRefusal = Extract<ConcourseReviveOutcome, { outcome: 'refused' }>['reason']
import { inspectWorkspaceKind, workspaceGitCheckNote } from './concourseWorktrees.js'
import { isolationAwarenessNote } from '../../sessions/transcripts/isolationNote.js'
import type { SaturnOrigin, ScreenCommandOrigin } from '../../engine/message-shapes/noticeRows.js'
import { isOutsideReportOrigin, type OutsideReportOrigin } from '../../engine/message-shapes/outsideReport.js'
import type { InputBlock, InputRow } from '../../engine/rows/vocabulary.js'
import { getMercuryHome } from '../../platform/environment/envUtils.js'
import { isStoredImageRef, readStoredImageRef } from '../../platform/images/imageStore.js'
import { dropStagedImages, isStagedImage, type StagedImageBlock, takeStagedImage } from '../../platform/images/stagedImages.js'
import { passedOver, passedOverAs } from '../../platform/errors/passedOver.js'
import { rideOutHeldFile } from '../../platform/host-os/files.js'
import { DurablePublishError, prepareDurablePublish } from '../../platform/substrate/durablePublish.js'

export interface ConcourseDispatchRecordV1 {
  schema: 1
  clientMessageId: string
  promptDigest: string
  envelopeDigest?: string
  envelopeVersion?: 2
  state: ConcourseSessionState
  stateRevision: number
  acceptedAt: number
  workerId?: string
  sessionId?: string
  reason?: string
  deliveredAt?: number
  heldReason?: string
  heldByTitle?: string
  title?: string
  workspaceId?: string
  by?: string
  contentImageBlocks?: number
  heldOp?: HeldOpEnvelopeV1
}

interface HeldOpEnvelopeV1 {
  prompt: string
  workspaceDir: string
  isolation?: string
  modelKey?: string
  modelSignOuts?: number
  effort?: string
  title?: string
  agentName?: string
  seatsMax?: 1 | 2
  resumeSessionId?: string
  by?: string
  permissionMode?: string
  runnerArgv?: string[]
  kitPreset?: string
  kit?: ConcourseAdmitRequest['kit']
  birthKey?: string
  bornBlank?: boolean
  restartReason?: 'update'
  mode?: ConcoursePromptExtras['mode']
  agentId?: string
  priority?: ConcoursePromptExtras['priority']
  content?: unknown[]
  sentAt?: string
  origin?: SaturnOrigin | OutsideReportOrigin | ScreenCommandOrigin
}

interface DispatchFileV1 {
  version: 1
  dispatches: Record<string, ConcourseDispatchRecordV1>
}

function concourseDispatchesPath(dir: string = daemonDir()): string {
  return join(dir, 'concourse-dispatches.json')
}

const concourseDispatchesStore = defineStore<DispatchFileV1, [dir?: string]>({
  name: 'concourse-dispatches',
  path: (dir?: string) => concourseDispatchesPath(dir),
  schemaVersion: 1,
  decode: raw => {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
    const file = raw as Partial<DispatchFileV1>
    if (file.version !== 1 || typeof file.dispatches !== 'object' || file.dispatches === null || Array.isArray(file.dispatches)) {
      return null
    }
    return file as DispatchFileV1
  },
  empty: () => ({ version: 1, dispatches: {} }),
  onReadFailure: 'empty',
})

export function subscribeConcourseDispatches(cb: () => void, dir?: string): () => void {
  return concourseDispatchesStore(dir).subscribe(() => cb(), { immediate: false })
}

export type ConcourseHoldReason =
  | 'seat'
  | 'repo-held'
  | 'session-paused'
  | 'session-with-you'
  | 'session-retiring'
  | 'no-repository'
  | 'git-unavailable'
  | 'unborn-head'

export function normalizeHoldReason(raw: string | undefined): ConcourseHoldReason | undefined {
  if (raw === undefined) return undefined
  if (raw === 'runtime-ceiling' || raw === 'seat') return 'seat'
  if (raw === 'workspace-collision' || raw === 'repo-held') return 'repo-held'
  if (
    raw === 'session-paused' ||
    raw === 'session-with-you' ||
    raw === 'session-retiring' ||
    raw === 'no-repository' ||
    raw === 'git-unavailable' ||
    raw === 'unborn-head'
  )
    return raw
  return 'seat'
}

interface LedgerMemo {
  stamp: string
  map: Record<string, ConcourseDispatchRecordV1>
}
const ledgerMemo = new LRUCache<string, LedgerMemo>({ max: 16 })

function strictLedgerStamp(path: string): string {
  const st = statSync(path, { bigint: true })
  return `${st.dev}:${st.ino}:${st.size}:${st.mtimeNs}:${st.ctimeNs}`
}
function ledgerStamp(path: string): string | null {
  try {
    return strictLedgerStamp(path)
  } catch (error) {
    passedOver(error)
    return null
  }
}

export function readConcourseDispatchesStrict(dir?: string): Record<string, ConcourseDispatchRecordV1> {
  const path = concourseDispatchesPath(dir)
  let stamp: string
  try {
    stamp = strictLedgerStamp(path)
  } catch (error) {
    ledgerMemo.delete(path)
    if (isENOENT(error)) return {}
    throw error
  }
  const memo = ledgerMemo.get(path)
  if (memo !== undefined && memo.stamp === stamp) return memo.map
  let raw: DispatchFileV1
  try {
    raw = JSON.parse(readFileSync(path, 'utf8')) as DispatchFileV1
  } catch (error) {
    ledgerMemo.delete(path)
    if (isENOENT(error)) return {}
    throw error
  }
  if (!raw || raw.version !== 1 || typeof raw.dispatches !== 'object' || raw.dispatches === null) {
    ledgerMemo.delete(path)
    throw new Error('invalid dispatch ledger format')
  }
  for (const rec of Object.values(raw.dispatches)) {
    const n = normalizeHoldReason(rec.heldReason)
    if (n !== undefined && rec.heldReason !== n) rec.heldReason = n
  }
  ledgerMemo.set(path, { stamp, map: raw.dispatches })
  return raw.dispatches
}

export function readConcourseDispatches(dir?: string): Record<string, ConcourseDispatchRecordV1> {
  try {
    return readConcourseDispatchesStrict(dir)
  } catch (error) {
    passedOver(error)
    return {}
  }
}

function dispatchDraft(dir?: string): DispatchFileV1['dispatches'] {
  return structuredClone(readConcourseDispatches(dir))
}

const dispatchWrites = new Map<string, Promise<void>>()

function orderDispatchWrite<T>(path: string, write: () => Promise<T>): Promise<T> {
  const next = (dispatchWrites.get(path) ?? Promise.resolve()).then(write)
  const done = (): void => {
    if (dispatchWrites.get(path) === tail) dispatchWrites.delete(path)
  }
  const tail = next.then(done, done)
  dispatchWrites.set(path, tail)
  return next
}

export async function drainDispatchWrites(): Promise<void> {
  while (dispatchWrites.size > 0) await Promise.all(dispatchWrites.values())
}

const isDurablePublishError = (error: unknown): boolean => error instanceof DurablePublishError

async function publishDispatchesRidingOut(dispatches: Record<string, ConcourseDispatchRecordV1>, dir?: string): Promise<void> {
  await rideOutHeldFile(() => publishDispatches(dispatches, dir), isDurablePublishError)
}

function publishDispatchesOrHold(dispatches: Record<string, ConcourseDispatchRecordV1>, dir?: string): void {
  try {
    publishDispatches(dispatches, dir)
  } catch (error) {
    if (!isDurablePublishError(error)) throw error
    void orderDispatchWrite(concourseDispatchesPath(dir), () => rideOutHeldFile(() => publishDispatches(dispatches, dir), isDurablePublishError, { error })).catch(lost => {
      console.error(`[daemon] ${concourseDispatchesPath(dir)}: a change to the dispatch ledger was held in memory and never saved: ${errorMessage(lost)}`)
    })
  }
}

function keepUnusedLedgerAside(path: string, why: string, asBefore: string): void {
  try {
    const aside = keepDamagedFileAsideSync({ store: 'concourse-dispatches', path, reason: why, by: 'rename', asideAt: stamp => `${path}.corrupt.${stamp}` })
    console.error(`[daemon] ${path}: the dispatch ledger could not be read for the merge before publish (${why}); it is kept aside at ${aside} with its other writers' records, and a new ledger is written`)
  } catch {
    console.error(`[daemon] ${path}: the dispatch ledger could not be read for the merge before publish, its other writers' records are not merged: ${asBefore}`)
  }
}

function mergeForeignDispatches(path: string, dispatches: Record<string, ConcourseDispatchRecordV1>): void {
  const diskStamp = ledgerStamp(path)
  if (diskStamp === null) return
  const memo = ledgerMemo.get(path)
  let raw: DispatchFileV1
  try {
    raw = memo?.stamp === diskStamp ? { version: 1, dispatches: memo.map } : JSON.parse(readFileSync(path, 'utf8')) as DispatchFileV1
  } catch (err) {
    if (isENOENT(err)) return
    const notJson = err instanceof SyntaxError
    keepUnusedLedgerAside(path, notJson ? 'it is not valid JSON' : (getErrnoCode(err) ?? errorMessage(err)), notJson ? 'it is not valid JSON' : errorMessage(err))
    return
  }
  if (!raw || raw.version !== 1 || typeof raw.dispatches !== 'object' || raw.dispatches === null || Object.values(raw.dispatches).some(rec => typeof rec !== 'object' || rec === null)) {
    keepUnusedLedgerAside(path, 'it is not a version 1 dispatch ledger', 'it is not a version 1 dispatch ledger')
    return
  }
  for (const [id, diskRec] of Object.entries(raw.dispatches)) {
    const n = normalizeHoldReason(diskRec.heldReason)
    if (n !== undefined && diskRec.heldReason !== n) diskRec.heldReason = n
    const local = dispatches[id]
    if (
      local === undefined ||
      (diskRec.stateRevision ?? 0) > (local.stateRevision ?? 0) ||
      (diskRec.state === 'failed' && local.state !== 'failed')
    ) {
      dispatches[id] = { ...diskRec }
    } else if (local.state === 'failed' && local.deliveredAt === undefined && diskRec.state === 'working' && diskRec.deliveredAt !== undefined) {
      local.deliveredAt = diskRec.deliveredAt
      local.stateRevision += 1
    }
  }
}

function dispatchContents(dispatches: DispatchFileV1['dispatches'], receipt?: string): string {
  const settled = Object.values(dispatches)
    .filter(r => (r.state === 'failed' || r.state === 'working') && r.heldReason === undefined)
    .sort((a, b) => Number(b.clientMessageId === receipt) - Number(a.clientMessageId === receipt) || b.acceptedAt - a.acceptedAt)
  for (const stale of settled.slice(200)) delete dispatches[stale.clientMessageId]
  return `${JSON.stringify({ version: 1, dispatches } satisfies DispatchFileV1, null, 1)}\n`
}

function rememberDispatches(path: string, dispatches: DispatchFileV1['dispatches']): void {
  const stamp = ledgerStamp(path)
  if (stamp !== null) ledgerMemo.set(path, { stamp, map: structuredClone(dispatches) })
  else ledgerMemo.delete(path)
}

function publishDispatches(dispatches: DispatchFileV1['dispatches'], dir?: string): void {
  if (!daemonHomeStands('the dispatch ledger', dir)) return
  const path = concourseDispatchesPath(dir)
  withDaemonStoreLock('the dispatch ledger', path, dir, ({ homeGone, assertStillHeld }) => {
    if (homeGone || !daemonHomeStands('the dispatch ledger', dir)) return
    mergeForeignDispatches(path, dispatches)
    const contents = dispatchContents(dispatches)
    assertStillHeld()
    try {
      if (publishInDaemonHome('the dispatch ledger', path, contents, { dir }) === 'home-gone') return
    } catch (err) {
      ledgerMemo.delete(path)
      throw err
    }
    rememberDispatches(path, dispatches)
  })
}

export function withdrawConcourseDispatch(clientMessageId: string, dir?: string): Promise<boolean> {
  return rideOutHeldFile(() => withDaemonStoreLock('the dispatch ledger', concourseDispatchesPath(dir), dir, ({ homeGone }) => {
    if (homeGone) return false
    const dispatches = dispatchDraft(dir)
    const rec = dispatches[clientMessageId]
    if (!rec || rec.sessionId !== undefined) return false
    if (rec.state !== 'queued' && rec.heldReason === undefined) return false
    rec.state = 'failed'
    delete rec.heldReason
    delete rec.heldOp
    rec.reason = 'withdrawn by the operator (x on the queued row)'
    publishDispatches(dispatches, dir)
    return true
  }), isDurablePublishError)
}

export function failWorkingDispatchesForRunner(runnerId: string, reason: string, dir?: string): number {
  return withDaemonStoreLock('the dispatch ledger', concourseDispatchesPath(dir), dir, () => {
    const dispatches = dispatchDraft(dir)
    let moved = 0
    for (const rec of Object.values(dispatches)) {
      if (rec.workerId !== runnerId || rec.heldReason !== undefined) continue
      if (rec.state !== 'starting' && rec.state !== 'working') continue
      advance(rec, 'failed', { reason })
      if (settledFailed(rec)) moved++
    }
    if (moved > 0) publishDispatchesOrHold(dispatches, dir)
    return moved
  })
}

function settledFailed(rec: ConcourseDispatchRecordV1): boolean {
  return rec.state === 'failed'
}

export function reconcileWorkingDispatches(
  dir?: string,
  workersRead: (d?: string) => Record<string, { endedAt?: number }> = readSessionWorkers,
): number {
  return withDaemonStoreLock('the dispatch ledger', concourseDispatchesPath(dir), dir, () => {
    const dispatches = dispatchDraft(dir)
    const workers = workersRead(dir)
    let moved = 0
    for (const rec of Object.values(dispatches)) {
      if (rec.state !== 'working' || rec.workerId === undefined) continue
      const worker = workers[rec.workerId]
      if (worker === undefined || worker.endedAt === undefined) continue
      advance(rec, 'failed', { reason: 'the worker ended without settling its dispatch — settled at boot reconcile' })
      if (settledFailed(rec)) moved++
    }
    if (moved > 0) publishDispatchesOrHold(dispatches, dir)
    return moved
  })
}

function promptDigestOf(prompt: string): string {
  return createHash('sha256').update(prompt, 'utf8').digest('hex')
}


export interface ConcourseControlOpRecordV1 {
  clientOpId: string
  action: string
  sessionId: string
  outcome: 'applied' | 'noop' | 'refused' | 'queued'
  detail?: string
  atMs: number
}

function concourseControlOpsPath(dir: string = daemonDir()): string {
  return join(dir, 'concourse-control-ops.json')
}

const CONTROL_OP_OUTCOMES: ReadonlySet<string> = new Set(['applied', 'noop', 'refused', 'queued'])
const CONTROL_OPS_KEPT = 200

function isControlOpRecord(key: string, v: unknown): v is ConcourseControlOpRecordV1 {
  if (typeof v !== 'object' || v === null || Array.isArray(v)) return false
  const r = v as Record<string, unknown>
  return (
    r.clientOpId === key &&
    typeof r.action === 'string' &&
    typeof r.sessionId === 'string' &&
    typeof r.outcome === 'string' &&
    CONTROL_OP_OUTCOMES.has(r.outcome) &&
    (r.detail === undefined || typeof r.detail === 'string') &&
    typeof r.atMs === 'number' &&
    Number.isFinite(r.atMs)
  )
}

const namedControlOpLedgers = new Set<string>()

function nameControlOpLedger(path: string, what: string): void {
  if (namedControlOpLedgers.has(path)) return
  namedControlOpLedgers.add(path)
  logForDebugging(`[daemon] ${path}: ${what}`, { level: 'warn' })
  void recordRefusedDurableFile({ store: 'concourse-control-ops', path, reason: what })
}

export function readConcourseControlOps(dir?: string): Record<string, ConcourseControlOpRecordV1> {
  const path = concourseControlOpsPath(dir)
  let text: string
  try {
    text = readFileSync(path, 'utf8')
  } catch (error) {
    passedOver(error)
    return {}
  }
  let raw: unknown
  try {
    raw = JSON.parse(text)
  } catch {
    nameControlOpLedger(path, 'not decodable as an applied-ops ledger, read as empty')
    return {}
  }
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    nameControlOpLedger(path, 'not decodable as an applied-ops ledger, read as empty')
    return {}
  }
  const file = raw as { version?: unknown; ops?: unknown }
  if (file.version !== 1 || typeof file.ops !== 'object' || file.ops === null || Array.isArray(file.ops)) {
    nameControlOpLedger(path, 'not decodable as an applied-ops ledger, read as empty')
    return {}
  }
  const ops: Record<string, ConcourseControlOpRecordV1> = {}
  let dropped = 0
  for (const [key, row] of Object.entries(file.ops as Record<string, unknown>)) {
    if (isControlOpRecord(key, row)) ops[key] = row
    else dropped++
  }
  if (dropped > 0) nameControlOpLedger(path, `${dropped} applied-op row(s) not decodable, dropped from the read`)
  return ops
}

function recordConcourseControlOp(rec: ConcourseControlOpRecordV1, dir?: string): void {
  if (!daemonHomeStands('the control-op ledger', dir)) return
  const path = concourseControlOpsPath(dir)
  withDaemonStoreLock('the control-op ledger', path, dir, ({ homeGone, assertStillHeld }) => {
    if (homeGone || !daemonHomeStands('the control-op ledger', dir)) return
    const ops = readConcourseControlOps(dir)
    ops[rec.clientOpId] = rec
    const live = new Set(Object.values(readSessionWorkers(dir)).flatMap(record => (record.endedAt === undefined ? [record.sessionId] : [])))
    const switchedALiveSession = (op: ConcourseControlOpRecordV1): boolean => op.action === SESSION_VERBS.setModel.daemon.action && op.outcome !== 'refused' && live.has(op.sessionId)
    const stale = Object.values(ops).filter(op => !switchedALiveSession(op)).sort((a, b) => b.atMs - a.atMs).slice(CONTROL_OPS_KEPT)
    for (const s of stale) delete ops[s.clientOpId]
    assertStillHeld()
    publishInDaemonHome('the control-op ledger', path, `${JSON.stringify({ version: 1, ops }, null, 1)}\n`, { dir })
  })
}

export async function recordConcourseControlOpRidingOut(rec: ConcourseControlOpRecordV1, dir?: string): Promise<void> {
  await rideOutHeldFile(() => recordConcourseControlOp(rec, dir), isDurablePublishError)
}

function envelopeDigestOf(req: ConcourseDispatchRequest, version: 1 | 2 = 2): string {
  return createHash('sha256')
    .update(
      JSON.stringify({
        prompt: req.prompt,
        workspaceDir: canonicalWorkspaceId(req.workspaceDir),
        targetSessionId: req.targetSessionId ?? null,
        isolation: req.isolation ?? null,
        modelKey: req.modelKey ?? null,
        effort: req.effort ?? null,
        title: req.title ?? null,
        agentName: req.agentName ?? null,
        seatsMax: req.seatsMax ?? null,
        resumeSessionId: req.resumeSessionId ?? null,
        mode: req.mode ?? null,
        agentId: req.agentId ?? null,
        priority: req.priority ?? null,
        content: req.content ?? null,
        permissionMode: req.permissionMode ?? null,
        runnerArgv: req.runnerArgv ?? null,
        ...(version === 2 ? {
          kit: req.kit ?? null,
          kitPreset: req.kitPreset ?? null,
          birthKey: req.birthKey ?? null,
          bornBlank: req.bornBlank ?? null,
          restartReason: req.restartReason ?? null,
          sentAt: req.sentAt ?? null,
          origin: req.origin ?? null,
        } : {}),
      }),
      'utf8',
    )
    .digest('hex')
}

export async function buildConcoursePromptRow(prompt: string, extras?: ConcoursePromptExtras, groundNote?: string): Promise<InputRow> {
  const note = groundNote !== undefined && groundNote.length > 0 && extras?.mode !== 'bash' ? groundNote : undefined
  const id = extras?.identity !== undefined && UUID_REGEX.test(extras.identity) ? extras.identity : randomUUID()
  if (isOutsideReportOrigin(extras?.origin)) return { type: 'outside-report', sender: extras.origin.sender, ...(extras.origin.sentBy === undefined ? {} : { sent_by: extras.origin.sentBy }), content: prompt, id }
  if (extras?.mode === 'task-notification' && extras.agentId !== undefined) {
    return { type: 'note', to: extras.agentId, content: prompt, id }
  }
  const stamp = {
    id,
    ...(extras?.priority !== undefined ? { priority: extras.priority } : {}),
    ...(extras?.sentAt !== undefined ? { sent_at: extras.sentAt } : {}),
    ...(extras?.origin !== undefined ? { origin: extras.origin } : {}),
  }
  if (extras?.mode === 'bash') return { type: 'shell', command: prompt, ...stamp }
  if (extras?.content === undefined) return { type: 'prompt', content: note !== undefined ? `${note}\n\n${prompt}` : prompt, ...stamp }
  const blocks: InputBlock[] = note !== undefined ? [{ type: 'text', text: note }] : []
  for (const raw of extras.content) blocks.push(...(await inputBlocksOf(raw)))
  return { type: 'prompt', content: blocks, ...stamp }
}

const PICTURE_NOT_KEPT = 'a picture of this message is no longer kept on this computer, so the message was not delivered'

function stagedImagesOf(content: readonly unknown[] | undefined): StagedImageBlock[] {
  return content === undefined ? [] : content.filter(isStagedImage)
}

async function dropUnheldStagedImages(dir: string | undefined, line: string, staged: readonly StagedImageBlock[]): Promise<void> {
  const record = readConcourseDispatches(dir)[line]
  if (record === undefined) return
  const held = new Set(stagedImagesOf(record.heldOp?.content).map(block => block.source.sha256))
  await dropStagedImages(getMercuryHome(), line, staged.filter(block => !held.has(block.source.sha256)))
}

async function withStagedImages(line: string, content: unknown[] | undefined): Promise<unknown[] | undefined | null> {
  if (content === undefined || !content.some(isStagedImage)) return content
  const taken: unknown[] = []
  for (const block of content) {
    const image = isStagedImage(block) ? await takeStagedImage(getMercuryHome(), line, block) : block
    if (image === null) return null
    taken.push(image)
  }
  return taken
}

async function inputBlocksOf(raw: unknown): Promise<InputBlock[]> {
  if (raw === null || typeof raw !== 'object') return []
  const block = raw as { type?: unknown; text?: unknown; source?: { media_type?: unknown; data?: unknown } }
  if (block.type === 'text' && typeof block.text === 'string') return [{ type: 'text', text: block.text }]
  if (block.type !== 'image') return []
  if (isStagedImage(block)) throw new Error('a staged picture reached the prompt row unread')
  if (isStoredImageRef(block)) {
    const read = await readStoredImageRef(block)
    return read.kind === 'image' ? [{ type: 'image', media_type: read.block.source.media_type, data: read.block.source.data }] : [{ type: 'text', text: read.words }]
  }
  const source = block.source
  if (source !== undefined && typeof source.media_type === 'string' && typeof source.data === 'string') return [{ type: 'image', media_type: source.media_type, data: source.data }]
  return []
}

export interface ConcoursePromptExtras {
  mode?: 'prompt' | 'bash' | 'task-notification'
  agentId?: string
  priority?: 'now' | 'next' | 'later'
  content?: unknown[]
  identity?: string
  sentAt?: string
  origin?: SaturnOrigin | OutsideReportOrigin | ScreenCommandOrigin
}

function promptExtrasOf(req: Pick<ConcourseDispatchRequest, 'mode' | 'priority' | 'content' | 'agentId' | 'sentAt' | 'origin'>): ConcoursePromptExtras | undefined {
  if (req.mode === undefined && req.priority === undefined && req.content === undefined && req.sentAt === undefined && req.origin === undefined) return undefined
  return {
    ...(req.mode !== undefined ? { mode: req.mode } : {}),
    ...(req.agentId !== undefined ? { agentId: req.agentId } : {}),
    ...(req.priority !== undefined ? { priority: req.priority } : {}),
    ...(req.content !== undefined ? { content: req.content } : {}),
    ...(req.sentAt !== undefined ? { sentAt: req.sentAt } : {}),
    ...(req.origin !== undefined ? { origin: req.origin } : {}),
  }
}

function advance(
  rec: ConcourseDispatchRecordV1,
  to: ConcourseSessionState,
  patch?: Partial<ConcourseDispatchRecordV1>,
): void {
  const d = decideTransition(rec.state, to)
  if (d.legal !== true) {
    if (d.reason !== 'idempotent-noop') {
      logForDebugging(`[concourse/dispatch] refused ${rec.state}→${to} (${d.reason}) for ${rec.clientMessageId}`)
    }
    return
  }
  rec.state = to
  rec.stateRevision += 1
  Object.assign(rec, patch)
}


interface ConcoursePreflightRefusal {
  code: 'invalid-workspace' | 'invalid-model' | 'invalid-effort' | 'no-repository' | 'runtime-ceiling' | 'workspace-collision'
  reason: string
  moves?: ConcourseMoveV1[]
}

export type ConcoursePreflightResult = { ok: true } | { ok: false; refusals: ConcoursePreflightRefusal[] }

export async function preflightConcourseDispatch(
  req: ConcourseAdmitRequest,
  dir?: string,
): Promise<ConcoursePreflightResult> {
  const refusals: ConcoursePreflightRefusal[] = []
  let workspaceOk = false
  try {
    workspaceOk = statSync(req.workspaceDir).isDirectory()
  } catch (error) {
    passedOver(error)
  }
  if (!workspaceOk) {
    refusals.push({ code: 'invalid-workspace', reason: `project folder not found: ${req.workspaceDir} — pick an existing folder` })
  }
  ;(await import('../session-seat/signInView.js')).refreshSignInReads(true)
  const modelValidated = await (await import('../../screen/concourse-model/workerModels.js')).validateWorkerModelChoice(req.modelKey, 'session')
  if (req.effort !== undefined) {
    const { normalizeEffortLevelString, EFFORT_LEVELS } = await import('../../models/effort/effort.js')
    if (normalizeEffortLevelString(req.effort) === undefined) {
      refusals.push({ code: 'invalid-effort', reason: `effort '${req.effort}' is not on the ladder — the levels are ${EFFORT_LEVELS.join(' | ')}` })
    }
  }
  if (!modelValidated.ok) {
    refusals.push({ code: 'invalid-model', reason: (await import('./admitModel.js')).modelRefusalWords(modelValidated) })
  }
  if (workspaceOk) {
    const workspaceId = canonicalWorkspaceId(req.workspaceDir)
    const inspected = inspectWorkspaceKind(workspaceId)
    if ((req.isolation ?? 'exclusive') === 'worktree-isolated' && inspected.kind === 'plain-folder') {
      if (inspected.gitCheckError !== undefined) {
        refusals.push({
          code: 'no-repository',
          reason: workspaceGitCheckNote(workspaceId, inspected.gitCheckError),
          moves: [{ verb: 'retry', label: 'launch it without a worktree — in the folder as it is' }],
        })
      } else {
        const refusal = gitInitRefusal(workspaceId)
        refusals.push(
          refusal !== null
            ? {
                code: 'no-repository',
                reason: `forking needs a git repository, and Mercury will not start one here — ${refusal.words}`,
                moves: [{ verb: 'retry', label: 'launch it without a worktree — in the folder as it is' }],
              }
            : {
                code: 'no-repository',
                reason: 'forking needs a git repository — this folder has none yet',
                moves: [{ verb: 'init-git', label: 'say yes to the git offer — then sessions can fork here' }],
              },
        )
      }
    }
    const live = Object.values(readSessionWorkers(dir)).filter(
      r =>
        r.endedAt === undefined &&
        ((r.pid !== undefined && isProcessAlive(r.pid)) || r.attachedAt !== undefined),
    )
    const resolution = resolveDefaultedAdmission(
      live.map(r => ({ workspaceId: r.workspaceId, isolation: r.isolation })),
      { workspaceId, ...(req.isolation !== undefined ? { isolation: req.isolation } : {}) },
    )
    if (resolution.kind === 'git-offer') {
      refusals.push({ code: resolution.code, reason: resolution.error, moves: resolution.moves })
    } else if (!resolution.decision.admit) {
      refusals.push({
        code: resolution.decision.code,
        reason: resolution.decision.reason,
        ...(resolution.decision.moves !== undefined ? { moves: resolution.decision.moves } : {}),
      })
    }
  }
  return refusals.length === 0 ? { ok: true } : { ok: false, refusals }
}

export interface DefaultedLaunchPreviewV1 {
  workspaceId: string
  forks: boolean
  mainHolderTitle?: string
}

export function previewDefaultedLaunch(workspaceDir: string, dir?: string): DefaultedLaunchPreviewV1 {
  const workspaceId = canonicalWorkspaceId(workspaceDir)
  const live = Object.values(readSessionWorkers(dir)).filter(
    r =>
      r.endedAt === undefined &&
      ((r.pid !== undefined && isProcessAlive(r.pid)) || r.attachedAt !== undefined),
  )
  const resolution = resolveDefaultedAdmission(
    live.map(r => ({ workspaceId: r.workspaceId, isolation: r.isolation })),
    { workspaceId },
  )
  const forks = resolution.kind === 'decision' && resolution.decision.admit && resolution.effectiveIsolation === 'worktree-isolated'
  const mainHolderTitle = forks
    ? live.find(r => r.workspaceId === workspaceId && ['exclusive', 'shared'].includes(r.isolation ?? 'exclusive'))?.title
    : undefined
  return { workspaceId, forks, ...(mainHolderTitle !== undefined ? { mainHolderTitle } : {}) }
}

export interface ConcourseDispatchRequest extends ConcourseAdmitRequest {
  clientMessageId: string
  prompt: string
  by?: string
  targetSessionId?: string
  mode?: 'prompt' | 'bash' | 'task-notification'
  agentId?: string
  priority?: 'now' | 'next' | 'later'
  content?: unknown[]
  sentAt?: string
  origin?: SaturnOrigin | OutsideReportOrigin | ScreenCommandOrigin
}

export type ConcourseDispatchResult = {
  ok: boolean
  clientMessageId: string
  state: ConcourseSessionState
  stateRevision: number
  runnerId?: string
  sessionId?: string
  error?: string
  unconfirmed?: true
  replay?: 'replayed' | 'edited-replay'
  heldReason?: string
  heldByTitle?: string
  moves?: ConcourseMoveV1[]
  branchName?: string
  mainHolderTitle?: string
  modelId?: string
  modelDisplayName?: string
  effort?: string
  kitSource?: 'carried' | 'derived' | 'preset'
  presetName?: string
  presetNote?: string
}

export interface ConcourseDispatchDeps {
  admit: (req: ConcourseAdmitRequest) => Promise<ConcourseAdmitResult>
  deliver: (runnerId: string, row: InputRow) => Promise<QueueAck>
  revive?: (sessionId: string) => Promise<{ ok: boolean; error?: string; reason?: ConcourseReviveRefusal }>
  dir?: string
}

type Attending = (session: string) => PhoneLine
type Delivery = ConcourseDispatchDeps & { readonly attending?: Attending }

export interface ConcourseDispatchHandler {
  (req: ConcourseDispatchRequest, attending?: Attending): Promise<DispatchAttempt>
  withdraw(clientMessageId: string): Promise<boolean>
}

const UNCONFIRMED = { ok: false, unconfirmed: true, error: 'The runner has not confirmed this message.' } as const

function tookThenFailed(rec: ConcourseDispatchRecordV1) {
  return { ...UNCONFIRMED, error: `The runner took this message and its record then failed: ${rec.reason ?? 'the dispatch failed'}` } as const
}

type DispatchAttempt = ConcourseDispatchResult & { confirmation?: Promise<ConcourseDispatchResult> }

function sameStart(current: ConcourseDispatchRecordV1 | undefined, start: ConcourseDispatchRecordV1): boolean {
  return current?.state === 'starting' && current.heldReason === undefined && current.stateRevision === start.stateRevision &&
    current.clientMessageId === start.clientMessageId && current.workerId === start.workerId && current.sessionId === start.sessionId &&
    current.acceptedAt === start.acceptedAt && current.envelopeDigest === start.envelopeDigest && current.promptDigest === start.promptDigest
}

function commitDispatchAnswer(start: ConcourseDispatchRecordV1, answer: QueueAck, dir?: string): Promise<ConcourseDispatchRecordV1 | undefined> {
  const path = concourseDispatchesPath(dir)
  const id = start.clientMessageId
  const at = Date.now()
  let renamed: string | undefined
  return orderDispatchWrite(path, () => rideOutHeldFile(async () => {
    while (daemonHomeStands('the dispatch ledger', dir)) {
      const before = ledgerStamp(path)
      if (before === null) return undefined
      const records = readConcourseDispatchesStrict(dir)
      const current = records[id]
      if (!current) return undefined
      const receipt = { ...current }
      if (sameStart(current, start)) {
        if (answer.accepted) advance(receipt, 'working', { deliveredAt: at })
        else advance(receipt, 'failed', { reason: answer.reason })
      } else if (renamed !== JSON.stringify(current)) {
        if (current.state !== 'failed') return undefined
        if (!answer.accepted || current.deliveredAt !== undefined) return current
        receipt.deliveredAt = at
        receipt.stateRevision += 1
      }
      const next = { ...records, [id]: receipt }
      const prepared = await prepareDurablePublish(path, dispatchContents(next, id), { mode: 0o600, parent: 'must-stand' })
      try {
        const committed = withDaemonStoreLock('the dispatch ledger', path, dir, ({ homeGone, assertStillHeld }) => {
          if (homeGone || ledgerStamp(path) !== before) return false
          assertStillHeld()
          try {
            prepared.publish()
          } catch (error) {
            ledgerMemo.delete(path)
            if (error instanceof DurablePublishError && error.tempCleanup === 'renamed') renamed = JSON.stringify(receipt)
            throw error
          }
          rememberDispatches(path, next)
          return true
        })
        if (committed) return receipt
      } finally {
        prepared.discard()
      }
    }
    return undefined
  }, isDurablePublishError))
}

async function deliverDispatch(deps: Delivery, rec: ConcourseDispatchRecordV1, runnerId: string, row: InputRow, extras: Partial<ConcourseDispatchResult> = {}): Promise<DispatchAttempt> {
  const reply = (current: ConcourseDispatchRecordV1, answer: QueueAck | null): ConcourseDispatchResult => ({
    ok: answer?.accepted === true,
    clientMessageId: current.clientMessageId,
    state: current.state,
    stateRevision: current.stateRevision,
    runnerId,
    sessionId: current.sessionId,
    ...extras,
    ...(answer === null ? UNCONFIRMED : answer.accepted ? {} : { error: answer.reason }),
  })
  const pending = reply(rec, null)
  const latest = readConcourseDispatchesStrict(deps.dir)[rec.clientMessageId]
  const failed = (current: ConcourseDispatchRecordV1) => reply(current, { accepted: false, reason: current.reason ?? 'the dispatch failed' })
  if (!sameStart(latest, rec)) return latest?.state === 'failed' ? failed(latest) : pending
  const settle = async (answer: QueueAck): Promise<ConcourseDispatchResult> => {
    try {
      const current = await commitDispatchAnswer(rec, answer, deps.dir)
      if (!current) return pending
      if (current.state !== 'failed') return reply(current, answer)
      return current.deliveredAt === undefined ? failed(current) : { ...reply(current, null), ...tookThenFailed(current) }
    } catch (error) {
      logForDebugging(`[concourse/dispatch] could not commit ${rec.clientMessageId}: ${errorMessage(error)}`)
      return { ...pending, error: `The runner's answer could not be recorded: ${errorMessage(error)}` }
    }
  }
  const line = rec.sessionId === undefined ? undefined : deps.attending?.(rec.sessionId)
  const confirmed = (result: ConcourseDispatchResult): ConcourseDispatchResult => {
    if (result.ok || result.unconfirmed) line?.taken()
    else line?.dropped()
    return result
  }
  try {
    const answer = await deps.deliver(runnerId, row)
    return confirmed(await settle(answer))
  } catch (error) {
    if (!(error instanceof PendingQueueAck)) {
      line?.dropped()
      throw error
    }
    return { ...pending, confirmation: error.confirmed.then(answer =>
      settle(answer ?? { accepted: false, reason: 'the runner closed before confirming the message' }),
    ).catch((error: unknown) => {
      logForDebugging(`[concourse/dispatch] could not settle ${rec.clientMessageId}: ${errorMessage(error)}`)
      return pending
    }).then(confirmed) }
  }
}

async function attemptRedirectDelivery(
  deps: Delivery,
  rec: ConcourseDispatchRecordV1,
  dispatches: Record<string, ConcourseDispatchRecordV1>,
  target: string,
  prompt: string,
  extras?: ConcoursePromptExtras,
): Promise<DispatchAttempt> {
  const failed = async (reason: string): Promise<DispatchAttempt> => {
    delete rec.heldReason
    delete rec.heldOp
    advance(rec, 'failed', { reason })
    await publishDispatchesRidingOut(dispatches, deps.dir)
    return { ok: false, clientMessageId: rec.clientMessageId, state: rec.state, stateRevision: rec.stateRevision, error: reason }
  }
  const unwritten = readSessionWorkersSnapshot(deps.dir).state === 'unavailable' ? unwrittenSessionRecordsRefusal(deps.dir) : null
  if (unwritten !== null) return failed(unwritten.message)
  const workers = readSessionWorkers(deps.dir)
  let targetRec = Object.values(workers).find(w => w.sessionId === target && w.endedAt === undefined)
  const report = isOutsideReportOrigin(extras?.origin)
  const operatorSpoke = !report && (rec.by === 'operator' || rec.by?.startsWith('operator:') === true)
  if (!report && targetRec && (targetRec.attachedAt !== undefined || targetRec.attachRequestedAt !== undefined)) {
    rec.heldReason = 'session-with-you'
    rec.sessionId = target
    rec.workerId = targetRec.runnerId
    await publishDispatchesRidingOut(dispatches, deps.dir)
    return {
      ok: false,
      clientMessageId: rec.clientMessageId,
      state: rec.state,
      stateRevision: rec.stateRevision,
      runnerId: targetRec.runnerId,
      sessionId: target,
      heldReason: 'session-with-you',
      error:
        'this session is with you in the terminal — say it there, or leave it and this message delivers on its own',
      moves: [{ verb: 'queue', label: 'it delivers on its own after you leave the session' }],
    }
  }
  if (!report && targetRec && targetRec.pausedAt !== undefined) {
    rec.heldReason = 'session-paused'
    rec.sessionId = target
    rec.workerId = targetRec.runnerId
    await publishDispatchesRidingOut(dispatches, deps.dir)
    return {
      ok: false,
      clientMessageId: rec.clientMessageId,
      state: rec.state,
      stateRevision: rec.stateRevision,
      runnerId: targetRec.runnerId,
      sessionId: target,
      heldReason: 'session-paused',
      error: `paused by ${targetRec.pausedBy ?? 'operator'} — resume the session and this message delivers on its own`,
      moves: [{ verb: 'retry', label: 'resume the session — the message delivers on its own' }],
    }
  }
  const holdForPark = async (runnerId: string): Promise<DispatchAttempt> => {
    rec.heldReason = 'session-retiring'
    rec.sessionId = target
    rec.workerId = runnerId
    await publishDispatchesRidingOut(dispatches, deps.dir)
    return {
      ok: false,
      clientMessageId: rec.clientMessageId,
      state: rec.state,
      stateRevision: rec.stateRevision,
      runnerId,
      sessionId: target,
      heldReason: 'session-retiring',
      error: 'the session is parking — once its runner has left, a replay revives it and delivers into the same chat',
      moves: [{ verb: 'retry', label: 'it delivers once the park has landed' }],
    }
  }
  const retiring = targetRec !== undefined && (targetRec.parkIntent !== undefined || retirementFenced(targetRec.runnerId))
  const calledOff = retiring && operatorSpoke && targetRec?.parkIntent === undefined && operatorTookSessionBack(target, deps.dir)
  if (targetRec && retiring && !calledOff) return holdForPark(targetRec.runnerId)
  let reviveRefusal: { error: string; permanent: boolean } | undefined
  if (
    !report && targetRec &&
    (targetRec.pid === undefined || !isProcessAlive(targetRec.pid)) &&
    targetRec.stoppedAt === undefined &&
    targetRec.attachedAt === undefined &&
    deps.revive !== undefined
  ) {
    const rev = await deps.revive(target)
    if (rev.ok) {
      const refreshed = Object.values(readSessionWorkers(deps.dir)).find(
        w => w.sessionId === target && w.endedAt === undefined,
      )
      if (refreshed) targetRec = refreshed
    } else reviveRefusal = { error: rev.error ?? 'the revive was refused', permanent: rev.reason === 'transcript-lost' }
  }
  if (!targetRec || targetRec.pid === undefined || !isProcessAlive(targetRec.pid)) {
    const stopped = targetRec?.stoppedAt !== undefined
    const why = stopped
      ? 'stopped — the session was stopped on purpose; resume it to bring it back'
      : reviveRefusal !== undefined
        ? `the session could not be revived: ${reviveRefusal.error}`
        : 'the session has no live runner — a replay revives it and delivers into the same chat'
    delete rec.heldReason
    delete rec.heldOp
    advance(rec, 'failed', { reason: why })
    await publishDispatchesRidingOut(dispatches, deps.dir)
    return {
      ok: false,
      clientMessageId: rec.clientMessageId,
      state: rec.state,
      stateRevision: rec.stateRevision,
      error: why,
      moves: [
        stopped
          ? { verb: 'revive', label: 'resume the session — it comes back around its untouched chat' }
          : reviveRefusal !== undefined
            ? reviveRefusal.permanent
              ? { verb: 'queue', label: 'start a new session — this one cannot come back' }
              : { verb: 'retry', label: '↵ again retries — the refusal above is temporary; it revives and delivers once it clears' }
            : { verb: 'revive', label: '↵ replays — it revives the runner and delivers' },
      ],
    }
  }
  const content = await withStagedImages(rec.clientMessageId, extras?.content)
  if (content === null) return failed(PICTURE_NOT_KEPT)
  delete rec.heldReason
  delete rec.heldOp
  advance(rec, 'starting', { workerId: targetRec.runnerId, sessionId: target })
  if (rec.state !== 'starting') {
    await publishDispatchesRidingOut(dispatches, deps.dir)
    return {
      ok: false,
      clientMessageId: rec.clientMessageId,
      state: rec.state,
      stateRevision: rec.stateRevision,
      error: `replay refused: the message already settled '${rec.state}' — a terminal row never re-delivers`,
    }
  }
  await publishDispatchesRidingOut(dispatches, deps.dir)
  if (operatorSpoke) operatorTookSessionBack(target, deps.dir)
  const row = await buildConcoursePromptRow(prompt, { ...extras, ...(content === undefined ? {} : { content }), identity: rec.clientMessageId })
  const current = readSessionWorkers(deps.dir)[targetRec.runnerId]
  if (current?.parkIntent !== undefined || current?.parkedAt !== undefined || (!calledOff && retirementFenced(targetRec.runnerId))) return holdForPark(targetRec.runnerId)
  return deliverDispatch(deps, rec, targetRec.runnerId, row)
}

export function makeConcourseDispatchHandler(
  deps: ConcourseDispatchDeps,
): ConcourseDispatchHandler {
  let tail: Promise<unknown> = Promise.resolve()
  const run = async (req: ConcourseDispatchRequest, expired: boolean, attending?: Attending): Promise<DispatchAttempt> => {
    const delivery = attending === undefined ? deps : { ...deps, attending }
    const digest = promptDigestOf(req.prompt)
    const dispatches = dispatchDraft(deps.dir)
    const existing = dispatches[req.clientMessageId]
    const envDigest = envelopeDigestOf(req, existing ? existing.envelopeVersion ?? 1 : 2)
    if (existing) {
      const edited =
        existing.envelopeDigest !== undefined
          ? existing.envelopeDigest !== envDigest
          : existing.promptDigest !== digest
      if (edited) {
        return {
          ok: false,
          clientMessageId: req.clientMessageId,
          state: existing.state,
          stateRevision: existing.stateRevision,
          replay: 'edited-replay',
          error: 'same clientMessageId with different content — a material edit needs a NEW message identity (the draft is preserved)',
        }
      }
      if (expired && existing.heldReason === 'session-retiring') {
        delete existing.heldReason
        advance(existing, 'failed', { reason: 'the runner is still leaving the session; the line was not delivered' })
        await publishDispatchesRidingOut(dispatches, deps.dir)
      }
      if (existing.heldReason !== undefined && existing.sessionId !== undefined) {
        return attemptRedirectDelivery(delivery, existing, dispatches, existing.sessionId, req.prompt, promptExtrasOf(req))
      }
      if (existing.heldReason === undefined || existing.sessionId !== undefined) return {
        ok: existing.state !== 'failed',
        ...(existing.state === 'starting' ? UNCONFIRMED : {}),
        clientMessageId: req.clientMessageId,
        state: existing.state,
        stateRevision: existing.stateRevision,
        ...(existing.workerId !== undefined ? { runnerId: existing.workerId } : {}),
        ...(existing.sessionId !== undefined ? { sessionId: existing.sessionId } : {}),
        ...(existing.reason !== undefined ? { error: existing.reason } : {}),
        ...(existing.state === 'failed' && existing.deliveredAt !== undefined ? tookThenFailed(existing) : {}),
        replay: 'replayed',
      }
    }

    const held = existing !== undefined && existing.heldReason !== undefined && existing.sessionId === undefined
    const rec: ConcourseDispatchRecordV1 = held
      ? existing
      : {
          schema: 1,
          clientMessageId: req.clientMessageId,
          promptDigest: digest,
          envelopeDigest: envDigest,
          envelopeVersion: 2,
          state: 'queued',
          stateRevision: 1,
          acceptedAt: Date.now(),
        }
    delete rec.heldReason
    delete rec.heldOp
    if (req.title !== undefined && req.title.length > 0) rec.title = partiallySanitizeUnicode(req.title).slice(0, 120)
    rec.workspaceId = canonicalWorkspaceId(req.workspaceDir)
    if (req.by !== undefined && req.by.length > 0) rec.by = req.by.slice(0, 64)
    if (Array.isArray(req.content)) {
      const imageBlocks = req.content.filter(b => (b as { type?: string })?.type === 'image').length
      if (imageBlocks > 0) rec.contentImageBlocks = imageBlocks
    }
    dispatches[req.clientMessageId] = rec
    await publishDispatchesRidingOut(dispatches, deps.dir)

    if (req.targetSessionId !== undefined) {
      return attemptRedirectDelivery(delivery, rec, dispatches, req.targetSessionId, req.prompt, promptExtrasOf(req))
    }

    const content = await withStagedImages(req.clientMessageId, req.content)
    if (content === null) {
      advance(rec, 'failed', { reason: PICTURE_NOT_KEPT })
      await publishDispatchesRidingOut(dispatches, deps.dir)
      return { ok: false, clientMessageId: req.clientMessageId, state: rec.state, stateRevision: rec.stateRevision, error: PICTURE_NOT_KEPT }
    }
    const { clientMessageId: _id, prompt, targetSessionId: _target, ...admitReq } = req
    const admitted = await deps.admit(admitReq)
    if (!admitted.ok) {
      const retryable =
        admitted.code === 'runtime-ceiling' ||
        admitted.code === 'workspace-collision' ||
        admitted.code === 'no-repository' ||
        admitted.code === 'git-unavailable' ||
        admitted.code === 'unborn-head'
      if (retryable) {
        rec.heldReason = normalizeHoldReason(admitted.code) ?? 'seat'
        if (rec.heldReason === 'repo-held') {
          const holder = Object.values(readSessionWorkers(deps.dir)).find(
            w =>
              w.endedAt === undefined &&
              w.workspaceId === rec.workspaceId &&
              ['exclusive', 'shared'].includes(w.isolation ?? 'exclusive'),
          )
          if (holder?.title !== undefined) rec.heldByTitle = holder.title.slice(0, 60)
          else delete rec.heldByTitle
        }
        rec.reason = admitted.error
        rec.heldOp = {
          prompt: req.prompt,
          workspaceDir: req.workspaceDir,
          ...(req.isolation !== undefined ? { isolation: req.isolation } : {}),
          ...(req.modelKey !== undefined ? { modelKey: req.modelKey } : {}),
          ...(req.modelSignOuts !== undefined ? { modelSignOuts: req.modelSignOuts } : {}),
          ...(req.effort !== undefined ? { effort: req.effort } : {}),
          ...(req.title !== undefined ? { title: req.title } : {}),
          ...(req.agentName !== undefined ? { agentName: req.agentName } : {}),
          ...(req.seatsMax !== undefined ? { seatsMax: req.seatsMax } : {}),
          ...(req.resumeSessionId !== undefined ? { resumeSessionId: req.resumeSessionId } : {}),
          ...(req.by !== undefined ? { by: req.by } : {}),
          ...(req.permissionMode !== undefined ? { permissionMode: req.permissionMode } : {}),
          ...(req.runnerArgv !== undefined ? { runnerArgv: [...req.runnerArgv] } : {}),
          ...(req.kitPreset !== undefined ? { kitPreset: req.kitPreset } : {}),
          ...(req.kit !== undefined ? { kit: structuredClone(req.kit) } : {}),
          ...(req.birthKey !== undefined ? { birthKey: req.birthKey } : {}),
          ...(req.bornBlank !== undefined ? { bornBlank: req.bornBlank } : {}),
          ...(req.restartReason !== undefined ? { restartReason: req.restartReason } : {}),
          ...(req.mode !== undefined ? { mode: req.mode } : {}),
          ...(req.agentId !== undefined ? { agentId: req.agentId } : {}),
          ...(req.priority !== undefined ? { priority: req.priority } : {}),
          ...(req.content !== undefined ? { content: structuredClone(req.content) } : {}),
          ...(req.sentAt !== undefined ? { sentAt: req.sentAt } : {}),
          ...(req.origin !== undefined ? { origin: structuredClone(req.origin) } : {}),
        }
        await publishDispatchesRidingOut(dispatches, deps.dir)
        if ((rec.heldReason === 'no-repository' || rec.heldReason === 'unborn-head') && rec.workspaceId !== undefined) {
          const folder = rec.workspaceId
          void import('../session-seat/permissionAsks.js')
            .then(p => p.mintGitInitAsk(folder))
            .catch(err => logForDebugging(`[concourse/dispatch] git-init ask mint failed: ${err}`))
        }
        if (admitted.gitOfferRefused !== undefined && rec.workspaceId !== undefined) {
          const folder = rec.workspaceId
          const refusal = admitted.gitOfferRefused
          void import('../session-seat/permissionAsks.js')
            .then(p => p.mintGitRefusedReceipt(req.clientMessageId, folder, refusal))
            .catch(err => logForDebugging(`[concourse/dispatch] git-refused receipt failed: ${err}`))
        }
        return {
          ok: false,
          clientMessageId: rec.clientMessageId,
          state: rec.state,
          stateRevision: rec.stateRevision,
          error: admitted.error,
          heldReason: rec.heldReason,
          ...(rec.heldByTitle !== undefined ? { heldByTitle: rec.heldByTitle } : {}),
          ...(admitted.moves !== undefined ? { moves: admitted.moves } : {}),
        }
      }
      advance(rec, 'failed', { reason: admitted.error })
      await publishDispatchesRidingOut(dispatches, deps.dir)
      if (admitted.code === 'workspace-collision') {
        try {
          const wsId = canonicalWorkspaceId(req.workspaceDir)
          const holders = Object.values(readSessionWorkers(deps.dir))
            .filter(r => r.endedAt === undefined && r.workspaceId === wsId)
            .map(r => ({ workerId: r.runnerId, sessionId: r.sessionId, isolation: r.isolation }))
          recordCollisionEvidence(
            {
              schema: 1,
              kind: 'exclusive-overlap',
              workspaceId: wsId,
              holders,
              observedAt: Date.now(),
              refusedClientMessageId: req.clientMessageId,
              detail: admitted.error,
            },
            deps.dir,
          )
        } catch (err) {
          logForDebugging(`[concourse/dispatch] collision-evidence record failed for ${req.clientMessageId}: ${err}`)
        }
      }
      return {
        ok: false,
        clientMessageId: req.clientMessageId,
        state: rec.state,
        stateRevision: rec.stateRevision,
        error: admitted.error,
        ...(admitted.moves !== undefined ? { moves: admitted.moves } : {}),
      }
    }
    advance(rec, 'starting', { workerId: admitted.runnerId, sessionId: admitted.sessionId })
    const superseded: Array<{ readonly line: string; readonly staged: readonly StagedImageBlock[] }> = []
    for (const other of Object.values(dispatches)) {
      if (other === rec) continue
      if (other.heldReason === undefined || other.sessionId !== undefined) continue
      if (other.promptDigest !== rec.promptDigest || other.workspaceId !== rec.workspaceId) continue
      superseded.push({ line: other.clientMessageId, staged: stagedImagesOf(other.heldOp?.content) })
      delete other.heldReason
      delete other.heldOp
      advance(other, 'failed', { reason: `superseded — the same instruction admitted as ${rec.clientMessageId}` })
    }
    await publishDispatchesRidingOut(dispatches, deps.dir)
    for (const { line, staged } of superseded) await dropStagedImages(getMercuryHome(), line, staged)

    const admittedRec = readSessionWorkers(deps.dir)[admitted.runnerId]
    const groundNote =
      admittedRec !== undefined
        ? isolationAwarenessNote({
            isolation: admittedRec.isolation ?? 'exclusive',
            workspaceId: admittedRec.workspaceId,
            ...(admittedRec.branchName !== undefined ? { branchName: admittedRec.branchName } : {}),
          })
        : undefined
    return deliverDispatch(delivery, rec, admitted.runnerId, await buildConcoursePromptRow(prompt, { ...promptExtrasOf(req), ...(content === undefined ? {} : { content }), identity: rec.clientMessageId }, groundNote), {
      ...(admitted.branchName !== undefined ? { branchName: admitted.branchName } : {}),
      ...(admitted.mainHolderTitle !== undefined ? { mainHolderTitle: admitted.mainHolderTitle } : {}),
      ...(admitted.modelId !== undefined ? { modelId: admitted.modelId } : {}),
      ...(admitted.modelDisplayName !== undefined ? { modelDisplayName: admitted.modelDisplayName } : {}),
      ...(admitted.effort !== undefined ? { effort: admitted.effort } : {}),
      ...(admitted.kitSource !== undefined ? { kitSource: admitted.kitSource } : {}),
      ...(admitted.presetName !== undefined ? { presetName: admitted.presetName } : {}),
      ...(admitted.presetNote !== undefined ? { presetNote: admitted.presetNote } : {}),
    })
  }
  const inLine = <T>(step: () => Promise<T>): Promise<T> => {
    const next = tail.then(step, step)
    tail = next.then(
      () => undefined,
      passedOverAs(undefined),
    )
    return next
  }
  const enqueue = (req: ConcourseDispatchRequest, attending: Attending | undefined, expired = false): Promise<DispatchAttempt> => inLine(() => run(req, expired, attending))
  const attempts = async (req: ConcourseDispatchRequest, attending?: Attending): Promise<DispatchAttempt> => {
    const sent = await enqueue(req, attending)
    if (sent.heldReason !== 'session-retiring' || sent.runnerId === undefined) return sent
    const landed = await onceParkLands(sent.runnerId, deps.dir)
    return enqueue(req, attending, !landed)
  }
  const handler = (async (req: ConcourseDispatchRequest, attending?: Attending) => {
    const staged = stagedImagesOf(req.content)
    if (staged.length === 0) return attempts(req, attending)
    try {
      return await attempts(req, attending)
    } finally {
      await inLine(() => dropUnheldStagedImages(deps.dir, req.clientMessageId, staged))
    }
  }) as ConcourseDispatchHandler
  handler.withdraw = clientMessageId =>
    inLine(async () => {
      const staged = stagedImagesOf(readConcourseDispatches(deps.dir)[clientMessageId]?.heldOp?.content)
      const withdrawn = await withdrawConcourseDispatch(clientMessageId, deps.dir)
      if (withdrawn) await dropStagedImages(getMercuryHome(), clientMessageId, staged)
      return withdrawn
    })
  return handler
}

export function heldGitLaunchesFor(
  folder: string,
  dir?: string,
): ReadonlyArray<{ clientMessageId: string; title?: string }> {
  const canonical = canonicalWorkspaceId(folder)
  return Object.values(readConcourseDispatches(dir))
    .filter(r => {
      const hold = normalizeHoldReason(r.heldReason)
      return (
        r.sessionId === undefined &&
        r.heldOp !== undefined &&
        r.workspaceId === canonical &&
        (hold === 'no-repository' || hold === 'unborn-head' || hold === 'git-unavailable')
      )
    })
    .sort((a, b) => a.acceptedAt - b.acceptedAt)
    .map(r => ({ clientMessageId: r.clientMessageId, ...(r.title !== undefined ? { title: r.title } : {}) }))
}

export async function replayGitBlockedDispatches(
  folder: string,
  dispatch: (req: ConcourseDispatchRequest) => Promise<ConcourseDispatchResult>,
  dir?: string,
): Promise<ReadonlyArray<{ clientMessageId: string; title?: string; ok: boolean; sessionId?: string; branchName?: string; error?: string }>> {
  const canonical = canonicalWorkspaceId(folder)
  const dispatches = readConcourseDispatches(dir)
  const held = Object.values(dispatches)
    .filter(r => {
      const hold = normalizeHoldReason(r.heldReason)
      return (
        r.sessionId === undefined &&
        r.heldOp !== undefined &&
        r.workspaceId === canonical &&
        (hold === 'no-repository' || hold === 'unborn-head' || hold === 'git-unavailable')
      )
    })
    .sort((a, b) => a.acceptedAt - b.acceptedAt)
  const out: Array<{ clientMessageId: string; title?: string; ok: boolean; sessionId?: string; branchName?: string; error?: string }> = []
  for (const rec of held) {
    if (rec.heldOp === undefined) continue
    out.push(await replayHeldRecord(rec, dispatch))
  }
  return out
}

async function replayHeldRecord(
  rec: ConcourseDispatchRecordV1,
  dispatch: (req: ConcourseDispatchRequest) => Promise<ConcourseDispatchResult>,
): Promise<{ clientMessageId: string; title?: string; ok: boolean; sessionId?: string; branchName?: string; error?: string }> {
  const op = rec.heldOp!
  try {
    const res = await dispatch({
      clientMessageId: rec.clientMessageId,
      prompt: op.prompt,
      workspaceDir: op.workspaceDir,
      ...(op.isolation !== undefined ? { isolation: op.isolation as ConcourseAdmitRequest['isolation'] } : {}),
      ...(op.modelKey !== undefined ? { modelKey: op.modelKey } : {}),
      ...(op.modelSignOuts !== undefined ? { modelSignOuts: op.modelSignOuts } : {}),
      ...(op.effort !== undefined ? { effort: op.effort } : {}),
      ...(op.title !== undefined ? { title: op.title } : {}),
      ...(op.agentName !== undefined ? { agentName: op.agentName } : {}),
      ...(op.seatsMax !== undefined ? { seatsMax: op.seatsMax } : {}),
      ...(op.resumeSessionId !== undefined ? { resumeSessionId: op.resumeSessionId } : {}),
      ...(op.by !== undefined ? { by: op.by } : {}),
      ...(op.permissionMode !== undefined ? { permissionMode: op.permissionMode as ConcourseAdmitRequest['permissionMode'] } : {}),
      ...(op.runnerArgv !== undefined ? { runnerArgv: op.runnerArgv } : {}),
      ...(op.kitPreset !== undefined ? { kitPreset: op.kitPreset } : {}),
      ...(op.kit !== undefined ? { kit: op.kit } : {}),
      ...(op.birthKey !== undefined ? { birthKey: op.birthKey } : {}),
      ...(op.bornBlank !== undefined ? { bornBlank: op.bornBlank } : {}),
      ...(op.restartReason !== undefined ? { restartReason: op.restartReason } : {}),
      ...(op.mode !== undefined ? { mode: op.mode } : {}),
      ...(op.agentId !== undefined ? { agentId: op.agentId } : {}),
      ...(op.priority !== undefined ? { priority: op.priority } : {}),
      ...(op.content !== undefined ? { content: op.content } : {}),
      ...(op.sentAt !== undefined ? { sentAt: op.sentAt } : {}),
      ...(op.origin !== undefined ? { origin: op.origin } : {}),
    })
    return {
      clientMessageId: rec.clientMessageId,
      ...(rec.title !== undefined ? { title: rec.title } : {}),
      ok: res.ok,
      ...(res.sessionId !== undefined ? { sessionId: res.sessionId } : {}),
      ...(res.branchName !== undefined ? { branchName: res.branchName } : {}),
      ...(res.error !== undefined ? { error: res.error } : {}),
    }
  } catch (err) {
    logForDebugging(`[concourse/dispatch] held replay failed for ${rec.clientMessageId}: ${err}`)
    return {
      clientMessageId: rec.clientMessageId,
      ...(rec.title !== undefined ? { title: rec.title } : {}),
      ok: false,
      error: err instanceof Error ? err.message : String(err),
    }
  }
}

function folderClaimHeld(folder: string, dir?: string): boolean {
  const canonical = canonicalWorkspaceId(folder)
  return Object.values(readSessionWorkers(dir)).some(
    r =>
      r.endedAt === undefined &&
      r.parkedAt === undefined &&
      r.workspaceId === canonical &&
      ((r.pid !== undefined && isProcessAlive(r.pid)) || r.attachedAt !== undefined),
  )
}

export function denyProceedLaunchesFor(
  folder: string,
  dir?: string,
): ReadonlyArray<{ clientMessageId: string; title?: string }> {
  if (folderClaimHeld(folder, dir)) return []
  const canonical = canonicalWorkspaceId(folder)
  return Object.values(readConcourseDispatches(dir))
    .filter(r => {
      const hold = normalizeHoldReason(r.heldReason)
      return (
        r.sessionId === undefined &&
        r.heldOp !== undefined &&
        r.heldOp.isolation === undefined &&
        r.workspaceId === canonical &&
        (hold === 'no-repository' || hold === 'unborn-head' || hold === 'git-unavailable')
      )
    })
    .sort((a, b) => a.acceptedAt - b.acceptedAt)
    .slice(0, 1)
    .map(r => ({ clientMessageId: r.clientMessageId, ...(r.title !== undefined ? { title: r.title } : {}) }))
}

export async function replayDenyProceedDispatches(
  folder: string,
  dispatch: (req: ConcourseDispatchRequest) => Promise<ConcourseDispatchResult>,
  dir?: string,
): Promise<ReadonlyArray<{ clientMessageId: string; title?: string; ok: boolean; sessionId?: string; branchName?: string; error?: string }>> {
  const rows = denyProceedLaunchesFor(folder, dir)
  const dispatches = readConcourseDispatches(dir)
  const out: Array<{ clientMessageId: string; title?: string; ok: boolean; sessionId?: string; branchName?: string; error?: string }> = []
  for (const row of rows) {
    const rec = dispatches[row.clientMessageId]
    if (rec?.heldOp === undefined) continue
    out.push(await replayHeldRecord(rec, dispatch))
  }
  return out
}
