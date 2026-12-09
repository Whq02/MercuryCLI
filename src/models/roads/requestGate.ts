export type RequestFate = 'unread' | 'read' | 'streamed'

export interface RequestGate {
  sent(): void
  ended(fate: RequestFate): void
  another(): Promise<boolean>
}

const UNREAD_STATUSES: ReadonlySet<number> = new Set([400, 401, 403, 404, 413, 422, 429, 529])
const BEFORE_HEADERS_CODES: ReadonlySet<string> = new Set(['fetch-failed', 'first-byte-timeout'])

export function fateOfRefusal(status: number | undefined, neverReached: boolean): Exclude<RequestFate, 'streamed'> {
  return neverReached || (status !== undefined && UNREAD_STATUSES.has(status)) ? 'unread' : 'read'
}

export function fateOfFault(fault: { code: string; status?: number; inStream?: true; outage?: unknown }): RequestFate {
  if (fault.outage !== undefined) return 'unread'
  if (fault.inStream === true) return 'streamed'
  if (fault.status !== undefined && fault.status >= 400) return fateOfRefusal(fault.status, false)
  return BEFORE_HEADERS_CODES.has(fault.code) ? 'read' : 'streamed'
}
