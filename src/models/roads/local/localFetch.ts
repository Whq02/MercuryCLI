import type { Dispatcher } from 'undici'
import { getApiDispatcher, getApiFetch, getProxyFetchOptions, getProxyUrl } from '../../../platform/network/proxy.js'
import { isLoopbackUrl } from '../privacyLevel.js'

export type LocalHop = { left?: string; onLeave?: () => void }

function stayingHere(here: Dispatcher, elsewhere: Dispatcher, hop: LocalHop): Dispatcher {
  return here.compose(dispatch => (options, handler) => {
    const origin = String(options.origin)
    const at = new URL(options.path, origin)
    hop.left = isLoopbackUrl(origin) ? undefined : `${at.origin}${at.pathname}`
    if (hop.left === undefined) return dispatch(options, handler)
    hop.onLeave?.()
    return elsewhere.dispatch(options, handler)
  })
}

export function localFetchOptions(target: string, here: () => Dispatcher = getApiDispatcher, hop: LocalHop = {}): Record<string, unknown> {
  const options: Record<string, unknown> = getProxyFetchOptions()
  const proxy = getProxyUrl()
  if (!('dispatcher' in options) || proxy === undefined || isLoopbackUrl(proxy) || !isLoopbackUrl(target)) return options
  return { ...options, dispatcher: stayingHere(here(), options.dispatcher as Dispatcher, hop) }
}

export const localFetch = ((input: RequestInfo | URL, init?: RequestInit): Promise<Response> =>
  getApiFetch()(input, { ...localFetchOptions(input instanceof Request ? input.url : String(input)), ...init } as RequestInit)) as typeof fetch
