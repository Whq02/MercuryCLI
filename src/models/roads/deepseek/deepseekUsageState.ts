import { getApiFetch, getProxyFetchOptions } from '../../../platform/network/proxy.js'
import { getUserAgent } from '../requestHeaders.js'
import { credentialFingerprint } from '../../sign-in/account-ledger/credentialIdentity.js'
import { fetchWithProviderDeadline } from '../fetchDeadline.js'
import { USAGE_POLL_TTL_MS } from '../usageFreshness.js'
import { resolveDeepseekApiKey } from './deepseekAccounts.js'
import { deepseekBalanceUrl } from './deepseekAccounts.js'
import { nextMicrotask } from '../../../platform/async/timers.js'

interface DeepseekBalanceInfo {
  currency: string
  totalBalance: string
  grantedBalance?: string
  toppedUpBalance?: string
}

interface DeepseekObservedBalance {
  observedAtMs: number
  isAvailable: boolean
  balances: DeepseekBalanceInfo[]
}

let observed: DeepseekObservedBalance | null = null
let observedIdentity = 'none'

function activeIdentity(): string {
  return credentialFingerprint(resolveDeepseekApiKey()?.key)
}

function dropIfStale(): void {
  if (observedIdentity !== activeIdentity()) {
    observed = null
    observedIdentity = 'none'
  }
}

export function deepseekObservedBalance(): DeepseekObservedBalance | null {
  dropIfStale()
  return observed
}

function decodeDeepseekBalance(
  body: unknown,
  nowMs: number,
): DeepseekObservedBalance | undefined {
  if (typeof body !== 'object' || body === null) return undefined
  const o = body as Record<string, unknown>
  const infos = Array.isArray(o.balance_infos) ? o.balance_infos : undefined
  if (infos === undefined) return undefined
  const balances: DeepseekBalanceInfo[] = []
  for (const raw of infos) {
    if (typeof raw !== 'object' || raw === null) continue
    const r = raw as Record<string, unknown>
    if (typeof r.currency !== 'string' || typeof r.total_balance !== 'string') continue
    balances.push({
      currency: r.currency,
      totalBalance: r.total_balance,
      ...(typeof r.granted_balance === 'string' ? { grantedBalance: r.granted_balance } : {}),
      ...(typeof r.topped_up_balance === 'string' ? { toppedUpBalance: r.topped_up_balance } : {}),
    })
  }
  return {
    observedAtMs: nowMs,
    isAvailable: o.is_available === true,
    balances,
  }
}

type DeepseekKeyProbe =
  | { state: 'confirmed'; balance: DeepseekObservedBalance }
  | { state: 'refused'; status: number }
  | { state: 'unreachable'; message: string }

const PROBE_TIMEOUT_MS = 10_000

export async function fetchDeepseekBalance(key: string): Promise<DeepseekKeyProbe> {
  const fetchImpl = getApiFetch()
  const proxyOptions = getProxyFetchOptions()
  try {
    const response = await fetchWithProviderDeadline(fetchImpl, 'deepseek', PROBE_TIMEOUT_MS, deepseekBalanceUrl(), {
      method: 'GET',
      headers: {
        accept: 'application/json',
        authorization: `Bearer ${key}`,
        'user-agent': getUserAgent(),
      },
      ...(proxyOptions as Record<string, unknown>),
    } as RequestInit)
    if (!response.ok) return { state: 'refused', status: response.status }
    const decoded = decodeDeepseekBalance(await response.json(), Date.now())
    if (!decoded) return { state: 'refused', status: response.status }
    observed = decoded
    observedIdentity = credentialFingerprint(key)
    return { state: 'confirmed', balance: decoded }
  } catch (error) {
    return { state: 'unreachable', message: error instanceof Error ? error.message : String(error) }
  }
}

const REFRESH_TTL_MS = USAGE_POLL_TTL_MS
let inFlight: Promise<DeepseekObservedBalance | null> | null = null

export function refreshDeepseekBalance(opts?: { force?: boolean }): Promise<DeepseekObservedBalance | null> {
  const now = Date.now()
  dropIfStale()
  if (!opts?.force && observed !== null && now - observed.observedAtMs < REFRESH_TTL_MS) {
    return Promise.resolve(observed)
  }
  if (inFlight) return inFlight
  const work = (async (): Promise<DeepseekObservedBalance | null> => {
    await nextMicrotask()
    try {
      const key = resolveDeepseekApiKey()
      if (!key) return observed
      await fetchDeepseekBalance(key.key)
      return observed
    } finally {
      inFlight = null
    }
  })()
  inFlight = work
  return work
}
