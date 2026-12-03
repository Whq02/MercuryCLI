import type { Dispatcher } from 'undici'
import { getApiDispatcher, getApiFetch, getProxyFetchOptions, getProxyUrl } from '../../../platform/network/proxy.js'
import { isLoopbackUrl } from '../privacyLevel.js'

export class LeftThisMachine extends Error {
  constructor(readonly target: string, cause: unknown) {
    super(`redirected off this machine to ${target}`, { cause })
  }
}

export function leftThisMachine(error: unknown): LeftThisMachine | undefined {
  for (let at: unknown = error; at instanceof Error; at = at.cause) if (at instanceof LeftThisMachine) return at
  return undefined
}

export function redirectedOffMachine(server: string, target: string, why: string): string {
  return `The local server at ${new URL(server).host} redirected this request off this machine to ${target}, where it failed: ${why}.`
}

function offMachine(on: Dispatcher.DispatchHandler, target: string): Dispatcher.DispatchHandler {
  const left = (error: Error): LeftThisMachine => (error instanceof LeftThisMachine ? error : new LeftThisMachine(target, error))
  const own: Dispatcher.DispatchHandler = {
    onResponseStart: (controller, status, headers, message) => (status >= 400 ? controller.abort(left(new Error(`HTTP ${status}`))) : on.onResponseStart?.(controller, status, headers, message)),
    onResponseError: (controller, error) => on.onResponseError?.(controller, left(error)),
  }
  return new Proxy(on, {
    get: (handler, key) => Reflect.get(key in own ? own : handler, key),
    set: (handler, key, value) => Reflect.set(key in own ? own : handler, key, value),
  })
}

function stayingHere(here: Dispatcher, elsewhere: Dispatcher): Dispatcher {
  return here.compose(dispatch => (options, handler) => {
    const origin = String(options.origin)
    if (isLoopbackUrl(origin)) return dispatch(options, handler)
    return elsewhere.dispatch(options, offMachine(handler, `${new URL(origin).origin}${options.path}`))
  })
}

export function localFetchOptions(target: string, here: () => Dispatcher = getApiDispatcher): Record<string, unknown> {
  const options: Record<string, unknown> = getProxyFetchOptions()
  const proxy = getProxyUrl()
  if (!('dispatcher' in options) || proxy === undefined || isLoopbackUrl(proxy) || !isLoopbackUrl(target)) return options
  return { ...options, dispatcher: stayingHere(here(), options.dispatcher as Dispatcher) }
}

export const localFetch = ((input: RequestInfo | URL, init?: RequestInit): Promise<Response> =>
  getApiFetch()(input, { ...localFetchOptions(input instanceof Request ? input.url : String(input)), ...init } as RequestInit)) as typeof fetch
