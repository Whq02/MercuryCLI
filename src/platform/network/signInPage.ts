import { SIGN_IN_PAGE_DARK, SIGN_IN_PAGE_HERMES, SIGN_IN_PAGE_ICONS, SIGN_IN_PAGE_LIGHT_SWITCH, SIGN_IN_PAGE_STYLE_REST, SIGN_IN_PAGE_WORDMARK } from './signInPageArt.js'

export type SignInOutcome = 'connected' | 'refused' | 'mismatch' | 'exchange-failed' | 'unsaved' | 'late' | 'in-progress'

export type SignInRoadKind = 'sign-in' | 'mcp-oauth'

export interface SignInNextStep {
  beforeCommand: string
  command?: '/logins' | '/mcp'
  afterCommand?: string
}

export interface SignInPageLook {
  band: string
  bandDeep: string
  scheme: 'dark'
}

export interface SignInPageInput {
  roadKind: SignInRoadKind
  look?: SignInPageLook | null
  providerName: string
  authorityName?: string
  accountLabel?: string
  planBadge?: string
  outcome: SignInOutcome
  reasonCode?: string
  reasonDetail?: string
  effect?: string
  terminalStatus?: string
  credentialsSaved?: boolean
  upstream?: boolean
  nextStep?: SignInNextStep
}

export interface SignInPageResponse {
  status: number
  headers: Record<string, string>
  body: string
}

const SHARED_HEADERS: Record<string, string> = {
  'Cache-Control': 'no-store, max-age=0',
  Pragma: 'no-cache',
  'Referrer-Policy': 'no-referrer',
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
}

const PAGE_HEADERS: Record<string, string> = {
  'Content-Type': 'text/html; charset=utf-8',
  ...SHARED_HEADERS,
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; img-src data:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
}

export function signInSharedHeaders(): Record<string, string> {
  return { ...SHARED_HEADERS }
}

type Tone = 't-ok' | 't-warn' | 't-err'

interface OutcomeFace {
  word: string
  tone: Tone
  alert: boolean
  icon: string
  status: number
}

const FACES: Record<SignInOutcome, OutcomeFace> = {
  connected: { word: 'Connected', tone: 't-ok', alert: false, icon: SIGN_IN_PAGE_ICONS.check, status: 200 },
  refused: { word: 'Refused', tone: 't-err', alert: true, icon: SIGN_IN_PAGE_ICONS.cross, status: 400 },
  mismatch: { word: 'State mismatch', tone: 't-warn', alert: true, icon: SIGN_IN_PAGE_ICONS.warning, status: 400 },
  'exchange-failed': { word: 'Sign-in failed', tone: 't-err', alert: true, icon: SIGN_IN_PAGE_ICONS.cross, status: 400 },
  unsaved: { word: 'Sign-in failed', tone: 't-err', alert: true, icon: SIGN_IN_PAGE_ICONS.cross, status: 500 },
  late: { word: 'Sign-in ended', tone: 't-warn', alert: false, icon: SIGN_IN_PAGE_ICONS.clock, status: 410 },
  'in-progress': { word: 'In progress', tone: 't-warn', alert: false, icon: SIGN_IN_PAGE_ICONS.arc, status: 409 },
}

const MISMATCH_CODE = 'state_mismatch'
const MISMATCH_DETAIL = 'The callback state token was missing or came from an older attempt.'
const UNSAVED_DETAIL = 'The credentials could not be saved.'
const REASON_CODE_SHAPE = /^[A-Za-z0-9._:-]{1,64}$/
const ADDRESS = /[a-z][a-z0-9+.-]*:\/\/\S*/gi
const HEX_COLOUR = /^#[0-9a-f]{6}$/i

function plain(value: string | undefined, limit: number): string {
  if (value === undefined) return ''
  const spaced = Array.from(value, character => {
    const point = character.codePointAt(0) ?? 0
    return point < 32 || point === 127 ? ' ' : character
  }).join('')
  const collapsed = spaced.replace(ADDRESS, ' ').replace(/\s+/g, ' ').trim()
  return Array.from(collapsed).slice(0, limit).join('').trim()
}

function escaped(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;')
}

function shown(text: string): string {
  return escaped(text).replace(/\b([Ss])ign-in\b/g, '$1ign&#8209;in')
}

export function signInReasonCode(raw: string | undefined): string {
  const word = raw === undefined ? '' : raw.trim()
  if (word === '') return ''
  return REASON_CODE_SHAPE.test(word) ? word : 'error'
}

function paired(first: string, second: string): string {
  return second === '' ? shown(first) : `<span class="val-wrap"><span>${shown(first)}</span><span class="meta">${shown(second)}</span></span>`
}

function row(label: string, value: string): string {
  return `      <div class="row"><dt>${label}</dt><dd>${value}</dd></div>\n`
}

function defaultNextStep(outcome: SignInOutcome, command: '/logins' | '/mcp'): SignInNextStep {
  switch (outcome) {
    case 'connected':
      return { beforeCommand: 'You can close this tab and return to your terminal.' }
    case 'mismatch':
      return { beforeCommand: 'Close this tab, finish in the tab Mercury opened, or run', command, afterCommand: 'to retry.' }
    case 'late':
      return { beforeCommand: 'Close this tab and run', command, afterCommand: 'in Mercury to check your accounts.' }
    case 'in-progress':
      return { beforeCommand: 'Close this extra tab and check Mercury in your terminal.' }
    case 'refused':
    case 'exchange-failed':
    case 'unsaved':
      return { beforeCommand: 'Close this tab and run', command, afterCommand: 'in Mercury to retry.' }
  }
}

function nextStepMarkup(step: SignInNextStep): string {
  const command = step.command === '/logins' || step.command === '/mcp' ? `<code>${step.command}</code>` : ''
  return `${shown(plain(step.beforeCommand, 240))}${command === '' ? '' : ` ${command}`}${command === '' ? '' : afterCommand(step.afterCommand)}`
}

function afterCommand(text: string | undefined): string {
  const words = plain(text, 240)
  return words === '' ? '' : /^[.,;:!?)]/.test(words) ? shown(words) : ` ${shown(words)}`
}

function headline(outcome: SignInOutcome, provider: string): string {
  switch (outcome) {
    case 'connected':
      return `${provider} is connected`
    case 'refused':
      return `${provider} refused sign-in`
    case 'mismatch':
      return 'Callback state did not match'
    case 'exchange-failed':
      return `${provider} refused the sign-in code`
    case 'unsaved':
      return `${provider} sign-in was not saved`
    case 'late':
      return 'This sign-in has already closed'
    case 'in-progress':
      return 'Sign-in is already underway'
  }
}

function leadLine(outcome: SignInOutcome, provider: string, authority: string): string {
  switch (outcome) {
    case 'connected':
      return 'Mercury in your terminal is ready.'
    case 'refused':
      return `${authority} declined this authorization request.`
    case 'mismatch':
      return 'This request did not match the sign-in waiting in Mercury.'
    case 'exchange-failed':
      return 'Mercury received the redirect, then the token exchange failed.'
    case 'unsaved':
      return 'Mercury received the redirect and the token exchange succeeded.'
    case 'late':
      return `This tab arrived after the ${provider} sign-in finished in Mercury.`
    case 'in-progress':
      return `An earlier ${provider} callback is already completing the exchange.`
  }
}

function defaultTerminal(outcome: SignInOutcome): string {
  switch (outcome) {
    case 'refused':
      return 'Sign-in ended; nothing was saved'
    case 'mismatch':
      return 'Still waiting for the original browser tab'
    case 'exchange-failed':
    case 'unsaved':
      return 'Sign-in ended; no credentials saved'
    case 'late':
      return 'Listener closed'
    case 'in-progress':
      return 'Finishing token exchange'
    case 'connected':
      return ''
  }
}

function factRows(input: SignInPageInput, provider: string): string {
  const mcp = input.roadKind === 'mcp-oauth'
  const badge = plain(input.planBadge, 32)
  const face = FACES[input.outcome]
  let rows = row('Status', `<span class="status-val">${face.icon}<span>${shown(face.word)}</span></span>`)
  rows += row(mcp ? 'MCP server' : 'Provider', paired(provider, mcp ? badge : ''))
  if (input.outcome === 'connected') {
    const account = plain(input.accountLabel, 120)
    if (account !== '') rows += row('Account', paired(account, mcp ? '' : badge))
    if (input.credentialsSaved !== false) rows += row('Credentials', 'Saved locally for Mercury CLI')
    return rows
  }
  if (input.outcome === 'late' || input.outcome === 'in-progress') {
    const effect = plain(input.effect, 240) || (input.outcome === 'late' ? 'No credentials were changed by this request' : 'This extra callback was ignored')
    rows += row('Effect', shown(effect))
  } else {
    const mismatch = input.outcome === 'mismatch'
    const code = mismatch ? MISMATCH_CODE : input.outcome === 'unsaved' ? '' : signInReasonCode(input.reasonCode)
    const detail = mismatch ? MISMATCH_DETAIL : input.outcome === 'unsaved' ? UNSAVED_DETAIL : plain(input.reasonDetail, 240)
    if (code !== '') rows += row('Reason', `<span class="code">${escaped(code)}</span>${detail === '' ? '' : `<span class="detail">${shown(detail)}</span>`}`)
    else if (detail !== '') rows += row('Reason', shown(detail))
  }
  return rows + row('Terminal', shown(plain(input.terminalStatus, 120) || defaultTerminal(input.outcome)))
}

function styleFor(look: SignInPageLook | null | undefined): string {
  if (look === undefined || look === null) return `${SIGN_IN_PAGE_DARK}\n${SIGN_IN_PAGE_LIGHT_SWITCH}\n${SIGN_IN_PAGE_STYLE_REST}`
  const band = [
    ...(HEX_COLOUR.test(look.band) ? [`--terra:${look.band}`] : []),
    ...(HEX_COLOUR.test(look.bandDeep) ? [`--claw:${look.bandDeep}`] : []),
  ]
  return `${SIGN_IN_PAGE_DARK}\n${SIGN_IN_PAGE_STYLE_REST}${band.length === 0 ? '' : `\n:root{${band.join(';')}}`}`
}

export function renderSignInPage(input: SignInPageInput): SignInPageResponse {
  const face = FACES[input.outcome]
  const provider = plain(input.providerName, 80) || 'Provider'
  const authority = plain(input.authorityName, 80) || provider
  const step = input.nextStep ?? defaultNextStep(input.outcome, input.roadKind === 'mcp-oauth' ? '/mcp' : '/logins')
  const body = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="color-scheme" content="${input.look ? input.look.scheme : 'dark light'}">
<meta name="referrer" content="no-referrer">
<title>${escaped(`${face.word} - ${provider} - Mercury`)}</title>
<style>${styleFor(input.look)}</style>
</head>
<body>
<main class="sheet ${face.tone}">
  <header class="brand">
    ${SIGN_IN_PAGE_HERMES}
    ${SIGN_IN_PAGE_WORDMARK}
  </header>
  <section role="${face.alert ? 'alert' : 'status'}" aria-live="${face.alert ? 'assertive' : 'polite'}">
    <h1>${shown(headline(input.outcome, provider))}</h1>
    <p class="lead">${shown(leadLine(input.outcome, provider, authority))}</p>
    <dl class="facts">
${factRows(input, provider)}    </dl>
  </section>
  <footer class="next">${nextStepMarkup(step)}</footer>
</main>
</body>
</html>
`
  return {
    status: input.outcome === 'exchange-failed' && input.upstream === true ? 502 : face.status,
    headers: { ...PAGE_HEADERS },
    body,
  }
}
