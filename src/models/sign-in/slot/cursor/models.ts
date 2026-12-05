import type { SignInIo, SignInModel } from '../signIn.js'
import { httpFault, unframed } from './frames.js'
import { API, clientHeaders, ROUTES } from './identity.js'
import { all, one, textOf } from './proto.js'

export interface UsableModel {
  id: string
  name: string
  maxMode: boolean
  model: SignInModel
}

const WINDOW = 200_000
const WIDE_WINDOW = 1_000_000
const REPLY = 64_000
const ONE_MILLION = /\b1m\b/i

function family(id: string): 'anthropic' | 'gemini' | 'openai' | undefined {
  if (/^(?:claude|anthropic)/i.test(id)) return 'anthropic'
  if (/^gemini/i.test(id)) return 'gemini'
  if (/^(?:gpt|o\d|codex)/i.test(id)) return 'openai'
  return undefined
}

function usableOf(details: Uint8Array): UsableModel | undefined {
  const id = textOf(one(details, 1)).trim()
  if (id === '') return undefined
  const names = [textOf(one(details, 4)), textOf(one(details, 5)), textOf(one(details, 3)), ...all(details, 6).map(alias => textOf(alias))].map(name => name.trim()).filter(Boolean)
  const maxMode = (one(details, 7)?.int ?? 0n) !== 0n
  const kind = family(id)
  const wide = [id, ...names].some(name => ONE_MILLION.test(name)) || (maxMode && (kind === 'anthropic' || kind === 'gemini'))
  return { id, name: names[0] ?? id, maxMode, model: { id, contextWindow: wide ? WIDE_WINDOW : WINDOW, maxOutputTokens: REPLY, images: kind !== undefined } }
}

export async function usableModels(io: SignInIo, token: string, signal?: AbortSignal): Promise<UsableModel[]> {
  const answer = await io.fetch(`${API}${ROUTES.models}`, {
    method: 'POST',
    headers: { ...clientHeaders(token, 'application/proto'), 'x-request-id': crypto.randomUUID() },
    body: new Uint8Array(0),
    ...(signal !== undefined ? { signal } : {}),
  })
  if (!answer.ok) throw new Error((await httpFault(answer)).message)
  const listed = new Map<string, UsableModel>()
  for (const entry of all(unframed(new Uint8Array(await answer.arrayBuffer())), 1)) {
    const usable = usableOf(entry.data)
    if (usable !== undefined) listed.set(usable.id, usable)
  }
  return [...listed.values()].sort((a, b) => a.id.localeCompare(b.id))
}
