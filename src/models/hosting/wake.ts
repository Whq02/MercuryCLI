import { pollUntil } from '../../platform/async/deadline.js'
import { passedOver } from '../../platform/errors/passedOver.js'
import { getApiFetch, getProxyFetchOptions } from '../../platform/network/proxy.js'
import type { CompatEndpoint } from '../roads/openaicompat/compatAccounts.js'
import { compatEndpointLastTurnAt } from '../roads/openaicompat/compatPrefixCache.js'
import type { CompatServerReading } from '../roads/openaicompat/compatProbe.js'
import { getUserAgent } from '../roads/requestHeaders.js'
import type { RequestWaitV1 } from '../roads/streamIdleBudget.js'
import { hostSetupTimeout } from './costs.js'
import { hostRecipeOfRecord } from './recipesFile.js'
import { readHostRecord } from './store.js'
import { HOST_VENDOR_INFO } from './vendors/vendor.js'

const ASK_EVERY_MS = 5_000
const ASK_FOR_MS = 15_000
const MARGIN_MS = 60_000

interface HostWaking { readonly wait: RequestWaitV1; readonly lateWords: string; awake(signal: AbortSignal): Promise<boolean> }

function sleepingRental(hostPodId: string | undefined) {
  if (!hostPodId) return undefined
  try {
    const record = readHostRecord(hostPodId)
    const info = record?.vendor ? HOST_VENDOR_INFO[record.vendor] : undefined
    const recipe = record && info?.sleepsAfterMinutes ? hostRecipeOfRecord(record) : undefined
    return info?.sleepsAfterMinutes && recipe ? { label: info.label, idleMs: info.sleepsAfterMinutes * 60_000, recipe } : undefined
  } catch (error) { passedOver(error); return undefined }
}

export function sleepingHostReading(endpoint: Pick<CompatEndpoint, 'hostPodId'>): CompatServerReading | undefined {
  const rental = sleepingRental(endpoint.hostPodId)
  return rental ? { models: [rental.recipe.model], contextWindows: {} } : undefined
}

async function answerOf(endpoint: CompatEndpoint, key: string | undefined, signal: AbortSignal): Promise<number | undefined> {
  try {
    const response = await getApiFetch()(endpoint.baseUrl + '/models', {
      ...getProxyFetchOptions(), method: 'GET', redirect: 'error', signal: AbortSignal.any([signal, AbortSignal.timeout(ASK_FOR_MS)]),
      headers: { ...endpoint.headers, 'user-agent': getUserAgent(), ...(key ? { authorization: 'Bearer ' + key } : {}) },
    } as RequestInit)
    await response.body?.cancel()
    return response.status
  } catch (error) { passedOver(error); return undefined }
}

function lastTurnAt(endpoint: CompatEndpoint): number | undefined {
  try { return compatEndpointLastTurnAt(endpoint) } catch (error) { passedOver(error); return undefined }
}

export async function hostWaking(endpoint: CompatEndpoint, key: string | undefined, signal: AbortSignal): Promise<HostWaking | undefined> {
  const rental = sleepingRental(endpoint.hostPodId)
  const last = rental ? lastTurnAt(endpoint) : undefined
  if (!rental || last !== undefined && Date.now() - last < rental.idleMs - MARGIN_MS) return undefined
  if (await answerOf(endpoint, key, signal) !== 503) return undefined
  const { recipe, label } = rental
  const budgetMs = hostSetupTimeout(recipe)
  const size = recipe.weightsGb ? ' (' + Math.round(recipe.weightsGb) + ' GB)' : ''
  return {
    wait: { kind: 'first-byte', cold: false, promptTokens: 0, model: recipe.model + size + ' · waking on ' + label + ' · billed from now', budgetMs, sinceMs: Date.now(), attempt: 1, phase: 'loading' },
    lateWords: recipe.model + ' on ' + label + ' did not answer within ' + Math.round(budgetMs / 60_000) + ' min of waking, so the turn was not sent. It may still be starting, and it bills while it does · /llmhost shows its state and Logs, and Terminate ends it.',
    awake: wakeSignal => pollUntil(async () => { const answer = await answerOf(endpoint, key, wakeSignal); return answer === undefined || answer === 503 ? undefined : true }, ASK_EVERY_MS, budgetMs, () => false, { signal: wakeSignal, onAbort: () => false }),
  }
}
