import { geminiKeyRoute } from '../../facts/pins/geminiPins.js'
import { getApiFetch, getProxyFetchOptions } from '../../../platform/network/proxy.js'
import { COUNT_TIMEOUT_MS, CountAnswered, type DocumentCounter } from '../documentCount.js'
import { compatDispatchModelId } from '../openaicompat/chat-call-model/lane.js'
import { pdfBlockData } from '../pdfBlock.js'
import { resolveGeminiRequestAuth } from './geminiAccounts.js'

export const countGeminiDocuments: DocumentCounter = async (model, documents, signal, asking) => {
  const files = documents.flatMap(document => pdfBlockData(document) ?? [])
  if (files.length < documents.length) return { uncounted: 'Mercury asks Gemini to count a PDF alone' }
  const auth = await resolveGeminiRequestAuth({ signal })
  if (auth?.account.kind !== 'api-key' && auth?.account.kind !== 'oauth') return { uncounted: 'Gemini has no call that counts one for this sign-in' }
  const id = compatDispatchModelId(model)
  const effective = auth.account.kind === 'api-key' ? geminiKeyRoute(id)?.id ?? id : id
  asking()
  const response = await getApiFetch()(`${auth.baseUrl}/models/${encodeURIComponent(effective)}:countTokens`, {
    method: 'POST',
    headers: { ...auth.headers, 'content-type': 'application/json' },
    body: JSON.stringify({ contents: [{ role: 'user', parts: files.map(data => ({ inlineData: { mimeType: 'application/pdf', data } })) }] }),
    signal: AbortSignal.any([signal, AbortSignal.timeout(COUNT_TIMEOUT_MS)]),
    redirect: 'manual',
    ...getProxyFetchOptions(),
  })
  if (!response.ok) {
    await response.body?.cancel()
    throw new CountAnswered(response.status)
  }
  return ((await response.json()) as { totalTokens?: unknown }).totalTokens as number
}
