import { boxNameSchema } from '../boxes.js'
import { modalComputeRate, runnerComputeSeconds } from '../costs.js'

interface TimeBounds { maxMs: number; idleMs: number }
export type RunnerSpec = TimeBounds & ({ vendor: 'box'; name: string } | { vendor: 'modal'; image: string; capUsd: number; cacheVolume?: string })
export function runnerSpec(target: string, options: { idleMs?: number; maxMs?: number; capUsd?: number; cacheVolume?: string } = {}): RunnerSpec {
  const limits = { maxMs: options.maxMs ?? 3600_000, idleMs: options.idleMs ?? 300_000 }
  if (!Number.isSafeInteger(limits.idleMs) || limits.idleMs < 1000 || limits.idleMs > 86_400_000) throw new Error('Runner idle timeout must be between one second and one day.')
  runnerComputeSeconds(0, 0, limits.maxMs)
  if (target.startsWith('box:')) {
    if (options.capUsd !== undefined || options.cacheVolume !== undefined) throw new Error('A registered box has no new rental; omit --cap-usd and --cache-volume.')
    return { ...limits, vendor: 'box', name: boxNameSchema.parse(target.slice(4)) }
  }
  if (!/^modal:im-[a-zA-Z0-9]+$/.test(target)) throw new Error('Choose box:NAME or modal:im-ID. No verified provider-side compute cutoff for this target. Register an already running Linux machine with mercury host add and use box:NAME. No machine was requested.')
  if (options.capUsd === undefined) throw new Error('Give --cap-usd for the Modal compute rental.')
  runnerComputeSeconds(options.capUsd, modalComputeRate, limits.maxMs)
  if (options.cacheVolume && !/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/.test(options.cacheVolume)) throw new Error('Give an existing Modal cache volume name.')
  return { ...limits, vendor: 'modal', image: target.slice(6), capUsd: options.capUsd, cacheVolume: options.cacheVolume }
}
