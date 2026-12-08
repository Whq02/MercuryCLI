import { getSessionId } from '../../boot/process-state/processState.js'
import { passedOver } from '../../platform/errors/passedOver.js'

const refusedFields = new Set<string>()
const FIELD_REFUSAL_WORDS = /unsupported|unknown|unrecognized|not allowed|not permitted|extra inputs|unexpected|invalid|not supported/i
const ACCEPTED_FIELDS = /\b(?:expected|one of|supported|allowed|valid|accepted|available)\b/i

const recordOf = (value: unknown): Record<string, unknown> | undefined => typeof value === 'object' && value !== null && !Array.isArray(value) ? value as Record<string, unknown> : undefined

function refusalNamesField(text: string, field: string): boolean {
  const offends = (words: unknown): boolean => typeof words === 'string' && words.split(ACCEPTED_FIELDS)[0]?.includes(field) === true && FIELD_REFUSAL_WORDS.test(text)
  let parsed: unknown
  try { parsed = JSON.parse(text) } catch { return offends(text) }
  const body = recordOf(parsed)
  const error = recordOf(body?.error)
  if (error?.param === field || body?.param === field) return true
  if (Array.isArray(body?.detail) && body.detail.some(item => { const loc = recordOf(item)?.loc; return Array.isArray(loc) && loc.at(-1) === field })) return true
  return [error?.message, body?.error, body?.message, body?.detail].some(offends)
}

async function fieldRefused(response: Response, field: string): Promise<boolean> {
  if (response.status !== 400 && response.status !== 422) return false
  const declared = Number(response.headers.get('content-length'))
  if (Number.isFinite(declared) && declared > 65_536) return false
  const reader = response.clone().body?.getReader()
  if (reader === undefined) return false
  const chunks: Uint8Array[] = []
  let size = 0
  try {
    for (;;) {
      const next = await reader.read()
      if (next.done) break
      size += next.value.byteLength
      if (size > 65_536) { void reader.cancel().catch(passedOver); return false }
      chunks.push(next.value)
    }
    return refusalNamesField(Buffer.concat(chunks).toString('utf8'), field)
  } catch (error) { passedOver(error); return false }
  finally { reader.releaseLock() }
}

export async function sendWithCacheField(input: { body: Record<string, unknown>; url: string; field: string; scope?: string }, send: (body: Record<string, unknown>) => Promise<Response>): Promise<Response> {
  if (input.body[input.field] === undefined) return send(input.body)
  const key = JSON.stringify([getSessionId(), input.url, input.field, input.scope ?? ''])
  const without = (): Record<string, unknown> => { const copy = { ...input.body }; delete copy[input.field]; return copy }
  if (refusedFields.has(key)) return send(without())
  const response = await send(input.body)
  if (!(await fieldRefused(response, input.field))) return response
  refusedFields.add(key)
  void response.body?.cancel().catch(passedOver)
  return send(without())
}
