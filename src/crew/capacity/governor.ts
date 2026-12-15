import { APIUserAbortError } from '../../engine/request-parts/sdkErrors.js'
import { CHAT_HOLDER, seatWaitWords, type SeatWaitFacts } from './seatWords.js'

type PermitLane = 'foreground' | 'background-session' | 'service'

export interface PermitRequest {
  lane: PermitLane
  callId: string
  sessionId?: string
  holder?: string
  signal?: AbortSignal
  onWait?: (words: string | null) => void
}

export interface PermitGrant {
  permitId: string
  callId: string
  lane: PermitLane
  waitedMs: number
  reacquired: boolean
  holder: string
}

interface Waiter {
  req: PermitRequest
  enqueuedAt: number
  resolve: (grant: PermitGrant) => void
  reject: (error: Error) => void
  onAbort?: () => void
}

export interface GovernorCeilings {
  modelLanes: number
}

const DEFAULT_CEILINGS: GovernorCeilings = { modelLanes: 16 }

let ceilings: GovernorCeilings = { ...DEFAULT_CEILINGS }
const held = new Map<string, PermitGrant>()
const heldByCall = new Map<string, string>()
const waiters: Waiter[] = []
let permitSeq = 0

export function setGovernorCeilings(next: Partial<GovernorCeilings>): void {
  const lanes = Math.max(1, Math.floor(next.modelLanes ?? ceilings.modelLanes))
  ceilings = { modelLanes: lanes }
  drainWaiters()
}

export function governorCeilings(): GovernorCeilings {
  return { ...ceilings }
}

export function seatWaitFacts(): SeatWaitFacts {
  return { width: ceilings.modelLanes, holders: [...held.values()].map(g => g.holder) }
}

function holderLabel(req: PermitRequest): string {
  if (req.holder !== undefined && req.holder !== '') return req.holder
  return req.lane === 'foreground' ? CHAT_HOLDER : req.lane === 'background-session' ? 'a crewmate' : req.lane
}

function mayAdmit(): boolean {
  return held.size < ceilings.modelLanes
}

function admit(req: PermitRequest, waitedMs: number): PermitGrant {
  const permitId = `perm-${++permitSeq}`
  const grant: PermitGrant = {
    permitId,
    callId: req.callId,
    lane: req.lane,
    waitedMs,
    reacquired: false,
    holder: holderLabel(req),
  }
  held.set(permitId, grant)
  heldByCall.set(req.callId, permitId)
  return grant
}

function drainWaiters(): void {
  for (;;) {
    const idx = (() => {
      const fg = waiters.findIndex(w => w.req.lane === 'foreground')
      if (fg !== -1 && mayAdmit()) return fg
      const any = waiters.findIndex(w => mayAdmit())
      return any
    })()
    if (idx === -1) return
    const w = waiters.splice(idx, 1)[0]!
    if (w.onAbort !== undefined) w.req.signal?.removeEventListener('abort', w.onAbort)
    w.req.onWait?.(null)
    w.resolve(admit(w.req, Date.now() - w.enqueuedAt))
  }
}

function respeakWaits(): void {
  for (const w of waiters) w.req.onWait?.(seatWaitWords(seatWaitFacts()))
}

export function acquireModelPermit(req: PermitRequest): Promise<PermitGrant> {
  const existing = heldByCall.get(req.callId)
  if (existing !== undefined) {
    const grant = held.get(existing)
    if (grant) return Promise.resolve({ ...grant, reacquired: true })
  }
  if (req.signal?.aborted) return Promise.reject(new APIUserAbortError())
  if (mayAdmit()) {
    return Promise.resolve(admit(req, 0))
  }
  return new Promise<PermitGrant>((resolve, reject) => {
    const waiter: Waiter = { req, enqueuedAt: Date.now(), resolve, reject }
    if (req.signal !== undefined) {
      waiter.onAbort = (): void => {
        const at = waiters.indexOf(waiter)
        if (at !== -1) waiters.splice(at, 1)
        req.onWait?.(null)
        reject(new APIUserAbortError())
      }
      req.signal.addEventListener('abort', waiter.onAbort, { once: true })
    }
    waiters.push(waiter)
    req.onWait?.(seatWaitWords(seatWaitFacts()))
  })
}

export function releaseModelPermit(permitId: string): void {
  const grant = held.get(permitId)
  if (!grant) return
  held.delete(permitId)
  if (heldByCall.get(grant.callId) === permitId) heldByCall.delete(grant.callId)
  drainWaiters()
  respeakWaits()
}

export function releaseModelPermitByCall(callId: string): void {
  const permitId = heldByCall.get(callId)
  if (permitId !== undefined) releaseModelPermit(permitId)
}
