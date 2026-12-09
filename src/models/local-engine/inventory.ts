import { homedir } from 'node:os'
import type { EngineModelRow, EngineServed } from './contracts.js'
import type { EngineIo } from './engine.js'
import { chosenEngineWindow, engineLadder, reachesAgentFloor, readEngineMachine, type EngineMachine } from './fit.js'
import { ggufOnDisk, hfCacheRoot } from './hfCache.js'
import { rememberedEngineWindow } from './remembered.js'
import { servedByEngine } from './serve.js'
import { ENGINE_CHECKPOINTS, QWEN_2B_GGUF, type EngineCheckpoint } from './server/models.js'
import { hostEnv } from '../../platform/environment/hostEnv.js'

export type EngineServedRow = Pick<EngineServed, 'repo' | 'window' | 'port' | 'promptCacheGib'> & { host?: string }

export type InventoryIo = EngineIo & {
  cacheRoot?: string
  machine?: EngineMachine
  served?: readonly EngineServedRow[]
  lastWindow?: (repo: string) => number | undefined
}

export function hfCacheWords(root: string, home: string = homedir()): string {
  return root.startsWith(home) ? `~${root.slice(home.length)}` : root
}

function rowOfCheckpoint(point: EngineCheckpoint, machine: EngineMachine, disk: { complete: boolean; bytes: number }, served: EngineServedRow | undefined, lastWindow: number | undefined): EngineModelRow {
  const ladder = engineLadder(point, machine)
  const window = served?.window ?? (lastWindow !== undefined && ladder.some(rung => rung.window === lastWindow) ? lastWindow : chosenEngineWindow(ladder))
  const fit = ladder.find(rung => rung.window === window)?.fit ?? ladder[0]!.fit
  return {
    repo: point.repo,
    shortName: point.shortName,
    label: point.label,
    state: served !== undefined ? 'serving' : disk.complete ? 'on-disk' : 'not-pulled',
    fit,
    window,
    qualified: point.qualified,
    promptCacheGib: served?.promptCacheGib ?? point.promptCacheGib,
    ...(served !== undefined ? { port: served.port, ...(served.host !== undefined ? { host: served.host } : {}) } : {}),
    bytesOnDisk: disk.bytes,
    ...(disk.complete ? {} : { downloadBytes: point.downloadBytes }),
    ladder,
    quantisation: point.gguf.quant,
  }
}

export function readEngineInventory(io: InventoryIo = {}): EngineModelRow[] {
  const root = io.cacheRoot ?? hfCacheRoot(io.env ?? hostEnv(), io.home ?? homedir())
  const machine = io.machine ?? readEngineMachine(io)
  const served = io.served ?? servedByEngine()
  const lastWindowOf = io.lastWindow ?? rememberedEngineWindow
  const rows = ENGINE_CHECKPOINTS.map(point => rowOfCheckpoint(point, machine, ggufOnDisk(root, point.gguf), served.find(row => row.repo.toLowerCase() === point.repo.toLowerCase()), lastWindowOf(point.repo)))
  const serving = rows.filter(row => row.state === 'serving')
  const rest = rows.filter(row => row.state !== 'serving')
  const best = bestEngineFit(rest)
  return [...serving, ...(best === null ? rest : [best, ...rest.filter(row => row !== best)])]
}

export function bestEngineFit(rows: readonly EngineModelRow[]): EngineModelRow | null {
  const onGpuWhole = rows.filter(row => row.qualified && reachesAgentFloor(row.ladder.filter(rung => rung.fit.placement === 'gpu')))
  const largestWhole = onGpuWhole.reduce<EngineModelRow | undefined>((held, row) => (held === undefined || row.fit.parts.weightsGib > held.fit.parts.weightsGib ? row : held), undefined)
  if (largestWhole !== undefined) return largestWhole
  const anyWhole = rows.filter(row => row.qualified && row.ladder.some(rung => rung.fit.verdict === 'fits' && rung.fit.placement === 'gpu'))
  const largestAnyWhole = anyWhole.reduce<EngineModelRow | undefined>((held, row) => (held === undefined || row.fit.parts.weightsGib > held.fit.parts.weightsGib ? row : held), undefined)
  if (largestAnyWhole !== undefined) return largestAnyWhole
  const onGpuPartial = rows.filter(row => row.qualified && row.ladder.some(rung => rung.fit.verdict === 'fits' && rung.fit.placement === 'gpu-cpu'))
  const largestPartial = onGpuPartial.reduce<EngineModelRow | undefined>((held, row) => (held === undefined || row.fit.parts.weightsGib > held.fit.parts.weightsGib ? row : held), undefined)
  return largestPartial ?? rows.find(row => row.qualified && reachesAgentFloor(row.ladder)) ?? rows.find(row => row.repo === QWEN_2B_GGUF.repo) ?? rows[0] ?? null
}
