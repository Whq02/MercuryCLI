import { getApiFetch, getProxyFetchOptions } from '../../../platform/network/proxy.js'
import { normalizeModelStringForAPI } from '../../catalogue/engineModel.js'
import { COUNT_TIMEOUT_MS, CountAnswered, type DocumentCounter } from '../documentCount.js'
import { pdfBlockData } from '../pdfBlock.js'
import { getUserAgent } from '../requestHeaders.js'
import { resolveOpenaiRequestAuth } from './openaiAccounts.js'

export const countOpenaiDocuments: DocumentCounter = async (model, documents, signal, asking) => {
  const files = documents.flatMap(document => pdfBlockData(document) ?? [])
  if (files.length < documents.length) return { uncounted: 'Mercury asks OpenAI to count a PDF alone' }
  const auth = await resolveOpenaiRequestAuth({ signal })
  if (auth?.account.kind !== 'api-key') return { uncounted: 'OpenAI has no call that counts one for a ChatGPT sign-in' }
  asking()
  const response = await getApiFetch()(`${auth.baseUrl.replace(/\/$/, '')}/responses/input_tokens`, {
    method: 'POST',
    headers: { 'user-agent': getUserAgent(), ...auth.headers, 'content-type': 'application/json' },
    body: JSON.stringify({
      model: normalizeModelStringForAPI(model).trim().toLowerCase(),
      input: [{ role: 'user', content: files.map(data => ({ type: 'input_file', filename: 'document.pdf', file_data: `data:application/pdf;base64,${data}` })) }],
    }),
    signal: AbortSignal.any([signal, AbortSignal.timeout(COUNT_TIMEOUT_MS)]),
    ...getProxyFetchOptions(),
  })
  if (!response.ok) {
    await response.body?.cancel()
    throw new CountAnswered(response.status)
  }
  return ((await response.json()) as { input_tokens?: unknown }).input_tokens as number
}
