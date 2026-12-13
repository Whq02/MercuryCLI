import { randomBytes } from 'node:crypto'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { getSessionId } from '../../boot/process-state/processState.js'
import { askOperatorForCloudSeat, buildCloudSeatCard } from '../../commands/cloud/seatAsk.js'
import type { CloudDoor } from '../../crew/board/contracts.js'
import { openSwarmCloudDoor, reserveSwarmLaunch, swarmStore } from '../../crew/board/seam.js'
import { proseForCaller } from '../../engine/message-shapes/crewFrames.js'
import type { ApiUsage } from '../../engine/message-shapes/wire.js'
import { getTaskOutputPath } from '../../engine/task-framework/diskOutput.js'
import {
  completeCrewmateTask,
  createProgressTracker,
  enqueueCrewmateNotification,
  failCrewmateTask,
  foldCrewmateUsage,
  getProgressUpdate,
  killAsyncCrewmate,
  registerAsyncCrewmate,
  registerCrewmateName,
  registerCrewmateStopHook,
  setCrewmateWaitLine,
  updateCrewmateProgress,
} from '../../engine/tasks/local-agent/crewmateTask.js'
import { pullBack, pullBackRef, type PulledAdvisories, type PulledCommit } from '../../models/agent-host/local/pullBack.js'
import { stageRunnerPayload } from '../../models/agent-host/local/payload.js'
import { startModelRelay } from '../../models/agent-host/local/relayServer.js'
import { followRunner, launchRunner, type RunnerPlace } from '../../models/agent-host/local/runnerSession.js'
import { RunnerLost } from '../../models/hosting/compute/follow.js'
import { remoteCloudSeatBrief } from '../../models/agent-host/remote/relayBoard.js'
import { runnerEventWriter } from '../../models/hosting/compute/events.js'
import { markRunnerStopping, openRunnerLease, readRunnerRecord, runnerSpec, savedRunnerBox, type RunnerLease } from '../../models/hosting/compute/lease.js'
import { prepareVastRental, type VastRentOptions } from '../../models/hosting/compute/rental.js'
import { syncCommit } from '../../models/hosting/compute/sync.js'
import { checked } from '../../models/hosting/compute/transport.js'
import { hostRunner } from '../../models/hosting/ssh.js'
import { callModelForRunner, modelRefusalBeforeAnyRequest } from '../../models/roads/callModelRouter.js'
import { formatSessionCost } from '../../models/roads/spendSpelling.js'
import { modelPricingBasis } from '../../models/usage/modelCost.js'
import { errorMessage } from '../../platform/errors/errors.js'
import { passedOver } from '../../platform/errors/passedOver.js'
import { CLOUD_RUNNER_MODE_DEFAULT, type CloudRunnerMode } from '../../platform/settings/cloudRunnerModes.js'
import { sealProjectSettings } from '../../platform/settings/projectConsent.js'
import { getSettingsForSource } from '../../platform/settings/settings.js'
import { formatDuration } from '../../platform/text/format.js'
import { stripTerminalControls } from '../../platform/text/strings.js'
import type { AgentId } from '../../sessions/transcripts/ids.js'
import { codeModeOfSession } from '../../sessions/transcripts/writer.js'
import type { ToolUseContext } from '../kit/tool.js'
import type { CrewmateToolInput, CrewmateToolOutput } from './call/schema.js'

const CLOUD_SEAT_CALLS_IN_FLIGHT = 4
const DEFAULT_ASK_MODEL_BUDGET_USD = 5
const DEFAULT_ASK_MAX_CALLS = 1000
const DEFAULT_ASK_MAX_SECONDS = 3600
const MAX_ADVISORY_PATHS = 4
const MAX_ADVISORY_PATH_CHARS = 60
const MAX_COMMIT_LINES = 10
const MAX_COMMIT_SUBJECT_CHARS = 80
const CLOUD_RESULT_CONTROLS = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f\p{Bidi_Control}]/gu
export type CloudPlacementInput = {
  readonly target: string
  readonly model_budget_usd?: number
  readonly max_calls?: number
  readonly cap_usd?: number
  readonly max_seconds?: number
  readonly cache_volume?: string
}

export type CloudSeatRecord = {
  readonly agentId: AgentId
  readonly name: string
  readonly team?: string
  readonly target: string
  readonly model: string
  readonly description: string
  readonly cwd: string
  readonly remainingBudgetUsd: number
  readonly remainingCalls: number
  readonly maxSeconds: number
  readonly capUsd?: number
  readonly cacheVolume?: string
  readonly lastRef?: string
  readonly lastHead?: string
  readonly commits: number
  readonly lost?: boolean
}

const cloudSeatRecords = new Map<string, CloudSeatRecord>()
const activeCloudSeats = new Map<string, { stop: () => void; done: Promise<void> }>()

export function cloudSeatRecordOf(agentId: string): CloudSeatRecord | undefined {
  return cloudSeatRecords.get(agentId)
}

export function isCloudSeatRunning(agentId: string): boolean {
  return activeCloudSeats.has(agentId)
}

export function cloudRunnersMode(): CloudRunnerMode {
  return getSettingsForSource('userSettings')?.cloudRunners?.mode ?? CLOUD_RUNNER_MODE_DEFAULT
}

export function cloudRunnersEnabled(): boolean {
  return cloudRunnersMode() !== 'off'
}

function missingAutoSetting(name: string): Error {
  return new Error(`Cloud crewmates start without asking only inside limits you set, and ${name} is not set, so nothing was started. Set it in your user settings, or use mercury cloud mode ask.`)
}

type AdmittedCloudLaunch = {
  readonly target: string
  readonly vendor: 'box' | 'modal' | 'vast'
  readonly modelBudgetUsd: number
  readonly maxCalls: number
  readonly maxSeconds: number
  readonly capUsd?: number
  readonly cacheVolume?: string
  readonly repo: string
  readonly spec: ReturnType<typeof runnerSpec>
  readonly preparedVast?: VastRentOptions['prepared']
}

async function admitCloudLaunch(args: {
  placement: CloudPlacementInput
  seatName: string
  model: string
  task: string
  cwd: string
  signal: AbortSignal
  resume?: { readonly lastRef?: string; readonly leftUsd: number; readonly leftCalls: number; readonly lost?: boolean }
}): Promise<AdmittedCloudLaunch> {
  const mode = cloudRunnersMode()
  if (mode === 'off') {
    throw new Error('Cloud runners are off, so nothing was started. Run mercury cloud mode ask at your terminal or open /cloud to turn them on.')
  }

  const target = args.placement.target.trim()
  const seatSettings = getSettingsForSource('userSettings')?.cloudRunners?.seat

  let modelBudgetUsd: number
  let maxCalls: number
  let maxSeconds: number
  let capUsd: number | undefined

  if (mode === 'auto') {
    if (!seatSettings?.targets || seatSettings.targets.length === 0) throw missingAutoSetting('cloudRunners.seat.targets')
    if (!seatSettings.targets.includes(target)) {
      throw new Error(`Target ${target} is not in cloudRunners.seat.targets, so nothing was started.`)
    }
    if (seatSettings.modelBudgetUsd === undefined) throw missingAutoSetting('cloudRunners.seat.modelBudgetUsd')
    if (seatSettings.maxCalls === undefined) throw missingAutoSetting('cloudRunners.seat.maxCalls')
    if (seatSettings.maxSeconds === undefined) throw missingAutoSetting('cloudRunners.seat.maxSeconds')

    const askedBudget = args.resume !== undefined ? args.resume.leftUsd : (args.placement.model_budget_usd ?? seatSettings.modelBudgetUsd)
    if (askedBudget <= 0) throw new Error('This cloud seat has no remaining model budget, so nothing was started.')
    if (askedBudget > seatSettings.modelBudgetUsd) {
      throw new Error(`Requested model budget $${askedBudget.toFixed(2)} exceeds your cloudRunners.seat.modelBudgetUsd limit of $${seatSettings.modelBudgetUsd.toFixed(2)}, so nothing was started.`)
    }
    modelBudgetUsd = askedBudget

    const askedCalls = args.resume !== undefined ? args.resume.leftCalls : (args.placement.max_calls ?? seatSettings.maxCalls)
    if (askedCalls < 1) throw new Error('This cloud seat has no remaining model calls, so nothing was started.')
    if (askedCalls > seatSettings.maxCalls) {
      throw new Error(`Requested max calls ${askedCalls} exceeds your cloudRunners.seat.maxCalls limit of ${seatSettings.maxCalls}, so nothing was started.`)
    }
    maxCalls = askedCalls

    const askedSeconds = args.placement.max_seconds ?? seatSettings.maxSeconds
    if (askedSeconds > seatSettings.maxSeconds) {
      throw new Error(`Requested max seconds ${askedSeconds} exceeds your cloudRunners.seat.maxSeconds limit of ${seatSettings.maxSeconds}, so nothing was started.`)
    }
    maxSeconds = askedSeconds

    if (target === 'modal' || target.startsWith('modal:')) {
      if (seatSettings.capUsd === undefined) throw missingAutoSetting('cloudRunners.seat.capUsd')
      const askedCap = args.placement.cap_usd ?? seatSettings.capUsd
      if (askedCap > seatSettings.capUsd) {
        throw new Error(`Requested compute cap $${askedCap.toFixed(2)} exceeds your cloudRunners.seat.capUsd limit of $${seatSettings.capUsd.toFixed(2)}, so nothing was started.`)
      }
      capUsd = askedCap
    }
  } else {
    modelBudgetUsd = args.resume !== undefined ? args.resume.leftUsd : (args.placement.model_budget_usd ?? DEFAULT_ASK_MODEL_BUDGET_USD)
    if (modelBudgetUsd <= 0) throw new Error('This cloud seat has no remaining model budget, so nothing was started.')
    maxCalls = args.resume !== undefined ? args.resume.leftCalls : (args.placement.max_calls ?? DEFAULT_ASK_MAX_CALLS)
    if (maxCalls < 1) throw new Error('This cloud seat has no remaining model calls, so nothing was started.')
    maxSeconds = args.placement.max_seconds ?? DEFAULT_ASK_MAX_SECONDS
    capUsd = args.placement.cap_usd
  }

  if (modelPricingBasis(args.model) === 'unpriced' && args.placement.max_calls === undefined && seatSettings?.maxCalls === undefined) {
    throw new Error(`Give max_calls for ${args.model}: Mercury has no price for this model, so a dollar budget cannot limit it.`)
  }
  const modelRefusal = await modelRefusalBeforeAnyRequest(args.model)
  if (modelRefusal) throw new Error(modelRefusal)

  const spec = runnerSpec(target, {
    ...(capUsd === undefined ? {} : { capUsd }),
    maxMs: maxSeconds * 1000,
    ...(args.placement.cache_volume === undefined ? {} : { cacheVolume: args.placement.cache_volume }),
  })

  const repo = await checked('git', ['rev-parse', '--show-toplevel'], { cwd: args.cwd, signal: args.signal })
  if (spec.vendor === 'box') savedRunnerBox(spec.name)
  let preparedVast: VastRentOptions['prepared']
  if (spec.vendor === 'vast') preparedVast = await prepareVastRental(spec, args.signal)

  if (mode === 'ask') {
    const card = buildCloudSeatCard({
      seat: args.seatName,
      target,
      vendor: spec.vendor,
      model: args.model,
      task: args.task,
      modelBudgetUsd,
      maxCalls,
      maxSeconds,
      ...(capUsd === undefined ? {} : { capUsd }),
      ...(preparedVast === undefined ? {} : { ratePerHourUsd: preparedVast.facts.ratePerHourUsd, estimatedComputeUsd: preparedVast.facts.estimatedComputeUsd }),
      ...(args.resume === undefined ? {} : { resume: { lastRef: args.resume.lastRef, leftUsd: args.resume.leftUsd, ...(args.resume.lost ? { lost: true } : {}) } }),
    })
    const asked = await askOperatorForCloudSeat(String(getSessionId()), card, args.signal)
    if (asked.outcome !== 'approved') throw new Error(asked.reason)
  }

  return {
    target,
    vendor: spec.vendor,
    modelBudgetUsd,
    maxCalls,
    maxSeconds,
    ...(capUsd === undefined ? {} : { capUsd }),
    ...(args.placement.cache_volume === undefined ? {} : { cacheVolume: args.placement.cache_volume }),
    repo,
    spec,
    preparedVast,
  }
}

function clipAdvisoryText(text: string, maxChars: number): string {
  const flat = stripTerminalControls(text).replace(/\s+/g, ' ').trim()
  const chars = Array.from(flat)
  return chars.length <= maxChars ? flat : `${chars.slice(0, maxChars - 1).join('')}…`
}

function capAdvisoryList(items: readonly string[], limit: number): string {
  const shown = items.slice(0, limit).join(', ')
  return items.length > limit ? `${shown} (+${items.length - limit} more)` : shown
}

function advisoryLines(source: PulledAdvisories): string[] {
  const out: string[] = []
  if (source.steers?.length) out.push(`Steers (settings/hooks/instructions): ${capAdvisoryList(source.steers.map(p => clipAdvisoryText(p, MAX_ADVISORY_PATH_CHARS)), MAX_ADVISORY_PATHS)}`)
  if (source.links?.length) out.push(`Symlinks/gitlinks: ${capAdvisoryList(source.links.map(l => `${clipAdvisoryText(l.path, MAX_ADVISORY_PATH_CHARS)} -> ${clipAdvisoryText(l.target, MAX_ADVISORY_PATH_CHARS)} (${l.kind})`), MAX_ADVISORY_PATHS)}`)
  if (source.collides?.length) out.push(`Case-colliding paths: ${capAdvisoryList(source.collides.map(([a, b]) => `${clipAdvisoryText(a, MAX_ADVISORY_PATH_CHARS)} / ${clipAdvisoryText(b, MAX_ADVISORY_PATH_CHARS)}`), MAX_ADVISORY_PATHS)}`)
  if (source.controlChars?.length) out.push(`Control chars in names: ${capAdvisoryList(source.controlChars.map(p => clipAdvisoryText(p, MAX_ADVISORY_PATH_CHARS)), MAX_ADVISORY_PATHS)}`)
  if (source.uninspected) out.push(`Uninspected: ${clipAdvisoryText(source.uninspected, MAX_ADVISORY_PATH_CHARS)}`)
  return out
}

function formatCommitSummary(log: readonly PulledCommit[] | undefined): string {
  if (!log?.length) return ''
  const shown = log.slice(0, MAX_COMMIT_LINES).map(c => `- ${c.id.slice(0, 10)} ${clipAdvisoryText(proseForCaller(c.subject), MAX_COMMIT_SUBJECT_CHARS)}`)
  if (log.length > MAX_COMMIT_LINES) shown.push(`… and ${log.length - MAX_COMMIT_LINES} more commit(s)`)
  return shown.join('\n')
}

function extractOutcomeText(row: Record<string, unknown>): string | undefined {
  if (row.type === 'outcome' && typeof row.result === 'string' && row.result.trim() !== '') return row.result
  if (row.type === 'text' && typeof row.text === 'string' && row.text.trim() !== '') return row.text
  return undefined
}

async function startCloudSeatRun(args: {
  agentId: AgentId
  seatName: string
  team?: string
  description: string
  taskPrompt: string
  model: string
  admitted: AdmittedCloudLaunch
  context: ToolUseContext
  toolUseId?: string
  runInBackground: boolean
  releaseReservation?: () => void
}): Promise<{ data: CrewmateToolOutput }> {
  const { agentId, seatName, team, description, taskPrompt, model, admitted, context, toolUseId, runInBackground, releaseReservation } = args
  const rootSetAppState = context.setAppStateForTasks ?? context.setAppState
  const startTime = Date.now()
  const seatController = new AbortController()
  const capability = randomBytes(32).toString('hex')

  sealProjectSettings(admitted.repo)
  let lease: RunnerLease | undefined
  let door: CloudDoor | undefined
  let relay: Awaited<ReturnType<typeof startModelRelay>> | undefined
  const scratch = mkdtempSync(join(tmpdir(), 'cloud-seat-launch-'))
  let writer: ReturnType<typeof runnerEventWriter> | undefined

  const isLeaseRunning = (id: string): boolean => {
    try {
      const rec = readRunnerRecord(id)
      return rec.status === 'running' && rec.reason !== 'operator'
    } catch {
      return false
    }
  }

  const tracker = createProgressTracker()
  let lastUsage: ApiUsage | undefined
  let pulledHead = ''
  let pulledRef: string | undefined
  let pulledCommits = 0
  let pulledAdvisories: PulledAdvisories = {}
  let pulledLog: readonly PulledCommit[] | undefined

  try {
    lease = await openRunnerLease(admitted.spec, hostRunner, seatController.signal, {
      prepared: admitted.preparedVast,
      targetLabel: admitted.target,
    })
    writer = runnerEventWriter(lease.id)
    const writeEvent = (row: object): void => {
      writer?.append(JSON.stringify({ runner: lease!.id, ...row }))
    }
    writeEvent({
      type: 'lease',
      vendor: lease.vendor,
      ...(lease.vendor === 'box' ? {} : { pricePerHour: lease.pricePerHour }),
      expiresAt: lease.expiresAt,
      seat: seatName,
    })

    const leaseId = lease.id
    door = openSwarmCloudDoor({
      agent: agentId,
      name: seatName,
      ...(team === undefined ? {} : { team }),
      lease: leaseId,
      target: admitted.target,
      live: () => isLeaseRunning(leaseId),
    })

    const captainSeat = team === undefined ? undefined : swarmStore(false)?.captain(team)
    relay = await startModelRelay(
      {
        lease: leaseId,
        capability,
        models: [model],
        maxUsd: admitted.modelBudgetUsd,
        maxCalls: admitted.maxCalls,
        maxInFlight: CLOUD_SEAT_CALLS_IN_FLIGHT,
        seatAgentId: agentId,
        boardDoor: door,
        running: () => isLeaseRunning(leaseId),
      },
      callModelForRunner,
      { calls: 0, spentUsd: 0 },
      {
        usage: report => {
          foldCrewmateUsage(tracker.ledger, report)
          lastUsage = report.reply
          publishProgress()
        },
        waiting: state => {
          setCrewmateWaitLine(agentId, `a model call waits for room in the $${admitted.modelBudgetUsd.toFixed(2)} budget (${state.calls} waiting)`, rootSetAppState)
        },
      },
    )

    const { worktree, commit } = await syncCommit(lease, { repo: admitted.repo, commit: 'HEAD' }, lease.signal)
    pulledHead = commit
    const payload = await stageRunnerPayload(lease.target, lease.signal, {
      cacheRoot: admitted.spec.vendor === 'modal' && admitted.cacheVolume ? '/mercury-cache/mercury-runner' : undefined,
    })
    writeEvent({ type: 'staged', commit, uploaded: payload.uploaded, uploadedBytes: payload.uploadedBytes })

    const briefHeader = remoteCloudSeatBrief({
      name: seatName,
      ...(team === undefined ? {} : { team }),
      ...(captainSeat === undefined ? {} : { captain: captainSeat.name }),
    })
    const capabilityFile = join(scratch, 'capability')
    const promptFile = join(scratch, 'prompt')
    writeFileSync(capabilityFile, capability + '\n', { mode: 0o600 })
    writeFileSync(promptFile, `${briefHeader}\n\n${taskPrompt}`, { mode: 0o600 })

    const place: RunnerPlace = { id: leaseId, target: { ...lease.target, strictHostKey: true }, workdir: lease.workdir, worktree }
    await launchRunner(place, {
      node: payload.node,
      ...(payload.libraries === undefined ? {} : { libraries: payload.libraries }),
      entry: payload.entry,
      model,
      seconds: Math.max(1, Math.ceil((Date.parse(lease.expiresAt) - Date.now()) / 1000)),
      capabilityFile,
      promptFile,
      seat: {
        name: seatName,
        ...(team === undefined ? {} : { team }),
        ...(captainSeat === undefined ? {} : { captain: captainSeat.name }),
      },
      ...(codeModeOfSession() ? { codeMode: true as const } : {}),
    }, lease.signal)
    rmSync(capabilityFile, { force: true })
    rmSync(scratch, { recursive: true, force: true })

    writeEvent({ type: 'started', models: [model], modelBudgetUsd: admitted.modelBudgetUsd, maxCalls: admitted.maxCalls, ref: pullBackRef(leaseId), seat: seatName })

    const activeDoor = door
    const activeLease = lease
    const activeRelay = relay

    const registered = registerAsyncCrewmate({
      agentId,
      description: `${seatName} · ${admitted.target} · ${description}`,
      prompt: taskPrompt,
      selectedAgent: { agentType: 'mercury-crew', whenToUse: 'Cloud seat', source: 'built-in', baseDir: 'built-in', getSystemPrompt: () => '' },
      setAppState: rootSetAppState,
      toolUseId,
      model,
      startTime,
    })
    const taskController = registered.abortController
    function publishProgress(): void {
      updateCrewmateProgress(agentId, getProgressUpdate(tracker), rootSetAppState, taskController)
    }
    let stopping: Promise<void> | undefined
    const stopAndRelease = (): Promise<void> => {
      if (stopping !== undefined) return stopping
      activeDoor.close()
      try { markRunnerStopping(leaseId, 'operator') } catch (error) { passedOver(error) }
      if (!seatController.signal.aborted) seatController.abort()
      stopping = (async () => {
        await activeRelay.close().catch(passedOver)
        await activeLease.release('operator').catch(passedOver)
      })()
      return stopping
    }
    const unregisterStopHook = registerCrewmateStopHook(agentId, stopAndRelease)
    taskController?.signal.addEventListener('abort', () => { void stopAndRelease() }, { once: true })
    seatController.signal.addEventListener('abort', () => { void stopAndRelease() }, { once: true })
    registerCrewmateName(seatName, agentId, rootSetAppState)
    releaseReservation?.()
    let offset = 0
    let lastAssistantText = ''
    let exitCode = 1
    let lostError: RunnerLost | undefined

    const source = { target: place.target, worktree, base: commit }
    const pullOnce = async (): Promise<void> => {
      const got = await pullBack(source, admitted.repo, leaseId, pulledHead, seatController.signal)
      if (got === null) return
      pulledHead = got.head
      pulledRef = got.ref
      pulledCommits = got.commits
      pulledLog = got.log
      pulledAdvisories = {
        ...(got.steers?.length ? { steers: got.steers } : {}),
        ...(got.links?.length ? { links: got.links } : {}),
        ...(got.collides?.length ? { collides: got.collides } : {}),
        ...(got.controlChars?.length ? { controlChars: got.controlChars } : {}),
        ...(got.uninspected ? { uninspected: got.uninspected } : {}),
      }
      writeEvent({ type: 'commits', ref: got.ref, head: got.head, commits: got.commits })
    }

    const executeFollow = async (): Promise<{ status: 'completed' | 'failed' | 'killed'; report: string; error?: string }> => {
      let pulling: Promise<void> | undefined
      let again = false
      const triggerPull = (): void => {
        if (pulling !== undefined) { again = true; return }
        pulling = (async () => {
          do {
            again = false
            await pullOnce().catch(passedOver)
          } while (again)
          pulling = undefined
        })()
      }

      const committing = new Set<string>()
      try {
        exitCode = await activeLease.active(async () => {
          const code = await followRunner(place, activeRelay.door, {
            offset: () => offset,
            active: () => !seatController.signal.aborted && isLeaseRunning(leaseId),
            waiting: (words, waitMs) => {
              writeEvent({ type: 'reconnecting', words, waitMs })
              setCrewmateWaitLine(agentId, `no answer from ${admitted.target} · trying again`, rootSetAppState)
            },
            rows: (lines, bytes) => {
              offset += bytes
              for (const line of lines) {
                let row: Record<string, unknown>
                try { row = JSON.parse(line) as Record<string, unknown> } catch { continue }
                writeEvent({ type: 'agent', row })
                const callId = typeof row.call_id === 'string' ? row.call_id : ''
                if (row.type === 'tool_call') {
                  tracker.toolUseCount += 1
                  publishProgress()
                  if (row.tool === 'Bash' || row.tool === 'Git') committing.add(callId)
                }
                if ((row.type === 'tool_result' && committing.delete(callId)) || row.type === 'outcome') triggerPull()
                const extracted = extractOutcomeText(row)
                if (extracted !== undefined) lastAssistantText = extracted
              }
            },
          }, seatController.signal)
          await pulling
          await pullOnce().catch(passedOver)
          return code
        })
      } catch (error) {
        if (error instanceof RunnerLost) {
          lostError = error
        } else if (!seatController.signal.aborted) {
          lastAssistantText = lastAssistantText || errorMessage(error)
        }
      } finally {
        unregisterStopHook()
        activeDoor.close()
        await activeRelay.close().catch(passedOver)
        if (lostError !== undefined) {
          activeLease.detach()
        } else {
          const reason = seatController.signal.aborted ? 'operator' : exitCode === 0 ? 'completed' : 'failed'
          await activeLease.release(reason).catch(passedOver)
        }
        writer?.close()
      }

      const settledCalls = activeRelay.calls()
      const settledSpentUsd = activeRelay.spentUsd()
      const durationMs = Date.now() - startTime
      const { costUSD, unpricedTurns, totalTokens, toolUseCount } = getProgressUpdate(tracker)
      const usage = totalTokens > 0 ? { totalTokens, toolUses: toolUseCount, durationMs } : undefined
      const settlement = {
        settleFrame: !runInBackground,
        ...(usage !== undefined ? { usage: { tokens: totalTokens, toolUses: toolUseCount, durationMs } } : {}),
      }
      const price = costUSD !== undefined || unpricedTurns !== undefined ? formatSessionCost(costUSD ?? 0, unpricedTurns ?? 0) : 'spend not reported'
      const budget = settledSpentUsd > (costUSD ?? 0) ? ` · model budget used ~${formatSessionCost(settledSpentUsd, 0)}` : ''
      const rental = activeLease.vendor === 'box' ? '' : ` · machine rental at $${activeLease.pricePerHour.toFixed(4)}/hr`
      const costLine = `${admitted.target} · ${formatDuration(durationMs)} · ${settledCalls} model calls, ${price}${budget} of $${admitted.modelBudgetUsd.toFixed(2)}${rental}`
      cloudSeatRecords.set(agentId, {
        agentId,
        name: seatName,
        ...(team === undefined ? {} : { team }),
        target: admitted.target,
        model,
        description,
        cwd: admitted.repo,
        remainingBudgetUsd: Math.max(0, Number((admitted.modelBudgetUsd - settledSpentUsd).toFixed(4))),
        remainingCalls: Math.max(0, admitted.maxCalls - settledCalls),
        maxSeconds: admitted.maxSeconds,
        ...(admitted.capUsd === undefined ? {} : { capUsd: admitted.capUsd }),
        ...(admitted.cacheVolume === undefined ? {} : { cacheVolume: admitted.cacheVolume }),
        ...(pulledRef === undefined ? {} : { lastRef: pulledRef }),
        ...(pulledHead ? { lastHead: pulledHead } : {}),
        commits: pulledCommits,
        ...(lostError === undefined ? {} : { lost: true }),
      })

      const refLine = pulledRef !== undefined
        ? `${pulledCommits} commit(s) at ${pulledRef}${pulledHead ? ` (${pulledHead.slice(0, 10)})` : ''} — read before merging.`
        : 'No commits were produced on the runner.'
      const advisories = advisoryLines(pulledAdvisories)
      const commitSummary = formatCommitSummary(pulledLog)

      if (seatController.signal.aborted) {
        const report = [
          `Cloud seat ${seatName} on ${admitted.target} was stopped.`,
          costLine,
          refLine,
        ].join('\n')
        killAsyncCrewmate(agentId, rootSetAppState, 'stopped', taskController)
        if (runInBackground) {
          enqueueCrewmateNotification({
            taskId: agentId,
            description: `${seatName} · ${admitted.target}`,
            status: 'killed',
            stopReason: 'stopped',
            finalMessage: report,
            usage,
            setAppState: rootSetAppState,
            toolUseId,
            controller: taskController,
          })
        }
        return { status: 'killed', report, error: 'stopped' }
      }

      if (lostError !== undefined) {
        const lostMsg = [
          `The machine of ${seatName} (${admitted.target}) was lost: ${lostError.message}.`,
          pulledRef !== undefined
            ? `Last fetched commit is at ${pulledRef}. Uncommitted work on the machine is lost.`
            : 'No commits were fetched before the loss. Uncommitted work on the machine is lost.',
          costLine,
        ].join('\n')
        failCrewmateTask(agentId, lostMsg, rootSetAppState, taskController, settlement)
        if (runInBackground) {
          enqueueCrewmateNotification({
            taskId: agentId,
            description: `${seatName} · ${admitted.target}`,
            status: 'failed',
            error: lostError.message,
            usage,
            finalMessage: lostMsg,
            setAppState: rootSetAppState,
            toolUseId,
            controller: taskController,
          })
        }
        return { status: 'failed', report: lostMsg, error: lostError.message }
      }

      const safeBody = lastAssistantText ? proseForCaller(lastAssistantText.replace(CLOUD_RESULT_CONTROLS, '')) : ''
      const report = [
        ...(safeBody ? [safeBody] : []),
        costLine,
        refLine,
        ...(commitSummary ? [commitSummary] : []),
        ...(advisories.length ? advisories : []),
      ].join('\n')

      if (exitCode === 0) {
        completeCrewmateTask({ agentId, status: 'completed', content: [{ type: 'text', text: report }] }, rootSetAppState, taskController, settlement)
        if (runInBackground) {
          enqueueCrewmateNotification({
            taskId: agentId,
            description: `${seatName} · ${admitted.target}`,
            status: 'completed',
            usage,
            finalMessage: report,
            setAppState: rootSetAppState,
            toolUseId,
            controller: taskController,
          })
        }
        return { status: 'completed', report }
      }

      const failWords = `Cloud seat ${seatName} exited with code ${exitCode}.`
      failCrewmateTask(agentId, failWords, rootSetAppState, taskController, settlement)
      if (runInBackground) {
        enqueueCrewmateNotification({
          taskId: agentId,
          description: `${seatName} · ${admitted.target}`,
          status: 'failed',
          error: failWords,
          usage,
          finalMessage: report,
          setAppState: rootSetAppState,
          toolUseId,
          controller: taskController,
        })
      }
      return { status: 'failed', report, error: failWords }
    }

    const runningPromise = executeFollow()
    const settledPromise = runningPromise.then(() => undefined, () => undefined)
    activeCloudSeats.set(agentId, { stop: () => { seatController.abort() }, done: settledPromise })
    void settledPromise.finally(() => {
      if (activeCloudSeats.get(agentId)?.done === settledPromise) activeCloudSeats.delete(agentId)
    })

    if (runInBackground) {
      void runningPromise.catch(passedOver)
      return {
        data: {
          isAsync: true,
          status: 'async_launched',
          agentId,
          agentName: seatName,
          description: `${seatName} · ${admitted.target} · ${description}`,
          prompt: taskPrompt,
          outputFile: getTaskOutputPath(agentId),
        },
      }
    }

    const finished = await runningPromise
    const { totalTokens, toolUseCount, costUSD, unpricedTurns } = getProgressUpdate(tracker)
    const receipt = {
      agentId,
      agentName: seatName,
      content: [{ type: 'text' as const, text: finished.report }],
      totalDurationMs: Date.now() - startTime,
      totalToolUseCount: toolUseCount,
      ...(totalTokens > 0 ? { totalTokens } : {}),
      ...(lastUsage !== undefined && tracker.ledger.contextTokens > 0 ? { usage: lastUsage } : {}),
      ...(costUSD === undefined ? {} : { costUSD }),
      ...(unpricedTurns === undefined ? {} : { unpricedTurns }),
      prompt: taskPrompt,
    }
    return finished.status === 'completed'
      ? { data: { ...receipt, status: 'completed' } }
      : { data: { ...receipt, status: 'failed', error: finished.error ?? 'Cloud seat did not complete.' } }
  } catch (error) {
    rmSync(scratch, { recursive: true, force: true })
    door?.close()
    await relay?.close().catch(passedOver)
    if (lease !== undefined) await lease.release('failed').catch(passedOver)
    writer?.close()
    releaseReservation?.()
    throw error
  }
}

export async function launchCloudCrewmate(args: {
  agentId: AgentId
  input: CrewmateToolInput & { readonly cloud: CloudPlacementInput }
  model: string
  cwd: string
  context: ToolUseContext
  toolUseId?: string
}): Promise<{ data: CrewmateToolOutput }> {
  const { agentId, input, model, cwd, context, toolUseId } = args
  if (input.captain === true) throw new Error('A cloud seat cannot be appointed captain.')
  const seatName = (input.name ?? input.description).trim()
  if (!seatName) throw new Error('A cloud seat needs a name.')

  const releaseReservation = reserveSwarmLaunch(
    agentId,
    { name: seatName, description: input.description, team: input.team, captain: false, cloud: true },
    context.agentId ?? 'main',
  )
  try {
    const admitted = await admitCloudLaunch({
      placement: input.cloud,
      seatName,
      model,
      task: input.prompt,
      cwd,
      signal: context.abortController.signal,
    })
    return await startCloudSeatRun({
      agentId,
      seatName,
      ...(input.team === undefined ? {} : { team: input.team }),
      description: input.description,
      taskPrompt: input.prompt,
      model,
      admitted,
      context,
      toolUseId,
      runInBackground: input.run_in_background !== false,
      releaseReservation,
    })
  } catch (error) {
    releaseReservation()
    throw error
  }
}

export async function resumeCloudCrewmate(args: {
  record: CloudSeatRecord
  message: string
  context: ToolUseContext
  toolUseId?: string
}): Promise<{ outputFile: string; note?: string }> {
  const { record, message, context, toolUseId } = args
  const admitted = await admitCloudLaunch({
    placement: {
      target: record.target,
      model_budget_usd: record.remainingBudgetUsd,
      max_calls: record.remainingCalls,
      max_seconds: record.maxSeconds,
      ...(record.capUsd === undefined ? {} : { cap_usd: record.capUsd }),
      ...(record.cacheVolume === undefined ? {} : { cache_volume: record.cacheVolume }),
    },
    seatName: record.name,
    model: record.model,
    task: message,
    cwd: record.cwd,
    signal: context.abortController.signal,
    resume: {
      lastRef: record.lastRef,
      leftUsd: record.remainingBudgetUsd,
      leftCalls: record.remainingCalls,
      ...(record.lost ? { lost: true } : {}),
    },
  })
  await startCloudSeatRun({
    agentId: record.agentId,
    seatName: record.name,
    ...(record.team === undefined ? {} : { team: record.team }),
    description: record.description,
    taskPrompt: message,
    model: record.model,
    admitted,
    context,
    toolUseId,
    runInBackground: true,
  })
  return { outputFile: getTaskOutputPath(record.agentId) }
}

export async function interruptCloudCrewmate(args: {
  agentId: string
  message: string
  context: ToolUseContext
  toolUseId?: string
}): Promise<{ outputFile: string; note?: string }> {
  const running = activeCloudSeats.get(args.agentId)
  if (running !== undefined) {
    running.stop()
    await running.done
  }
  const record = cloudSeatRecords.get(args.agentId)
  if (record === undefined) {
    throw new Error('This cloud seat stopped before its state was recorded; launch a new cloud crewmate if the work is still wanted.')
  }
  return resumeCloudCrewmate({ record, message: args.message, context: args.context, toolUseId: args.toolUseId })
}
