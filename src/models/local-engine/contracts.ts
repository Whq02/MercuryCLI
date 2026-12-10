import type { LocalPlacement } from '../local-fit/index.js'
import type { EngineBackend, EngineKv } from './server/models.js'

type EngineModelState = 'serving' | 'loading' | 'on-disk' | 'not-pulled'

type EngineFitVerdict = 'fits' | 'too-big'

export type EngineFitParts = {
  weightsGib: number
  cacheGib: number
  promptCacheGib: number
  runtimeGib: number
}

export type EngineFit = {
  verdict: EngineFitVerdict
  neededGib: number
  availableGib: number
  memoryGib: number
  baseMemoryGib: number
  promptCacheGib: number
  backend: EngineBackend
  placement: LocalPlacement
  fitTargetMib?: number
  gpuAllocatedGib?: number
  kv: EngineKv
  parts: EngineFitParts
  tight?: true
  cpuFallback?: true
  estimatedGpu?: true
  contextAllowanceMib?: number
}

export type EngineLadderRung = { window: number; fit: EngineFit }

export type EngineModelRow = {
  repo: string
  shortName: string
  label: string
  state: EngineModelState
  fit: EngineFit
  window: number
  qualified: boolean
  promptCacheGib: number
  port?: number
  host?: string
  bytesOnDisk: number
  downloadBytes?: number
  ladder: readonly EngineLadderRung[]
  quantisation: string
  outside?: true
}

export type EngineServeRole = 'session' | 'helper'

export type EngineServeRequest = {
  repo: string
  window: number
  name?: string
  port?: number
  promptCacheGib?: number
  role?: EngineServeRole
}

export type EngineServed = {
  repo: string
  name: string
  port: number
  window: number
  pid: number
  startedAt: string
  promptCacheGib: number
  backend?: EngineBackend
  placement?: LocalPlacement
  kv?: EngineKv
}

export type HelperModelSize = '2b' | '4b' | 'session'

export type HelperModelState = {
  enabled: boolean
  size?: HelperModelSize
  engine?: 'mercury' | 'llamacpp'
  repo?: string
  port?: number
}

export type EnginePullProgress = { repo: string; bytes: number; totalBytes: number }
