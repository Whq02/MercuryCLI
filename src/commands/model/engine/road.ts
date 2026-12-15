import { flagEnv, flagPair } from '../../../platform/substrate/flagRegistry.js'
import { hasFocusedSession } from '../../../engine/connector/focusedConnector.js'
import { ggufServerRoots } from '../../../models/local-setup/ggufServers.js'
import { pickLocalModel } from '../../../models/local-setup/setupChoose.js'
import type { SessionModelSetter } from '../../../models/local-setup/setupTypes.js'
import { DEFAULT_LOCAL_PROBE_TARGETS, cachedLocalModels, refreshLocalDiscovery } from '../../../models/roads/local/localDiscovery.js'
import type { EngineModelRow, EnginePullProgress, EngineServed } from '../../../models/local-engine/contracts.js'
import { findLocalEngine } from '../../../models/local-engine/engine.js'
import { installLlamaCpp, type LlamaCppInstallPlan } from '../../../models/local-engine/install.js'
import { EnginePullError, pullCheckpoint, pullPace, stopEnginePull } from '../../../models/local-engine/pull.js'
import { EngineStartError, readServedRecord, startEngine, stopEngine } from '../../../models/local-engine/serve.js'
import { ENGINE_WORDS } from '../../../models/local-engine/server/identity.js'
import { mintImmediateReceipt } from '../../../models/facts/seatReceipts.js'
import type { EngineAct } from '../../../screen/local-engine/engineRows.js'
import { FEED, pullActOf, servedAddress, type EngineFacts, type EngineRoadAct } from './facts.js'
import { passedOverAs } from '../../../platform/errors/passedOver.js'
import { hostEnv } from '../../../platform/environment/hostEnv.js'

type RoadIo = {
  setAppState?: SessionModelSetter
}

type Listener = () => void

const state: { acts: Record<string, EngineRoadAct>; notice?: string; version: number } = { acts: {}, version: 0 }
const listeners = new Set<Listener>()
const abortable = new Map<string, AbortController>()

function bump(): void {
  state.version += 1
  for (const listener of [...listeners]) listener()
}

export function subscribeEngineRoad(listener: Listener): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

export function engineRoadVersion(): number {
  return state.version
}

export function engineRoadActs(): Readonly<Record<string, EngineRoadAct>> {
  return { ...state.acts }
}

export function engineRoadNotice(): string | undefined {
  return state.notice
}

function setAct(key: string, act: EngineRoadAct | undefined): void {
  if (act === undefined) delete state.acts[key]
  else state.acts[key] = act
  bump()
}

function setNotice(notice: string | undefined): void {
  if (notice === undefined) delete state.notice
  else state.notice = notice
  bump()
}

function discoveryEnvFor(root: string): NodeJS.ProcessEnv {
  const env = hostEnv()
  if (cachedLocalModels().some(record => record.baseUrl === `${root}/v1`)) return env
  const pinned = flagEnv('MERCURY_LOCAL_PROBE_TARGETS', env)?.trim()
  const defaults = pinned === undefined || pinned === '' ? [...DEFAULT_LOCAL_PROBE_TARGETS.map(target => `${target.kind}=${target.root}`), ...ggufServerRoots().map(target => `llamacpp=${target}`)] : pinned.toLowerCase() === 'none' ? [] : pinned.split(',')
  if (defaults.some(entry => entry.trim().endsWith(`=${root}`))) return env
  return { ...env, ...flagPair('MERCURY_LOCAL_PROBE_TARGETS', [...defaults, `mercury=${root}`].join(',')) }
}

function warn(text: string): void {
  mintImmediateReceipt(text, 'warning')
}

type SwitchOutcome = { ok: boolean; switched: boolean; words: string }

async function switchToEngine(served: EngineServed, io: RoadIo): Promise<SwitchOutcome> {
  const root = `http://${servedAddress(served.port)}`
  const noSession = !hasFocusedSession()
  const result = await pickLocalModel(served.name, { root, server: 'mercury', env: discoveryEnvFor(root), ...(!noSession && io.setAppState !== undefined ? { setAppState: io.setAppState } : {}) })
  if (noSession && result.ok) {
    return { ok: true, switched: false, words: `${result.model} is your default model${result.saved} · New Session starts on it` }
  }
  return { ok: result.ok, switched: result.settled === 'applied' || result.settled === 'queued' || result.settled === 'no-op', words: result.words }
}

const PULL_PACE_WINDOW_MS = 15_000

async function serveEngineRow(row: EngineModelRow, window: number, io: RoadIo): Promise<void> {
  const key = row.repo
  const running = state.acts[key]
  if (running !== undefined && (running.kind === 'pulling' || running.kind === 'starting')) return
  const controller = new AbortController()
  abortable.set(key, controller)
  try {
    if (row.state === 'not-pulled') {
      setAct(key, pullActOf(row.bytesOnDisk, row.downloadBytes))
      const readings: { at: number; bytes: number }[] = []
      const paced = (progress: EnginePullProgress): EngineRoadAct => {
        readings.push({ at: Date.now(), bytes: progress.bytes })
        while (readings.length > 2 && readings[readings.length - 1]!.at - readings[0]!.at > PULL_PACE_WINDOW_MS) readings.shift()
        return pullActOf(progress.bytes, progress.totalBytes, pullPace(readings, progress.totalBytes))
      }
      try {
        await pullCheckpoint(row.repo, progress => setAct(key, paced(progress)), { signal: controller.signal })
      } catch (error) {
        setAct(key, undefined)
        if (error instanceof EnginePullError && error.stopped) {
          setNotice('the download stopped · it resumes next time')
          return
        }
        warn(FEED.pullFailed(row.label, error instanceof Error ? error.message : String(error)))
        return
      }
      mintImmediateReceipt(FEED.pulled(row.label, row.downloadBytes ?? row.bytesOnDisk))
    }
    const name = row.shortName
    setAct(key, { kind: 'starting', name, port: 0, seconds: 0 })
    let served: EngineServed & { warnings: readonly string[] }
    try {
      served = await startEngine(
        { repo: row.repo, window, name, ...(row.port !== undefined ? { port: row.port } : {}), promptCacheGib: row.promptCacheGib },
        {
          signal: controller.signal,
          onPort: pick => setAct(key, { kind: 'starting', name, port: pick.port, seconds: 0 }),
          onLoading: seconds => {
            const act = state.acts[key]
            setAct(key, { kind: 'starting', name, port: act?.kind === 'starting' ? act.port : 0, seconds })
          },
        },
      )
    } catch (error) {
      await refreshLocalDiscovery({ force: true }).catch(passedOverAs(undefined))
      if (error instanceof EngineStartError && error.refusal !== null) {
        const refusal = error.refusal
        const before = state.acts[key]
        const port = before?.kind === 'starting' ? before.port : 0
        setAct(key, { kind: 'refused', window, refusal })
        if (refusal.kind === 'port' && refusal.port !== undefined) warn(FEED.portBusy(refusal.port))
        else if (refusal.kind === 'exited') warn(FEED.exited(name, port))
        else warn(FEED.refused(name, window, refusal))
        return
      }
      if (error instanceof EngineStartError && error.tight !== null) {
        setAct(key, { kind: 'tight', window, needBytes: error.tight.needBytes, freeBytes: error.tight.freeBytes, offers: error.tight.offers, ...(error.tight.window !== undefined ? { holds: error.tight.window } : {}) })
        warn(FEED.tight(error.tight.needBytes, error.tight.freeBytes, error.tight.offers, error.tight.window))
        return
      }
      setAct(key, undefined)
      setNotice(error instanceof Error ? error.message : String(error))
      return
    }
    setAct(key, undefined)
    const switched = await switchToEngine(served, io)
    const busy = readServedRecord()?.busy
    mintImmediateReceipt(busy !== undefined ? FEED.servesElsewhere(served.name, served.port, busy.port, served.window, switched.switched) : FEED.serves(served.name, served.window, served.port, switched.switched))
    const noticeParts = [...(switched.ok && switched.switched ? [] : [switched.words]), ...served.warnings]
    setNotice(noticeParts.length > 0 ? noticeParts.join(' · ') : undefined)
  } finally {
    abortable.delete(key)
  }
}

async function stopEngineRow(row: Pick<EngineModelRow, 'repo'>, served: readonly EngineServed[]): Promise<string> {
  const act = state.acts[row.repo]
  if (act?.kind === 'pulling') {
    abortable.get(row.repo)?.abort()
    stopEnginePull(row.repo)
    return 'stopping the download · it resumes next time'
  }
  if (act?.kind === 'starting') {
    abortable.get(row.repo)?.abort()
    return 'stopping the start'
  }
  const mine = served.find(candidate => candidate.repo === row.repo)
  if (mine === undefined) return 'nothing to stop · Mercury did not start it'
  setAct(row.repo, undefined)
  const { warnings, readError } = await stopEngine(mine.name)
  if (readError !== undefined) return `the record of what is already serving could not be read (${readError}) · nothing was stopped`
  await refreshLocalDiscovery({ force: true }).catch(passedOverAs(undefined))
  mintImmediateReceipt(FEED.stopped(mine.name))
  return warnings.length > 0 ? `stopped ${mine.name} · ${warnings.join(' · ')}` : `stopped ${mine.name}`
}

async function installLlamaCppThen(plan: LlamaCppInstallPlan): Promise<boolean> {
  setAct('install', { kind: 'installing' })
  const outcome = await installLlamaCpp(plan, line => setAct('install', { kind: 'installing', line }))
  setAct('install', undefined)
  if (!outcome.ok) {
    warn(`▲ llama.cpp did not install · ${outcome.line} · /model tries again`)
    return false
  }
  const engine = await findLocalEngine()
  if (!engine.llamacpp.found) {
    warn('▲ llama.cpp is not installed · /model installs it')
    return false
  }
  mintImmediateReceipt(`${engine.llamacpp.words} installed · ${ENGINE_WORDS}`)
  return true
}

export async function onEngineAct(act: EngineAct, read: (again?: boolean) => Promise<EngineFacts>, io: RoadIo = {}): Promise<void> {
  const facts = await read()
  switch (act.kind) {
    case 'install': {
      if (facts.install !== null && (await installLlamaCppThen(facts.install))) await read(true)
      return
    }
    case 'serve': {
      const row = facts.rows.find(candidate => candidate.repo === act.row.repo)
      if (row === undefined) return
      if (facts.install !== null) {
        const installed = await installLlamaCppThen(facts.install)
        await read(true)
        if (!installed) return
      }
      let stopTail: string | undefined
      const served = facts.served.find(candidate => candidate.repo === row.repo)
      if (row.state === 'serving' && served !== undefined) {
        const stopResult = await stopEngineRow(row, facts.served)
        if (stopResult.startsWith(`stopped ${served.name} · `)) stopTail = stopResult.slice(`stopped ${served.name} · `.length)
      }
      await serveEngineRow({ ...row, state: row.state === 'serving' ? 'on-disk' : row.state }, act.window, io)
      if (stopTail !== undefined) setNotice(state.notice !== undefined ? `${state.notice} · ${stopTail}` : stopTail)
      return
    }
    case 'stop':
      setNotice(await stopEngineRow(act.row, facts.served))
      return
  }
}
