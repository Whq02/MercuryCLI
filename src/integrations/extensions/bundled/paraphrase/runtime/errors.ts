import { errorMessage } from '../../../../../platform/errors/errors.js'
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

const REFUSAL_PATTERN_SOURCES = [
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

const FUNCTION_WORDS = new Set([
  'a', 'about', 'after', 'all', 'also', 'am', 'an', 'and', 'any', 'are', 'as', 'at', 'be', 'been', 'before', 'being',
  'but', 'by', 'can', 'could', 'd', 'did', 'do', 'does', 'each', 'for', 'from', 'had', 'has', 'have', 'he', 'her',
  'here', 'him', 'his', 'how', 'i', 'if', 'in', 'into', 'is', 'it', 'its', 'just', 'll', 'm', 'may', 'me', 'might',
  'must', 'my', 'no', 'nor', 'not', 'of', 'off', 'on', 'only', 'or', 'our', 'out', 'over', 're', 's', 'she', 'should',
  'so', 'some', 't', 'than', 'that', 'the', 'their', 'them', 'then', 'there', 'these', 'they', 'this', 'those', 'to',
  'up', 'us', 've', 'very', 'was', 'we', 'were', 'what', 'when', 'where', 'which', 'who', 'whom', 'whose', 'why',
  'will', 'with', 'would', 'yet', 'you', 'your',
])

const CONNECTION_ERROR_PATTERN =
  /ERR_INTERNET_DISCONNECTED|ERR_NAME_NOT_RESOLVED|ERR_CONNECTION_REFUSED|ERR_CONNECTION_RESET|ERR_CONNECTION_ABORTED|ERR_CONNECTION_TIMED_OUT|ERR_CONNECTION_FAILED|ERR_EMPTY_RESPONSE|ERR_NETWORK_CHANGED|ERR_ADDRESS_UNREACHABLE|ERR_PROXY_CONNECTION_FAILED|ERR_TUNNEL_CONNECTION_FAILED|ERR_TIMED_OUT|ERR_FAILED|Navigation timeout|TimeoutError/i

export function abortReason(signal: AbortSignal): unknown {
  return signal.reason ?? Object.assign(new Error('The operation was aborted'), { code: 'ABORT_ERR', name: 'AbortError' })
}

export function matchesRefusal(text: string): boolean {
  return REFUSAL_PATTERNS.some(pattern => pattern.test(text))
}

export function readsAsRefusal(output: string, part: string): boolean {
  const said = lettersAndDigits(output)
  const own = lettersAndDigits(part)
  const phrases = REFUSAL_PATTERN_SOURCES.filter(phrase => said.includes(phrase))
  if (phrases.every(phrase => own.includes(phrase))) return false
  const refusalWords = new Set(phrases.flatMap(phrase => phrase.split(' ')))
  const contentWords = (text: string): Set<string> => new Set(text.split(' ').filter(word => word !== '' && !FUNCTION_WORDS.has(word) && !refusalWords.has(word)))
  const kept = contentWords(said)
  const partWords = [...contentWords(own)]
  return partWords.filter(word => kept.has(word)).length * 5 <= partWords.length
}

export function isConnectionError(error: unknown): boolean {
  return CONNECTION_ERROR_PATTERN.test(errorMessage(error))
}
