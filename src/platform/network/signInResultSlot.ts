import { randomBytes, timingSafeEqual } from 'node:crypto'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { isDeadlineExceeded } from '../async/deadline.js'
import { startTimeout, stopTimeout } from '../async/timers.js'
import { isRecord } from '../primitives/isRecord.js'
import { renderSignInPage, signInReasonCode, signInSharedHeaders, type SignInNextStep, type SignInPageInput, type SignInPageLook, type SignInPageResponse, type SignInRoadKind } from './signInPage.js'
import { SIGN_IN_PAGE_FAVICON } from './signInPageArt.js'

export type SignInVerdict =
  | { outcome: 'connected'; accountLabel?: string; planBadge?: string; credentialsSaved?: boolean }
  | { outcome: 'exchange-failed'; failure: unknown; stillWaiting?: boolean }
  | { outcome: 'unsaved' }
  | { outcome: 'late'; saved?: boolean }

interface SignInRefusal {
  word: string
  query: URLSearchParams
}

export interface SignInRefusalAnswer {
  stillWaiting?: boolean
  reasonDetail?: string
  nextStep?: SignInNextStep
}

interface SignInResultSlotOptions {
  roadKind: SignInRoadKind
  look: SignInPageLook | null
  providerName: string
  authorityName?: string
  hostBadge?: string
  keyExchange?: boolean
  callbackPath: string
  expectedState?: () => string | null
  exchanging?: () => boolean
  redeem: (code: string, query: URLSearchParams) => Promise<SignInVerdict>
  refused: (refusal: SignInRefusal) => SignInRefusalAnswer
  shut: () => void
}

export interface SignInResultSlot {
  handle(request: IncomingMessage, response: ServerResponse): void
  end(): void
  release(): void
  closed(): Promise<void>
}

const RESULT_PATH = '/done'
const FAVICON_PATH = '/favicon.ico'
const LINGER_MS = 5_000
const KEPT_PAGES = 32
const STILL_WAITING = 'Still waiting; retry or paste the redirected URL'
const OAUTH_WORD = /^[a-z][a-z0-9_]{2,63}$/

function exchangeFault(failure: unknown): Pick<SignInPageInput, 'reasonCode' | 'reasonDetail' | 'upstream'> {
  const fields = isRecord(failure) ? failure : {}
  const message = failure instanceof Error ? failure.message : ''
  const said = /\b(?:HTTP|status) (\d{3})\b/.exec(message)?.[1]
  const status = typeof fields.httpStatus === 'number' ? fields.httpStatus : said === undefined ? undefined : Number(said)
  const named = [fields.oauthErrorCode, fields.code].find((value): value is string => typeof value === 'string' && OAUTH_WORD.test(value))
  const word = named ?? /\bHTTP \d{3} \(([a-z][a-z0-9_]{2,63})\)/.exec(message)?.[1] ?? ''
  const code = word === '' ? {} : { reasonCode: word }
  if (word === 'invalid_grant' || (word === '' && status !== undefined && status >= 400 && status < 500)) {
    return { ...code, reasonDetail: `The authorization code expired or was already used${status === undefined ? '' : ` (HTTP ${status})`}.` }
  }
  if (status !== undefined) return { ...code, reasonDetail: `The token endpoint answered HTTP ${status}.`, ...(status >= 500 ? { upstream: true } : {}) }
  return isDeadlineExceeded(failure) || /\b(?:unreachable|timed out)\b/.test(message) ? { ...code, reasonDetail: 'The token endpoint did not answer.', upstream: true } : code
}

export function createSignInResultSlot(options: SignInResultSlotOptions): SignInResultSlot {
  const mcp = options.roadKind === 'mcp-oauth'
  const road: Pick<SignInPageInput, 'roadKind' | 'look' | 'providerName' | 'authorityName' | 'planBadge'> = {
    roadKind: options.roadKind,
    look: options.look,
    providerName: options.providerName,
    ...(options.authorityName === undefined ? {} : { authorityName: options.authorityName }),
    ...(mcp && options.hostBadge !== undefined ? { planBadge: options.hostBadge } : {}),
  }
  const waitingStep: SignInNextStep = { beforeCommand: 'Close this tab, finish in the tab Mercury opened, or run', command: mcp ? '/mcp' : '/logins', afterCommand: 'to retry.' }
  const pages = new Map<string, SignInPageResponse>()
  const owed = new Set<string>()
  const waiters: Array<() => void> = []
  let last: string | undefined
  let ended = false
  let shutDown = false
  let held = 0
  let linger: NodeJS.Timeout | undefined

  const shut = (): void => {
    if (shutDown) return
    shutDown = true
    stopTimeout(linger)
    options.shut()
    for (const wake of waiters.splice(0)) wake()
  }

  const shutWhenDelivered = (): void => {
    if (ended && held === 0 && owed.size === 0) shut()
  }

  const bare = (response: ServerResponse, status: number, extra: Record<string, string> = {}): void => {
    response.writeHead(status, { 'Cache-Control': 'no-store', 'Content-Length': '0', ...extra })
    response.end()
  }

  const redirect = (response: ServerResponse, input: SignInPageInput, terminal: boolean): void => {
    const page = renderSignInPage(input)
    const path = `${RESULT_PATH}/${randomBytes(8).toString('hex')}`
    if (terminal) last ??= path
    pages.set(path, page)
    for (const stale of pages.keys()) {
      if (pages.size <= KEPT_PAGES) break
      if (stale === last) continue
      pages.delete(stale)
      owed.delete(stale)
    }
    const lingers = terminal || !ended
    if (terminal) ended = true
    owed.add(path)
    if (lingers) {
      stopTimeout(linger)
      linger = startTimeout(() => {
        owed.clear()
        shutWhenDelivered()
      }, LINGER_MS)
      linger.unref()
    }
    response.writeHead(303, { Location: path, ...signInSharedHeaders(), 'Content-Length': '0' })
    response.end()
  }

  const result = (path: string, response: ServerResponse, head: boolean): void => {
    const page = pages.get(path) ?? renderSignInPage({ ...road, outcome: 'late' })
    response.writeHead(page.status, { ...page.headers, ...(path === last ? { Connection: 'close' } : {}) })
    if (head) {
      response.end()
      return
    }
    response.end(page.body, () => {
      owed.delete(path)
      shutWhenDelivered()
    })
  }

  const stateMatches = (got: string | null): boolean => {
    if (options.expectedState === undefined) return true
    const expected = options.expectedState()
    if (expected === null || got === null) return false
    const mine = Buffer.from(expected, 'utf8')
    const theirs = Buffer.from(got, 'utf8')
    return mine.length === theirs.length && timingSafeEqual(mine, theirs)
  }

  const pageOf = (verdict: SignInVerdict): SignInPageInput => {
    if (verdict.outcome === 'connected') {
      return {
        ...road,
        outcome: 'connected',
        ...(verdict.accountLabel === undefined ? {} : { accountLabel: verdict.accountLabel }),
        ...(mcp || verdict.planBadge === undefined ? {} : { planBadge: `${verdict.planBadge.charAt(0).toUpperCase()}${verdict.planBadge.slice(1)}` }),
        ...(verdict.credentialsSaved === false ? { credentialsSaved: false } : {}),
      }
    }
    if (verdict.outcome === 'unsaved') return { ...road, outcome: 'unsaved' }
    if (verdict.outcome === 'late') {
      if (verdict.saved !== true) return { ...road, outcome: 'late' }
      return {
        ...road,
        outcome: 'late',
        effect: 'Credentials were saved by this request',
        terminalStatus: 'Cancelled in terminal after exchange started; credentials were saved',
        nextStep: { beforeCommand: 'Close this tab and run', command: mcp ? '/mcp' : '/logins', afterCommand: 'in Mercury to verify or sign out.' },
      }
    }
    return {
      ...road,
      outcome: 'exchange-failed',
      ...exchangeFault(verdict.failure),
      ...(verdict.stillWaiting === true ? { terminalStatus: STILL_WAITING, nextStep: waitingStep } : {}),
    }
  }

  const callback = (query: URLSearchParams, response: ServerResponse): void => {
    const code = query.get('code') ?? ''
    const error = query.get('error') ?? ''
    if (ended) {
      redirect(response, { ...road, outcome: 'late' }, false)
      return
    }
    if (!stateMatches(query.get('state')) || (code === '' && error === '')) {
      redirect(response, { ...road, outcome: 'mismatch' }, false)
      return
    }
    if (held > 0 || options.exchanging?.() === true) {
      redirect(response, { ...road, outcome: 'in-progress', ...(options.keyExchange === true ? { terminalStatus: 'Finishing key exchange' } : {}) }, false)
      return
    }
    if (error !== '') {
      const word = signInReasonCode(error)
      held += 1
      const answer = options.refused({ word, query })
      held -= 1
      const detail = query.get('error_description') ?? answer.reasonDetail
      redirect(
        response,
        {
          ...road,
          outcome: 'refused',
          reasonCode: word,
          ...(detail === undefined ? {} : { reasonDetail: detail }),
          ...(answer.stillWaiting === true ? { terminalStatus: STILL_WAITING, nextStep: waitingStep } : {}),
          ...(answer.nextStep === undefined ? {} : { nextStep: answer.nextStep }),
        },
        answer.stillWaiting !== true,
      )
      return
    }
    held += 1
    void options.redeem(code, query).then(
      verdict => verdict,
      (failure: unknown): SignInVerdict => ({ outcome: 'exchange-failed', failure }),
    ).then(verdict => {
      held -= 1
      redirect(response, pageOf(verdict), !(verdict.outcome === 'exchange-failed' && verdict.stillWaiting === true))
    })
  }

  return {
    handle(request: IncomingMessage, response: ServerResponse): void {
      const target = request.url ?? '/'
      if (!URL.canParse(target, 'http://localhost')) {
        bare(response, 400)
        return
      }
      const url = new URL(target, 'http://localhost')
      const path = url.pathname
      if (path !== options.callbackPath && path !== RESULT_PATH && !path.startsWith(`${RESULT_PATH}/`) && path !== FAVICON_PATH) {
        bare(response, 404)
        return
      }
      const head = request.method === 'HEAD'
      if (request.method !== 'GET' && !head) {
        bare(response, 405, { Allow: 'GET, HEAD' })
        return
      }
      if (path === FAVICON_PATH) {
        response.writeHead(200, { 'Content-Type': 'image/svg+xml; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' })
        response.end(head ? undefined : SIGN_IN_PAGE_FAVICON)
        return
      }
      if (path !== options.callbackPath) {
        result(path, response, head)
        return
      }
      if (head) {
        bare(response, 200)
        return
      }
      callback(url.searchParams, response)
    },
    end(): void {
      ended = true
      shutWhenDelivered()
    },
    release(): void {
      ended = true
      for (const path of owed) if (path !== last) owed.delete(path)
      if (last === undefined || !owed.has(last)) shut()
    },
    closed(): Promise<void> {
      return shutDown ? Promise.resolve() : new Promise<void>(resolve => { waiters.push(resolve) })
    },
  }
}
