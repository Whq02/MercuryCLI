import { agyExemptGeneration } from '../../platform/environment/agyRunGeneration.js'
import { createHash } from 'node:crypto'
import { readFileSync, statSync } from 'node:fs'
import { freemem } from 'node:os'
import { join } from 'node:path'

import { flagEnabled } from '../../platform/substrate/flagRegistry.js'
import { resolveEffectiveSettingsSnapshot } from '../../platform/substrate/startupMenu.js'
import { getMercuryHome } from '../../platform/environment/envUtils.js'
import { MERCURY_PROJECT_DIR, resolveProjectConfigPath } from '../../platform/settings/projectConfig.js'
import { resolveOpenaiAccount } from '../../models/roads/openai/openaiAccounts.js'
import { getCachedOpenaiCatalogue } from '../../models/roads/openai/openaiCatalogue.js'
import { deriveSessionKitForWorkspace, type SessionKitV1 } from '../session-seat/sessionKit.js'
import { openaiCatalogueToWire } from '../../engine/connector/seatWire.js'
import { canonicalWorkspaceId, CONCOURSE_SHORT_PREFIX, effectiveSeatCeiling } from '../concourse-workers/admission.js'
import { readSessionWorkers } from '../concourse-workers/store.js'
import type { RunnerChildSpec, SeatPermissionMode } from './headlessRun.js'
import { getProcessStartInstantAsync, isProcessAlive } from '../control/ownerWatch.js'
import { PeerClosed, PeerDeadline } from '../runner-wire/peer.js'
import { SESSION_VERBS } from '../runner-wire/sessionVerbs.js'
import type { RunnerDoor } from './runnerConnection.js'
import { passedOver } from '../../platform/errors/passedOver.js'

const WARM_RUNNER_IDLE_RETIRE_MS = 5 * 60_000

export function availableHostMemory(): number {
  return process.availableMemory?.() ?? freemem()
}

export function warmRunnerPoolEnabled(): boolean {
  return flagEnabled('MERCURY_WARM_RUNNER')
}

const CLAIM_ANSWER_DEADLINE_MS = 10_000
const WARM_BOOT_ALLOWANCE_MS = 45_000

function claimAnswerDeadlineMs(spawnedAt: number, now: number): number {
  return Math.max(CLAIM_ANSWER_DEADLINE_MS, WARM_BOOT_ALLOWANCE_MS - (now - spawnedAt))
}

interface WarmRunnerEntry {
  short: string
  workspaceId: string
  pid?: number
  spawnedAt: number
  lastKeptAt: number
  snapshotId: string
  kit: SessionKitV1
  bypassConsent: boolean
  startInstant: Promise<string | null>
}

const pool = new Map<string, WarmRunnerEntry>()

interface TrailingEnsure {
  requestedKit: SessionKitV1 | undefined
  requestedConsent: boolean
  deps: WarmRunnerDeps
  waiters: Array<{ resolve: (outcome: WarmEnsureOutcome) => void; reject: (err: unknown) => void }>
}

interface EnsureFlight {
  requestedKit: SessionKitV1 | undefined
  requestedConsent: boolean
  run: Promise<WarmEnsureOutcome>
  trailing: TrailingEnsure | null
}

const ensureFlights = new Map<string, EnsureFlight>()

interface WarmRosterPort {
  has(short: string): { alive: boolean; present: boolean; ready: boolean }
  list(): ReadonlyArray<{ short: string; outcome?: unknown }>
  registerLongLived(short: string, spec: RunnerChildSpec): { ok: boolean; pid?: number; error?: string; startInstant?: Promise<string | null> }
  door(short: string): RunnerDoor | undefined
  kill(short: string): boolean
  onExit?(short: string, listener: () => void): () => void
  patchSeatClaim(
    short: string,
    patch: { sessionId: string; model: string; agyGeneration?: string; modelSignOuts?: number; effort: string; respawnExtraArgv: readonly string[]; permissionMode: SeatPermissionMode; permissionModeTyped?: true },
  ): RunnerChildSpec | null
}

export interface WarmRunnerDeps {
  availableMemory?: () => number
  spareDefault?: string
  roster: () => WarmRosterPort | undefined
  dir?: string
  onWarmSpawned?: (short: string, workspaceId: string, pid: number | undefined) => void
}

export type WarmEnsureOutcome = { state: 'warmed' | 'kept' | 'refused'; detail?: string; short?: string }

function liveSeatCount(dir: string | undefined, roster: WarmRosterPort): number {
  const records = readSessionWorkers(dir)
  const liveShorts = new Set(roster.list().filter(j => !j.outcome).map(j => j.short))
  return Object.values(records).filter(
    r => r.endedAt === undefined && r.parkedAt === undefined && (liveShorts.has(r.runnerId) || r.attachedAt !== undefined),
  ).length
}

function livePoolEntries(roster: WarmRosterPort): WarmRunnerEntry[] {
  const out: WarmRunnerEntry[] = []
  for (const [ws, entry] of [...pool]) {
    const state = roster.has(entry.short)
    const alive = state.present && state.alive && (entry.pid === undefined || isProcessAlive(entry.pid))
    if (!alive) {
      pool.delete(ws)
      continue
    }
    out.push(entry)
  }
  return out
}

function mintWarmShort(dir: string | undefined, roster: WarmRosterPort): string | null {
  const records = readSessionWorkers(dir)
  const used = new Set(Object.values(records).filter(r => r.endedAt === undefined).map(r => r.runnerId))
  for (let n = 1; n <= used.size + 4096; n++) {
    const candidate = `${CONCOURSE_SHORT_PREFIX}${n}`
    if (!used.has(candidate) && !roster.has(candidate).present) return candidate
  }
  return null
}

function settingsFilesDigest(workspaceId: string): string {
  const hash = createHash('sha256')
  const paths = [
    join(getMercuryHome(), 'settings.json'),
    resolveProjectConfigPath(workspaceId, 'settings.json') ?? join(workspaceId, MERCURY_PROJECT_DIR, 'settings.json'),
    resolveProjectConfigPath(workspaceId, 'settings.local.json') ?? join(workspaceId, MERCURY_PROJECT_DIR, 'settings.local.json'),
  ]
  for (const path of paths) {
    let bytes = ''
    try {
      bytes = readFileSync(path, 'utf8')
    } catch {
      bytes = ''
    }
    hash.update(path).update('\0').update(bytes).update('\0')
  }
  return hash.digest('hex').slice(0, 16)
}

function currentSnapshotId(workspaceId: string): string {
  return `${resolveEffectiveSettingsSnapshot({ sessionId: 'warm-unclaimed' }).snapshotId}+${settingsFilesDigest(workspaceId)}`
}

function sameKit(a: SessionKitV1, b: SessionKitV1): boolean {
  return JSON.stringify(a) === JSON.stringify(b)
}

export async function ensureWarmRunner(
  args: {
    workspaceDir: string
    retiring?: string
    bootCarriesRunnerOptions?: boolean
    kit?: SessionKitV1
    bypassConsent?: boolean
  },
  deps: WarmRunnerDeps,
): Promise<WarmEnsureOutcome> {
  if (!warmRunnerPoolEnabled()) {
    return { state: 'refused', detail: 'the warm pool is off (MERCURY_WARM_RUNNER=0)' }
  }
  if (args.bootCarriesRunnerOptions === true) {
    return { state: 'refused', detail: 'this boot carries runner-side options the pool cannot serve — its sessions spawn cold with them' }
  }
  const roster = deps.roster()
  if (!roster) return { state: 'refused', detail: 'daemon roster not ready' }
  let workspaceId: string
  try {
    workspaceId = canonicalWorkspaceId(args.workspaceDir)
  } catch {
    return { state: 'refused', detail: `workspace does not resolve: ${args.workspaceDir}` }
  }
  if (args.retiring !== undefined) {
    try {
      retireWarmRunner(canonicalWorkspaceId(args.retiring), 'workspace-switch', deps)
    } catch (error) {
      passedOver(error)
    }
  }
  const consent = args.bypassConsent === true
  const inFlight = ensureFlights.get(workspaceId)
  if (inFlight !== undefined) return awaitBehindFlight(inFlight, args.kit, consent, deps)
  const flight: EnsureFlight = { requestedKit: args.kit, requestedConsent: consent, run: ensureWarmRunnerFlight(workspaceId, args.kit, consent, deps), trailing: null }
  ensureFlights.set(workspaceId, flight)
  settleEnsureFlight(workspaceId, flight)
  return flight.run
}

function sameRequestedKit(a: SessionKitV1 | undefined, b: SessionKitV1 | undefined): boolean {
  if (a === undefined || b === undefined) return a === b
  return sameKit(a, b)
}

function awaitBehindFlight(
  flight: EnsureFlight,
  kit: SessionKitV1 | undefined,
  consent: boolean,
  deps: WarmRunnerDeps,
): Promise<WarmEnsureOutcome> {
  if (flight.trailing === null && sameRequestedKit(flight.requestedKit, kit) && flight.requestedConsent === consent) return flight.run
  return new Promise<WarmEnsureOutcome>((resolve, reject) => {
    const waiters = flight.trailing?.waiters ?? []
    waiters.push({ resolve, reject })
    flight.trailing = { requestedKit: kit, requestedConsent: consent, deps, waiters }
  })
}

function settleEnsureFlight(workspaceId: string, flight: EnsureFlight): void {
  const onSettled = (): void => {
    const next = flight.trailing
    if (next === null) {
      if (ensureFlights.get(workspaceId) === flight) ensureFlights.delete(workspaceId)
      return
    }
    flight.trailing = null
    flight.requestedKit = next.requestedKit
    flight.requestedConsent = next.requestedConsent
    flight.run = ensureWarmRunnerFlight(workspaceId, next.requestedKit, next.requestedConsent, next.deps)
    void flight.run.then(
      outcome => {
        for (const waiter of next.waiters) waiter.resolve(outcome)
      },
      (err: unknown) => {
        for (const waiter of next.waiters) waiter.reject(err)
      },
    )
    void flight.run.then(onSettled, onSettled)
  }
  void flight.run.then(onSettled, onSettled)
}

async function ensureWarmRunnerFlight(
  workspaceId: string,
  carriedKit: SessionKitV1 | undefined,
  bypassConsent: boolean,
  deps: WarmRunnerDeps,
): Promise<WarmEnsureOutcome> {
  const roster = deps.roster()
  if (!roster) return { state: 'refused', detail: 'daemon roster not ready' }
  const kit = carriedKit ?? deriveSessionKitForWorkspace(workspaceId)
  const existing = pool.get(workspaceId)
  if (existing !== undefined) {
    const state = roster.has(existing.short)
    if (state.present && state.alive && (existing.pid === undefined || isProcessAlive(existing.pid))) {
      if (sameKit(existing.kit, kit) && existing.bypassConsent === bypassConsent) {
        existing.lastKeptAt = Date.now()
        return { state: 'kept', detail: existing.short, short: existing.short }
      }
      retireWarmRunner(
        workspaceId,
        sameKit(existing.kit, kit) ? 'consent drift — the launch consent changed since the warm boot' : 'kit drift — the menu moved since the warm boot',
        deps,
      )
    } else {
      pool.delete(workspaceId)
    }
  }
  let stat
  try {
    stat = statSync(workspaceId)
  } catch {
    return { state: 'refused', detail: `workspace does not exist: ${workspaceId}` }
  }
  if (!stat.isDirectory()) return { state: 'refused', detail: `workspace is not a directory: ${workspaceId}` }
  const ceiling = effectiveSeatCeiling()
  const liveSeats = liveSeatCount(deps.dir, roster)
  const seatsHeld = liveSeats + livePoolEntries(roster).length
  if (seatsHeld + 1 > ceiling) {
    return { state: 'refused', detail: `seat reading: ${seatsHeld} held of ${ceiling} — no headroom for a warm runner` }
  }
  if (liveSeats > 0 && deps.availableMemory !== undefined && deps.availableMemory() < 2 ** 30) {
    return { state: 'refused', detail: 'under 1 GiB available — the next session starts on demand' }
  }
  let modelKey = deps.spareDefault
  if (modelKey === undefined) {
    const signIn = await import('../session-seat/signInView.js')
    await signIn.signInStoreOpened()
    signIn.refreshSignInReads(true)
    const { validateWorkerModelChoice } = await import('../../screen/concourse-model/workerModels.js')
    const validated = await validateWorkerModelChoice(undefined, 'session')
    if (!validated.ok) return { state: 'refused', detail: `registry default unavailable (${validated.reason}) — the next dispatch spawns cold` }
    if (validated.keyless === true) return { state: 'refused', detail: 'keyless home — nothing to warm; the next birth spawns cold on no model' }
    modelKey = validated.entry.modelId
  }
  const appeared = pool.get(workspaceId)
  if (appeared !== undefined) {
    const state = roster.has(appeared.short)
    if (state.present && state.alive && (appeared.pid === undefined || isProcessAlive(appeared.pid)) && sameKit(appeared.kit, kit) && appeared.bypassConsent === bypassConsent) {
      appeared.lastKeptAt = Date.now()
      return { state: 'kept', detail: appeared.short, short: appeared.short }
    }
  }
  const short = mintWarmShort(deps.dir, roster)
  if (short === null) return { state: 'refused', detail: 'no free worker slot' }
  const snapshotId = currentSnapshotId(workspaceId)
  const { buildConcourseWorkerSpec } = await import('../concourse-workers/spec.js')
  const spec = buildConcourseWorkerSpec({
    runnerId: short,
    workspaceId,
    modelKey,
    effort: 'high',
    warm: true,
    ...(bypassConsent ? { bypassConsent: true as const } : {}),
    kit,
    kind: 'oculus',
  })
  const reg = roster.registerLongLived(short, spec)
  if (!reg.ok) return { state: 'refused', detail: reg.error ?? 'registerLongLived refused' }
  pool.set(workspaceId, {
    short,
    workspaceId,
    ...(reg.pid !== undefined ? { pid: reg.pid } : {}),
    spawnedAt: Date.now(),
    lastKeptAt: Date.now(),
    snapshotId,
    kit,
    bypassConsent,
    startInstant: reg.startInstant ?? (reg.pid === undefined ? Promise.resolve(null) : getProcessStartInstantAsync(reg.pid)),
  })
  deps.onWarmSpawned?.(short, workspaceId, reg.pid)
  return { state: 'warmed', detail: short, short }
}

export type WarmClaimOutcome =
  | { claimed: true; short: string; pid?: number; spec: RunnerChildSpec; startInstant?: Promise<string | null> }
  | { claimed: false; reason: string }

export async function claimWarmRunner(
  args: {
    agyGeneration?: string
    workspaceId: string
    sessionId: string
    modelKey: string
    modelSignOuts?: number
    effort: string
    permissionMode: string
    permissionModeTyped?: true
    bypassConsent?: boolean
    kit: SessionKitV1
    resume?: true
    restartReason?: string
    title?: string
    answerDeadlineMs?: number
  },
  deps: WarmRunnerDeps,
): Promise<WarmClaimOutcome> {
  const roster = deps.roster()
  if (!roster) return { claimed: false, reason: 'roster not ready' }
  const entry = pool.get(args.workspaceId)
  if (entry === undefined) return { claimed: false, reason: 'no warm runner for this workspace' }
  const state = roster.has(entry.short)
  if (!state.present || !state.alive || (entry.pid !== undefined && !isProcessAlive(entry.pid))) {
    pool.delete(args.workspaceId)
    return { claimed: false, reason: 'the warm runner died' }
  }
  if (currentSnapshotId(args.workspaceId) !== entry.snapshotId) {
    retireWarmRunner(args.workspaceId, 'settings-drift', deps)
    return { claimed: false, reason: 'effective settings changed since the warm boot' }
  }
  if (!sameKit(args.kit, entry.kit)) {
    retireWarmRunner(args.workspaceId, 'kit drift — the warm runner booted a different kit than this admission carries', deps)
    return { claimed: false, reason: 'the menu kit changed since the warm boot' }
  }
  if (entry.bypassConsent !== (args.bypassConsent === true)) {
    retireWarmRunner(args.workspaceId, 'consent drift — the warm runner booted a different launch consent than this admission carries', deps)
    return { claimed: false, reason: 'the launch consent differs from the warm boot' }
  }
  const openaiAccount = resolveOpenaiAccount()
  const openaiSnapshot = openaiAccount ? getCachedOpenaiCatalogue(openaiAccount.kind) : null
  const openaiCatalogue =
    openaiSnapshot !== null && openaiSnapshot.models.length > 0 && openaiSnapshot.fetchedAtMs > 0
      ? { sourceKind: openaiSnapshot.sourceKind, models: openaiSnapshot.models, fetchedAtMs: openaiSnapshot.fetchedAtMs }
      : null
  console.error(
    openaiCatalogue !== null
      ? `[daemon] warm claim carries the OpenAI catalogue: ${openaiCatalogue.models.length} model(s), fetched ${Math.round((Date.now() - openaiCatalogue.fetchedAtMs) / 1000)}s ago`
      : `[daemon] warm claim carries no OpenAI catalogue (${openaiAccount ? `${openaiAccount.kind}: nothing cached yet${openaiSnapshot?.lastError ? ` — ${openaiSnapshot.lastError}` : ''}` : 'no OpenAI account on this daemon'})`,
  )
  const door = roster.door(entry.short)
  if (door === undefined) {
    retireWarmRunner(args.workspaceId, 'no runner door', deps)
    return { claimed: false, reason: 'the warm runner has no live runner door' }
  }
  const deadlineMs = args.answerDeadlineMs ?? claimAnswerDeadlineMs(entry.spawnedAt, Date.now())
  const pulse = new AbortController()
  const stopExit = roster.onExit?.(entry.short, () => pulse.abort())
  const live = roster.has(entry.short)
  if (!live.present || !live.alive || (entry.pid !== undefined && !isProcessAlive(entry.pid))) pulse.abort()
  let outcome: { ok: true } | { ok: false; error: string }
  try {
    outcome = await door
      .request(
        SESSION_VERBS.claim.runner.name,
        {
          session_id: args.sessionId,
          agy_generation: args.agyGeneration ?? agyExemptGeneration(),
          model: args.modelKey,
          ...(args.modelSignOuts !== undefined ? { model_sign_outs: args.modelSignOuts } : {}),
          mode: args.permissionMode,
          effort: args.effort,
          ...(args.resume === true ? { resume: true } : {}),
          ...(args.restartReason !== undefined ? { restart_reason: args.restartReason } : {}),
          ...(args.title !== undefined ? { title: args.title } : {}),
          ...(openaiCatalogue !== null ? { openai_catalogue: openaiCatalogueToWire(openaiCatalogue) } : {}),
        },
        { deadlineMs, signal: pulse.signal },
      )
      .then(
        () => ({ ok: true as const }),
        (error: unknown) => ({ ok: false as const, error: claimFailureWords(error, deadlineMs, pulse.signal.aborted) }),
      )
  } finally {
    stopExit?.()
  }
  if (!outcome.ok) {
    retireWarmRunner(args.workspaceId, `claim failed (${outcome.error})`, deps)
    return { claimed: false, reason: outcome.error }
  }
  pool.delete(args.workspaceId)
  const spec = roster.patchSeatClaim(entry.short, {
    sessionId: args.sessionId,
    agyGeneration: args.agyGeneration ?? agyExemptGeneration(),
    model: args.modelKey,
    ...(args.modelSignOuts !== undefined ? { modelSignOuts: args.modelSignOuts } : {}),
    effort: args.effort,
    respawnExtraArgv: ['--resume', args.sessionId],
    permissionMode: args.permissionMode as SeatPermissionMode,
    ...(args.permissionModeTyped === true ? { permissionModeTyped: true as const } : {}),
  })
  if (spec === null) {
    roster.kill(entry.short)
    return { claimed: false, reason: 'the claimed seat vanished before the spec patch' }
  }
  return { claimed: true, short: entry.short, ...(entry.pid !== undefined ? { pid: entry.pid } : {}), spec, startInstant: entry.startInstant }
}

function claimFailureWords(error: unknown, deadlineMs: number, died: boolean): string {
  if (died) return 'the warm runner died before it answered the claim'
  if (error instanceof PeerDeadline) return `no claim answer in ${deadlineMs / 1000}s`
  if (error instanceof PeerClosed) return 'the warm runner left before it answered the claim'
  return error instanceof Error && error.message !== '' ? error.message : 'claim refused'
}

function retireWarmRunner(workspaceId: string, reason: string, deps: WarmRunnerDeps): boolean {
  const entry = pool.get(workspaceId)
  if (entry === undefined) return false
  pool.delete(workspaceId)
  const roster = deps.roster()
  let killed: boolean
  try {
    killed = roster !== undefined ? roster.kill(entry.short) : false
  } catch (error) {
    pool.set(workspaceId, entry)
    throw error
  }
  console.error(`[daemon] warm runner retired: ${entry.short} (${workspaceId}) — ${reason}${killed ? '' : ' (no live child to kill)'}`)
  return true
}

export function retireWarmRunnersWhere(left: (workspaceId: string) => boolean, reason: string, deps: WarmRunnerDeps): void {
  const roster = deps.roster()
  if (!roster) return
  for (const entry of livePoolEntries(roster)) {
    if (left(entry.workspaceId)) retireWarmRunner(entry.workspaceId, reason, deps)
  }
}

export function sweepIdleWarmRunners(deps: WarmRunnerDeps, opts: { nowMs?: number; thresholdMs?: number } = {}): number {
  const thresholdMs = opts.thresholdMs ?? WARM_RUNNER_IDLE_RETIRE_MS
  if (!(thresholdMs > 0)) return 0
  const roster = deps.roster()
  if (!roster) return 0
  const nowMs = opts.nowMs ?? Date.now()
  let retired = 0
  for (const entry of livePoolEntries(roster)) {
    const idleMs = nowMs - Math.max(entry.spawnedAt, entry.lastKeptAt)
    if (idleMs < thresholdMs) continue
    retireWarmRunner(entry.workspaceId, `idle ${Math.round(idleMs / 1000)}s past the warm budget`, deps)
    retired++
  }
  return retired
}

export function warmRunnerCount(): number {
  return pool.size
}

export function warmRunnerShorts(): string[] {
  return Array.from(pool.values(), e => e.short)
}
