import { boxNameSchema } from '../boxes.js'
import { modalComputeRate, runnerComputeSeconds } from '../costs.js'
import { VAST_DEFAULT_MAX_NETWORK_USD } from './vastNetworkWatch.js'

interface TimeBounds { maxMs: number; idleMs: number }
export type RunnerSpec = TimeBounds & (
  | { vendor: 'box'; name: string }
  | { vendor: 'modal'; image?: string; capUsd: number; cacheVolume?: string }
  | { vendor: 'vast'; askId?: number; maxNetworkUsd: number }
)
export function runnerSpec(target: string, options: { idleMs?: number; maxMs?: number; capUsd?: number; cacheVolume?: string; maxNetworkUsd?: number } = {}): RunnerSpec {
  const limits = { maxMs: options.maxMs ?? 3600_000, idleMs: options.idleMs ?? 300_000 }
  if (!Number.isSafeInteger(limits.idleMs) || limits.idleMs < 1000 || limits.idleMs > 86_400_000) throw new Error('Runner idle timeout must be between one second and one day.')
  runnerComputeSeconds(0, 0, limits.maxMs)
  if (target.startsWith('box:')) {
    if (options.capUsd !== undefined || options.cacheVolume !== undefined) throw new Error('A registered box has no new rental; omit --cap-usd and --cache-volume.')
    if (options.maxNetworkUsd !== undefined) throw new Error('--max-network-usd applies only to --target vast.')
    return { ...limits, vendor: 'box', name: boxNameSchema.parse(target.slice(4)) }
  }
  if (target === 'vast' || /^vast:[1-9][0-9]*$/.test(target)) {
    if (options.capUsd !== undefined) throw new Error('Vast.ai has no stop of its own, so --cap-usd cannot be kept there. Leave it off and set the time with --max-seconds; the card shows what that time costs. Nothing was rented.')
    if (options.cacheVolume !== undefined) throw new Error('Vast.ai rentals do not use a Modal --cache-volume; omit it. Nothing was rented.')
    const maxNetworkUsd = options.maxNetworkUsd ?? VAST_DEFAULT_MAX_NETWORK_USD
    if (!Number.isFinite(maxNetworkUsd) || maxNetworkUsd <= 0 || maxNetworkUsd > 10_000) throw new Error('Give a positive dollar amount for --max-network-usd (for example --max-network-usd 1). Nothing was rented.')
    return { ...limits, vendor: 'vast', ...(target === 'vast' ? {} : { askId: Number(target.slice(5)) }), maxNetworkUsd }
  }
  if (options.maxNetworkUsd !== undefined) throw new Error('--max-network-usd applies only to --target vast.')
  if (target !== 'modal' && !/^modal:im-[a-zA-Z0-9]+$/.test(target)) throw new Error('Choose box:NAME, modal, modal:im-ID, or vast. No verified provider-side compute cutoff for this target. Register an already running Linux machine with mercury host add and use box:NAME. No machine was requested.')
  if (options.capUsd === undefined) throw new Error('Give --cap-usd for the Modal compute rental.')
  runnerComputeSeconds(options.capUsd, modalComputeRate, limits.maxMs)
  if (options.cacheVolume && !/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/.test(options.cacheVolume)) throw new Error('Give an existing Modal cache volume name.')
  return { ...limits, vendor: 'modal', ...(target === 'modal' ? {} : { image: target.slice(6) }), capUsd: options.capUsd, cacheVolume: options.cacheVolume }
}
