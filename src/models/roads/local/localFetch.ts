import { getApiDispatcher, getApiFetch, getProxyFetchOptions, getProxyUrl } from '../../../platform/network/proxy.js'
import { isLoopbackUrl } from '../privacyLevel.js'

export function localFetchOptions(target: string): Record<string, unknown> {
  const options: Record<string, unknown> = getProxyFetchOptions()
  const proxy = getProxyUrl()
  if (!('dispatcher' in options) || proxy === undefined || isLoopbackUrl(proxy) || !isLoopbackUrl(target)) return options
  return { ...options, dispatcher: getApiDispatcher() }
}

export const localFetch = ((input: RequestInfo | URL, init?: RequestInit): Promise<Response> =>
  getApiFetch()(input, { ...localFetchOptions(input instanceof Request ? input.url : String(input)), ...init } as RequestInit)) as typeof fetch
