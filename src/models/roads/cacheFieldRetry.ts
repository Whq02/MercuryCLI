import { getSessionId } from '../../boot/process-state/processState.js'
import { passedOver } from '../../platform/errors/passedOver.js'
import { escapeRegExp } from '../../platform/text/strings.js'

const refusedFields = new Set<string>()
const QUALIFIERS = /\b(?:(not\s+(?:an?\s+)?(?:expected|one\s+of|supported|allowed|permitted|valid|accepted|available)|unsupported|unknown|unrecognized|unexpected|invalid|extra\s+inputs)|expected|one\s+of|supported|allowed|permitted|valid|accepted|available)\b/gi

const recordOf = (value: unknown): Record<string, unknown> | undefined => typeof value === 'object' && value !== null && !Array.isArray(value) ? value as Record<string, unknown> : undefined

function wordsRefuseField(words: unknown, field: string): boolean {
  if (typeof words !== 'string') return false
  const qualifiers = [...words.matchAll(QUALIFIERS)].map(match => ({ start: match.index, end: match.index + match[0].length, refusing: match[1] !== undefined }))
  const named = new RegExp(String.raw`(?<![\w-])${escapeRegExp(field)}(?![\w-])`, 'g')
  return [...words.matchAll(named)].some(({ index }) => (qualifiers.findLast(q => q.end <= index) ?? qualifiers.find(q => q.start >= index + field.length))?.refusing === true)
}

function refusalNamesField(text: string, field: string): boolean {
  let parsed: unknown
  try { parsed = JSON.parse(text) } catch { return wordsRefuseField(text, field) }
  const body = recordOf(parsed)
  const error = recordOf(body?.error)
  const param = [error?.param, body?.param].find(value => typeof value === 'string' && value !== '')
  if (param !== undefined) return param === field
  if (Array.isArray(body?.detail)) return body.detail.some(item => { const loc = recordOf(item)?.loc; return Array.isArray(loc) && loc.at(-1) === field })
  return [error?.message, body?.error, body?.message, body?.detail].some(words => wordsRefuseField(words, field))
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
