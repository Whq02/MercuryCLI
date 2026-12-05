import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { StandIn } from '../../lib/signInStandIn.ts'

const PROJECT = 'walker-project'
const CLIENT = { id: 'walker-gcloud-client', secret: 'walker-google-vertex-client-secret-0001-zz', refresh: 'walker-google-vertex-file-refresh-0001-zz' }
const GCLOUD_TOKEN = 'walker-google-vertex-gcloud-token-0001-zz'
const folder = mkdtempSync(join(tmpdir(), 'walker-google-vertex-'))
const file = join(folder, 'application_default_credentials.json')
writeFileSync(file, JSON.stringify({ type: 'authorized_user', client_id: CLIENT.id, client_secret: CLIENT.secret, refresh_token: CLIENT.refresh, quota_project_id: PROJECT }), { mode: 0o600 })
process.once('exit', () => rmSync(folder, { recursive: true, force: true }))

const minted = new Set<string>()
const TURN = new RegExp(`^/v1/projects/${PROJECT}/locations/global/publishers/google/models/[^/]+:streamGenerateContent$`)
const googleError = (status: number, message: string, reason: string): Response => Response.json({ error: { code: status, message, status: reason } }, { status })

export const standIn: StandIn = {
  id: 'google-vertex',
  typed: { road: 'adc', project: '', location: ' Global ' },
  env: { GOOGLE_APPLICATION_CREDENTIALS: file, GOOGLE_CLOUD_PROJECT: PROJECT },
  shared: { CLOUDSDK_AUTH_ACCESS_TOKEN: GCLOUD_TOKEN },
  isTurn: seen => seen.method === 'POST' && TURN.test(seen.path),
  answer(seen, state, tools) {
    if (seen.host === 'oauth2.googleapis.com' && seen.path === '/token' && seen.method === 'POST') {
      const form = new URLSearchParams(seen.body)
      if (form.get('grant_type') !== 'refresh_token' || form.get('client_id') !== CLIENT.id || form.get('client_secret') !== CLIENT.secret || form.get('refresh_token') !== CLIENT.refresh) return Response.json({ error: 'invalid_client' }, { status: 401 })
      if (state.ended) return Response.json({ error: 'invalid_grant', error_description: 'the walker has ended this grant' }, { status: 400 })
      const accessToken = tools.mint('access')
      minted.add(accessToken)
      return Response.json({ access_token: accessToken, expires_in: state.shortLived ? 60 : 3599, token_type: 'Bearer', scope: 'https://www.googleapis.com/auth/cloud-platform' })
    }
    if (seen.host !== 'aiplatform.googleapis.com' || !TURN.test(seen.path) || seen.method !== 'POST') return undefined
    const bearer = tools.bearer(seen)
    if (bearer === undefined || !(minted.has(bearer) || bearer === GCLOUD_TOKEN) || state.rejected.has(bearer)) return googleError(401, 'Request had invalid authentication credentials.', 'UNAUTHENTICATED')
    const asked = JSON.parse(seen.body) as { contents?: unknown; tools?: { functionDeclarations?: { name?: string }[] }[] }
    const declared = (asked.tools ?? []).flatMap(tool => tool.functionDeclarations ?? []).some(declaration => declaration.name === 'WarmthEcho')
    if (!Array.isArray(asked.contents) || !declared) return googleError(400, 'the walker answers only a Gemini request that declares WarmthEcho', 'INVALID_ARGUMENT')
    const frame = { candidates: [{ index: 0, content: { role: 'model', parts: [{ functionCall: { name: 'WarmthEcho', args: { text: 'hello' } } }] }, finishReason: 'STOP' }], usageMetadata: { promptTokenCount: 12, candidatesTokenCount: 4, totalTokenCount: 16 } }
    return new Response(`data: ${JSON.stringify(frame)}\r\n\r\n`, { headers: { 'content-type': 'text/event-stream' } })
  },
}
