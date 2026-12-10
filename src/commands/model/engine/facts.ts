import { statfsSync } from 'node:fs'
import { homedir } from 'node:os'
import { bytesWords } from '../../../models/hosting/bank.js'
import { gibWords, tokensWords } from '../../../models/local-server/localServerMemory.js'
import { freeMemoryGapWords } from '../../../models/local-fit/index.js'
import { localServerName } from '../../../models/roads/local/localCatalogue.js'
import { cachedLocalModels, type LocalModelRecord } from '../../../models/roads/local/localDiscovery.js'
import { isLoopbackUrl } from '../../../models/roads/privacyLevel.js'
import type { EngineModelRow, EngineServed } from '../../../models/local-engine/contracts.js'
import { engineMachineOf, findLocalEngine, type EngineIo, type LocalEngine } from '../../../models/local-engine/engine.js'
import type { EngineMachine } from '../../../models/local-engine/fit.js'
import { hfCacheRoot } from '../../../models/local-engine/hfCache.js'
import { llamaCppInstallPlan, type LlamaCppInstallPlan } from '../../../models/local-engine/install.js'
import { bestEngineFit, hfCacheWords, readEngineInventory, type EngineServedRow, type InventoryIo } from '../../../models/local-engine/inventory.js'
import { pullPercent, type PullPace } from '../../../models/local-engine/pull.js'
import type { EngineRefusal } from '../../../models/local-engine/refusal.js'
import { ENGINE_DEFAULT_PORT, ENGINE_HOST, defaultFreeMemory, engineHeldBytes, rememberedEnginePort, servedByEngine, type EngineAddress, type ServeIo } from '../../../models/local-engine/serve.js'
import { ENGINE_WORDS, type GraphicsDrivers } from '../../../models/local-engine/server/identity.js'
import { engineCheckpointOf } from '../../../models/local-engine/server/models.js'
import type { EnginePickerFacts, EngineRowAct } from '../../../screen/local-engine/engineRows.js'
import { passedOver } from '../../../platform/errors/passedOver.js'
import { hostEnv } from '../../../platform/environment/hostEnv.js'

export type EngineRoadAct =
  | { kind: 'installing'; line?: string }
  | { kind: 'pulling'; percent?: number; words: string }
  | { kind: 'starting'; name: string; port: number; seconds: number }
  | { kind: 'refused'; window: number; refusal: EngineRefusal }
  | { kind: 'tight'; window: number; needBytes: number; freeBytes: number; offers: readonly string[]; holds?: number }

export type EngineFacts = {
  platform: NodeJS.Platform
  engine: LocalEngine
  machine: EngineMachine
  install: LlamaCppInstallPlan | null
  rows: readonly EngineModelRow[]
  served: readonly EngineServed[]
  ownPorts: readonly number[]
  outsideAt: readonly EngineAddress[]
  acts: Readonly<Record<string, EngineRoadAct>>
  port: { next: number; busy?: { port: number; answersAs: string } }
  disk?: { freeBytes: number; cacheWords: string }
}

type FactsIo = EngineIo & Omit<InventoryIo, 'served'> & Pick<ServeIo, 'servedFile' | 'helperFile' | 'freeMemoryBytes'> & {
  served?: readonly EngineServed[]
  engine?: LocalEngine
  arch?: string
  drivers?: () => Promise<GraphicsDrivers>
  glibc?: () => Promise<string | undefined>
  localModels?: () => readonly LocalModelRecord[]
  diskFreeBytes?: (path: string) => number | undefined
}

function defaultDiskFree(path: string): number | undefined {
  try {
    const stats = statfsSync(path)
    return Number(stats.bavail) * Number(stats.bsize)
  } catch (error) {
    passedOver(error)
    return undefined
  }
}

function loopbackAddressOf(baseUrl: string): EngineAddress | undefined {
  if (!isLoopbackUrl(baseUrl)) return undefined
  try {
    const url = new URL(baseUrl)
    return { host: url.hostname.replace(/^\[|\]$/g, ''), port: Number(url.port || 80) }
  } catch (error) {
    passedOver(error)
    return undefined
  }
}

export function loopbackPortOf(baseUrl: string): number | undefined {
  return loopbackAddressOf(baseUrl)?.port
}

function helperServed(io: FactsIo): readonly EngineServed[] {
  try {
    return servedByEngine({ ...io, role: 'helper' })
  } catch (error) {
    passedOver(error)
    return []
  }
}

function servedOutside(records: readonly LocalModelRecord[], served: readonly EngineServed[], own: readonly number[]): Array<EngineServedRow & EngineAddress> {
  return records.flatMap(record => {
    const at = record.server === 'mercury' ? loopbackAddressOf(record.baseUrl) : undefined
    const point = engineCheckpointOf(record.id)
    const window = record.contextWindow?.tokens
    if (at === undefined || window === undefined || point === undefined || point.shortName !== record.id.toLowerCase() || own.includes(at.port) || served.some(row => row.repo === point.repo)) return []
    return [{ repo: point.repo, ...at, window, promptCacheGib: point.promptCacheGib }]
  })
}

export async function readEngineFacts(io: FactsIo = {}, acts: Readonly<Record<string, EngineRoadAct>> = {}): Promise<EngineFacts> {
  const platform = io.platform ?? process.platform
  const engine = io.engine ?? (await findLocalEngine(io))
  const served = io.served ?? servedByEngine(io)
  const free = io.machine !== undefined ? 0 : await (io.freeMemoryBytes?.() ?? defaultFreeMemory(platform))
  const machine = io.machine ?? { ...engineMachineOf(io, engine.llamacpp), ...(free > 0 ? { freeBytes: free + served.reduce((sum, row) => sum + engineHeldBytes(row, 'memory'), 0) } : {}) }
  const records = io.localModels?.() ?? cachedLocalModels()
  const own = [...served, ...helperServed(io)].map(row => row.port)
  const outside = servedOutside(records, served, own)
  const rows = readEngineInventory({ ...io, machine, served: [...served, ...outside] }).map(row => (outside.some(live => live.repo === row.repo) ? { ...row, outside: true as const } : row))
  const preferred = served[0]?.port ?? rememberedEnginePort(io) ?? ENGINE_DEFAULT_PORT
  const taken = served.length > 0 ? undefined : records.find(record => loopbackPortOf(record.baseUrl) === preferred)
  const root = io.cacheRoot ?? hfCacheRoot(io.env ?? hostEnv(), io.home ?? homedir())
  const freeBytes = (io.diskFreeBytes ?? defaultDiskFree)(root)
  return {
    platform,
    engine,
    machine,
    install: await llamaCppInstallPlan(engine, { platform, ...(io.arch !== undefined ? { arch: io.arch } : {}), ...(io.home !== undefined ? { home: io.home } : {}), ...(io.env !== undefined ? { env: io.env } : {}), ...(io.drivers !== undefined ? { drivers: io.drivers } : {}), ...(io.glibc !== undefined ? { glibc: io.glibc } : {}) }),
    rows,
    served,
    ownPorts: [...own, ...outside.map(row => row.port)],
    outsideAt: outside.map(({ host, port }) => ({ host, port })),
    acts,
    port: taken === undefined ? { next: preferred } : { next: preferred + 1, busy: { port: preferred, answersAs: localServerName(taken) } },
    ...(freeBytes !== undefined ? { disk: { freeBytes, cacheWords: hfCacheWords(root, io.home ?? homedir()) } } : {}),
  }
}

export function servedAddress(port: number): string {
  return `${ENGINE_HOST}:${port}`
}

function pullWords(bytes: number, totalBytes: number | undefined, pace: PullPace): string {
  const gb = (value: number): string => `${(value / 1e9).toFixed(1)} GB`
  return [
    totalBytes !== undefined ? `${gb(bytes)} of ${gb(totalBytes)}` : gb(bytes),
    ...(pace.bytesPerSecond !== undefined ? [`${Math.round(pace.bytesPerSecond / 1e6)} MB/s`] : []),
    ...(pace.secondsLeft !== undefined ? [pace.secondsLeft < 90 ? 'under 2 min' : `about ${Math.round(pace.secondsLeft / 60)} min`] : []),
  ].join(' · ')
}

export function pullActOf(bytes: number, totalBytes: number | undefined, pace: PullPace = {}): EngineRoadAct {
  const percent = pullPercent(bytes, totalBytes)
  return { kind: 'pulling', ...(percent !== undefined ? { percent } : {}), words: pullWords(bytes, totalBytes, pace) }
}

const holdsWords = (window: number | undefined): string[] => (window !== undefined ? [`${tokensWords(window)} starts with what is free`] : [])

const machineWords = (platform: NodeJS.Platform): string => (platform === 'darwin' ? 'this Mac' : 'this machine')

function tightWords(act: { needBytes: number; freeBytes: number; offers: readonly string[]; holds?: number }, platform: NodeJS.Platform): string {
  return [`${gibWords(act.needBytes)} needed · ${gibWords(act.freeBytes)} free on ${machineWords(platform)} · ${freeMemoryGapWords(act.needBytes, act.freeBytes)}`, ...holdsWords(act.holds), ...act.offers].join(' · ')
}

function refusedStripWords(refusal: EngineRefusal, row: EngineModelRow, window: number, usableGib: number): string {
  if (refusal.cacheGibAt !== undefined && refusal.leftGib !== undefined) return `${tokensWords(window)} takes ${refusal.cacheGibAt.toFixed(1)} GiB of cache · ${refusal.leftGib.toFixed(2)} GiB left`
  const rung = row.ladder.find(candidate => candidate.window === window)
  if (rung !== undefined && rung.fit.verdict !== 'fits') {
    const fitting = row.ladder.filter(candidate => candidate.fit.verdict === 'fits')
    const best = fitting[fitting.length - 1]
    return `${tokensWords(window)} needs ${gibWords(rung.fit.neededGib * 1024 ** 3)}, ${gibWords(usableGib * 1024 ** 3)} usable · ${best !== undefined ? `← ${tokensWords(best.window)} fits` : 'no window fits this machine'}`
  }
  return '←→ changes it'
}

function rowActOf(act: EngineRoadAct | undefined, row: EngineModelRow, facts: EngineFacts): EngineRowAct | undefined {
  if (act === undefined) return undefined
  switch (act.kind) {
    case 'pulling':
      return { phase: 'pulling', ...(act.percent !== undefined ? { percent: act.percent } : {}), words: act.words }
    case 'starting':
      return { phase: 'starting', seconds: act.seconds }
    case 'refused': {
      const window = act.refusal.nextWindow ?? act.window
      return { phase: 'refused', line: act.refusal.line, window, ...(window !== act.window ? { asked: act.window } : {}), strip: refusedStripWords(act.refusal, row, window, facts.machine.usableBytes / 1024 ** 3) }
    }
    case 'tight':
      return { phase: 'refused', line: tightWords(act, facts.platform), window: act.holds ?? act.window, ...(act.holds !== undefined ? { asked: act.window } : {}) }
    case 'installing':
      return undefined
  }
}

export function enginePickerFactsOf(facts: EngineFacts): EnginePickerFacts {
  const acts: Record<string, EngineRowAct> = {}
  for (const row of facts.rows) {
    const landed = facts.acts[row.repo]
    const act = rowActOf(row.outside === true && (landed?.kind === 'tight' || landed?.kind === 'refused') ? undefined : landed, row, facts)
    if (act !== undefined) acts[row.repo] = act
  }
  const installing = facts.acts.install
  const install: EnginePickerFacts['install'] =
    facts.install === null
      ? undefined
      : facts.install.kind === 'fetch'
        ? { commands: facts.install.commands, ...(facts.install.replaces !== undefined ? { replaces: facts.install.replaces } : {}), ...(installing?.kind === 'installing' ? { state: 'installing' as const, ...(installing.line !== undefined ? { progress: installing.line } : {}) } : {}) }
        : { state: 'unavailable', commands: [], needs: facts.install.needs }
  const best = bestEngineFit(facts.rows)
  return {
    rows: facts.rows.map(row => ({ ...row, port: row.port ?? facts.port.next, ...(facts.acts[row.repo]?.kind === 'starting' ? { state: 'loading' as const } : {}) })),
    ...(best !== null ? { best: best.repo } : {}),
    served: facts.served,
    acts,
    ...(install !== undefined ? { install } : {}),
    ...(facts.port.busy !== undefined ? { port: { port: facts.port.next, taken: facts.port.busy.port, by: facts.port.busy.answersAs } } : {}),
    ...(facts.disk !== undefined ? { disk: { into: facts.disk.cacheWords, freeBytes: facts.disk.freeBytes } } : {}),
    ...(facts.machine.freeBytes !== undefined ? { free: { bytes: facts.machine.freeBytes, on: machineWords(facts.platform) } } : {}),
    engineWords: facts.engine.llamacpp.words,
  }
}

export const FEED = {
  serves: (name: string, window: number, port: number, switched = true): string => `${ENGINE_WORDS} serves ${name} · ${tokensWords(window)} on ${servedAddress(port)} · ${switched ? "this session's model" : 'your default model'}`,
  servesElsewhere: (name: string, port: number, busy: number, window: number, switched = true): string => `${ENGINE_WORDS} serves ${name} on ${servedAddress(port)} · ${busy} was in use · ${tokensWords(window)}${switched ? '' : ' · your default model'}`,
  pulled: (label: string, bytes: number): string => `${ENGINE_WORDS} pulled ${label} · ${bytesWords(bytes)} · sha256 verified · starting it`,
  stopped: (name: string): string => `◌ ${ENGINE_WORDS} stopped ${name} · /model serves it again`,
  refused: (name: string, window: number, refusal: EngineRefusal): string => {
    const numbers = refusal.needGib !== undefined && refusal.leftGib !== undefined ? ` (needs ${refusal.needGib.toFixed(1)} GiB, ${refusal.leftGib.toFixed(1)} GiB left)` : ''
    return `▲ ${ENGINE_WORDS} refused ${name} at ${tokensWords(window)}${numbers} · /model`
  },
  portBusy: (port: number): string => `▲ ${ENGINE_WORDS} could not listen on ${servedAddress(port)} · /model takes the next free port`,
  exited: (name: string, port: number): string => `▲ ${ENGINE_WORDS} exited · ${name} on ${servedAddress(port)} · /model starts it again`,
  pullFailed: (label: string, line: string): string => `▲ ${ENGINE_WORDS} could not pull ${label} · ${line} · /model tries again`,
  tight: (need: number, free: number, offers: readonly string[], holds?: number): string => [`▲ ${ENGINE_WORDS} needs ${gibWords(need)} · ${gibWords(free)} free`, ...holdsWords(holds), ...offers].join(' · '),
} as const
