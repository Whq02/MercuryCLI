import { errorMessage } from '../../../../../platform/errors/errors.js'
import { passedOver } from '../../../../../platform/errors/passedOver.js'
import { lettersAndDigits } from './split.js'

export const NO_CONNECTION_SENTENCE =
  'Could not reach scribbr.co.uk; check your internet connection and try again.'
export const CHANGED_SHAPE_SENTENCE =
  'The Scribbr paraphrasing page has changed shape and Mercury could not drive it.'
export const REFUSED_SENTENCE =
  'Scribbr refused or rate-limited the request; wait a moment and try again.'
export const HUMAN_CHECK_SENTENCE =
  'Scribbr asked for a human check (reCAPTCHA) that Mercury cannot answer; try again later.'
export const BROWSER_DISABLED_SENTENCE =
  'Browser automation is disabled by MERCURY_BROWSER=0; unset it to use /paraphrase.'
export const NODE_GATE_SENTENCE =
  'The bundled browser driver needs Node 22.12 or newer; upgrade Node to use /paraphrase.'
export const BROKEN_PIN_SENTENCE =
  'MERCURY_BROWSER_PATH does not point to a browser executable; fix or unset it to use /paraphrase.'
export const NO_BROWSER_SENTENCE =
  'No managed browser is installed; run /browser install to use /paraphrase.'
export const SESSION_REFUSED_SENTENCE =
  'Could not start a browser session for Scribbr; close unused browser tabs and try again.'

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

export function readsAsRefusal(output: string, part: string): boolean {
  if (!matchesRefusal(output)) return false
  const wordsOf = (text: string): Set<string> => new Set(lettersAndDigits(text).split(' ').filter(word => word.length > 2))
  const kept = wordsOf(output)
  const own = [...wordsOf(part)]
  return own.filter(word => kept.has(word)).length * 5 <= own.length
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
