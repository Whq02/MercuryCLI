import { errorMessage } from '../../../../platform/errors/errors.js'
import { passedOver } from '../../../../platform/errors/passedOver.js'

export const NO_CONNECTION_SENTENCE =
  'Could not reach scribbr.co.uk; check your internet connection and try again, or pick a local engine in /copyedit.'
export const CHANGED_SHAPE_SENTENCE =
  'The Scribbr paraphrasing page has changed shape and Mercury could not drive it; pick a local engine in /copyedit.'
export const REFUSED_SENTENCE =
  'Scribbr refused or rate-limited the request; wait a moment and try again, or pick a local engine in /copyedit.'
export const BROWSER_DISABLED_SENTENCE =
  'Browser automation is disabled by MERCURY_BROWSER=0; unset it or pick a local engine in /copyedit.'
export const NODE_GATE_SENTENCE =
  'The bundled browser driver needs Node 22.12 or newer; upgrade Node or pick a local engine in /copyedit.'
export const BROKEN_PIN_SENTENCE =
  'MERCURY_BROWSER_PATH does not point to a browser executable; fix or unset it or pick a local engine in /copyedit.'
export const NO_BROWSER_SENTENCE =
  'No managed browser is installed; run /browser install or pick a local engine in /copyedit.'
export const SESSION_REFUSED_SENTENCE =
  'Could not start a browser session for Scribbr; close unused browser tabs or pick a local engine in /copyedit.'

export const REFUSAL_PATTERN_SOURCES = [
  'unusual activity',
  'suspicious activity',
  'too many requests',
  'rate limit',
  'create an account to continue',
  'daily paraphrase limit',
  'sign up to continue',
  'something went wrong',
  'access denied',
  'verify you are human',
  'attention required',
  'checking your browser',
] as const

const REFUSAL_PATTERNS = REFUSAL_PATTERN_SOURCES.map(src => new RegExp(src, 'i'))

const CONNECTION_ERROR_PATTERN =
  /ERR_INTERNET_DISCONNECTED|ERR_NAME_NOT_RESOLVED|ERR_CONNECTION_REFUSED|ERR_CONNECTION_RESET|ERR_CONNECTION_ABORTED|ERR_CONNECTION_TIMED_OUT|ERR_CONNECTION_FAILED|ERR_EMPTY_RESPONSE|ERR_NETWORK_CHANGED|ERR_ADDRESS_UNREACHABLE|ERR_PROXY_CONNECTION_FAILED|ERR_TUNNEL_CONNECTION_FAILED|ERR_TIMED_OUT|ERR_FAILED|Navigation timeout|TimeoutError/i

export function abortReason(signal: AbortSignal): unknown {
  return signal.reason ?? Object.assign(new Error('The operation was aborted'), { code: 'ABORT_ERR', name: 'AbortError' })
}

export function matchesRefusal(text: string): boolean {
  return REFUSAL_PATTERNS.some(pattern => pattern.test(text))
}

export function isConnectionError(error: unknown): boolean {
  return CONNECTION_ERROR_PATTERN.test(errorMessage(error))
}

export function isWidgetHost(responseUrl: string, targetOrigin: string): boolean {
  if (responseUrl.startsWith(targetOrigin)) return true
  try {
    const host = new URL(responseUrl).hostname.toLowerCase()
    return (
      host === 'scribbr.co.uk' ||
      host.endsWith('.scribbr.co.uk') ||
      host === 'scribbr.com' ||
      host.endsWith('.scribbr.com') ||
      host === 'quillbot.com' ||
      host.endsWith('.quillbot.com')
    )
  } catch (error) {
    passedOver(error)
    return false
  }
}
