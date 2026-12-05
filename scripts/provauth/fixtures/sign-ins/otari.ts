import type { StandIn } from '../../lib/signInStandIn.ts'

const KEY = 'walker-otari-key-0001-zz'
const US = 'api.otari.ai'
const EU = 'eu.api.otari.ai'

export const standIn: StandIn = {
  id: 'otari',
  typed: { region: 'us', key: KEY },
  isTurn: seen => seen.method === 'POST' && seen.path === '/api/v1/chat/completions',
  answer(seen, state, tools) {
    if (seen.host === 'otari.ai' && seen.method === 'GET') return new Response('the API keys page of a workspace')
    if (seen.host !== US && seen.host !== EU) return undefined
    const bearer = tools.bearer(seen)
    if (bearer !== KEY || state.rejected.has(bearer)) return Response.json({ detail: 'Invalid API key' }, { status: 401 })
    if (seen.host === US) return Response.json({ detail: `This key belongs to the region at ${EU}; send it there.` }, { status: 421 })
    if (seen.path === '/api/v1/models' && seen.method === 'GET') {
      return Response.json({
        object: 'list',
        data: [
          { id: 'deepseek/deepseek-v4.1-flash', context_window: 1048576, max_output_tokens: 393216, architecture: { input_modalities: ['text'], output_modalities: ['text'] }, reasoning: { supported_efforts: ['low', 'high'] } },
          { id: 'openai/text-embedding-3-small', context_window: 8191, architecture: { input_modalities: ['text'], output_modalities: ['text'] } },
          { id: 'google/imagen-5', architecture: { input_modalities: ['text', 'image'], output_modalities: ['image'] } },
        ],
      })
    }
    if (seen.path === '/api/v1/chat/completions' && seen.method === 'POST') return tools.chat(seen)
    return undefined
  },
}
