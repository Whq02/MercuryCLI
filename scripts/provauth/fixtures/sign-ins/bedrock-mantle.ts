import { createHash, createHmac } from 'node:crypto'
import type { Seen, StandIn } from '../../lib/signInStandIn.ts'

const REGION = 'us-east-1'
const HOST = `bedrock-mantle.${REGION}.api.aws`
const KEY = 'walker-bedrock-mantle-typed-key-0001-zz'
export const AWS_KEYS = { id: 'AKIAWALKERMANTLE0001', secret: 'walker-bedrock-mantle-aws-secret-0001-zz', session: 'walker-bedrock-mantle-aws-session-0001-zz' }
const LISTED = ['openai.gpt-6.2-sol', 'openai.gpt-6.1-terra', 'openai.gpt-oss-120b', 'anthropic.claude-walker-5']
const SIGNED = /^AWS4-HMAC-SHA256 Credential=([^/]+)\/(\d{8})\/([^/]+)\/([^/]+)\/aws4_request, SignedHeaders=([a-z0-9;-]+), Signature=([0-9a-f]{64})$/
const refused = (message: string): Response => Response.json({ error: { code: 'invalid_api_key', message, param: null, type: 'permission_denied_error' } }, { status: 401 })
const forbidden = (message: string): Response => Response.json({ error: { code: 'access_denied', message, param: null, type: 'permission_denied_error' } }, { status: 403 })

const hash = (text: string): string => createHash('sha256').update(text, 'utf8').digest('hex')
const mac = (key: string | Buffer, text: string): Buffer => createHmac('sha256', key).update(text, 'utf8').digest()
const escaped = (text: string): string => encodeURIComponent(text).replace(/[!'()*]/g, char => `%${char.charCodeAt(0).toString(16).toUpperCase()}`)
const whenOf = (stamp: string): number => Date.parse(`${stamp.slice(0, 4)}-${stamp.slice(4, 6)}-${stamp.slice(6, 8)}T${stamp.slice(9, 11)}:${stamp.slice(11, 13)}:${stamp.slice(13, 15)}Z`)

function signatureFault(seen: Seen): string | undefined {
  const [, id, day = '', region, service, names = '', signature] = SIGNED.exec(seen.headers.get('authorization') ?? '') ?? []
  if (id === undefined) return 'the authorization is not AWS4-HMAC-SHA256 in the shape AWS reads'
  if (id !== AWS_KEYS.id) return `${id} is not an access key the walker knows`
  if (region !== REGION || service !== 'bedrock-mantle') return `the credential scope names ${region}/${service}, not ${REGION}/bedrock-mantle`
  const stamp = seen.headers.get('x-amz-date') ?? ''
  if (!stamp.startsWith(day) || !(Math.abs(whenOf(stamp) - Date.now()) < 300_000)) return `x-amz-date ${stamp} is not now`
  const payload = hash(seen.body)
  if (seen.headers.get('x-amz-content-sha256') !== payload) return 'x-amz-content-sha256 is not the hash of the body'
  const signed = names.split(';')
  const session = seen.headers.get('x-amz-security-token')
  const unsigned = ['host', 'x-amz-date', 'x-amz-content-sha256', ...(seen.headers.has('content-type') ? ['content-type'] : []), ...(session === null ? [] : ['x-amz-security-token'])].filter(name => !signed.includes(name))
  if (unsigned.length > 0) return `SignedHeaders leaves out ${unsigned.join(', ')}`
  if (session !== null && session !== AWS_KEYS.session) return 'x-amz-security-token is not the session the walker knows'
  const value = (name: string): string => (name === 'host' ? seen.host : (seen.headers.get(name) ?? '').trim().replace(/\s+/g, ' '))
  const query = [...seen.query].map(([name, word]) => `${escaped(name)}=${escaped(word)}`).sort().join('&')
  const canonical = [seen.method, seen.path.split('/').map(escaped).join('/'), query, signed.map(name => `${name}:${value(name)}\n`).join(''), names, payload].join('\n')
  const key = mac(mac(mac(mac(`AWS4${AWS_KEYS.secret}`, day), REGION), 'bedrock-mantle'), 'aws4_request')
  const expected = mac(key, ['AWS4-HMAC-SHA256', stamp, `${day}/${REGION}/bedrock-mantle/aws4_request`, hash(canonical)].join('\n')).toString('hex')
  return expected === signature ? undefined : 'the signature is not what the walker gets signing the request again with the secret it knows'
}

export const standIn: StandIn = {
  id: 'bedrock-mantle',
  typed: { road: 'key', region: ' US-East-1 ', key: KEY },
  env: { AWS_REGION: REGION },
  shared: { AWS_ACCESS_KEY_ID: AWS_KEYS.id, AWS_SECRET_ACCESS_KEY: AWS_KEYS.secret, AWS_SESSION_TOKEN: AWS_KEYS.session },
  isTurn: seen => seen.method === 'POST' && seen.path === '/openai/v1/responses',
  answer(seen, state, tools) {
    if (seen.host === 'console.aws.amazon.com') return new Response('<title>Amazon Bedrock</title>', { headers: { 'content-type': 'text/html' } })
    if (seen.host !== HOST) return undefined
    const authorization = seen.headers.get('authorization') ?? ''
    if (authorization.startsWith('AWS4-HMAC-SHA256 ')) {
      const fault = signatureFault(seen) ?? (state.rejected.has(AWS_KEYS.id) ? 'the walker refuses these keys' : undefined)
      if (fault !== undefined) return forbidden(fault)
    } else {
      const bearer = tools.bearer(seen)
      if (bearer === undefined) return refused("Missing 'authorization' or 'x-api-key' header")
      if (bearer !== KEY || state.rejected.has(bearer)) return refused('the walker refuses this key')
    }
    if (seen.path === '/v1/models' && seen.method === 'GET') return Response.json({ object: 'list', data: LISTED.map(id => ({ id, object: 'model', created: 0, owned_by: 'walker' })) })
    if (seen.path === '/openai/v1/responses' && seen.method === 'POST') {
      const model = (JSON.parse(seen.body) as { model?: unknown }).model
      return typeof model === 'string' && model.startsWith('openai.gpt-') ? tools.chat(seen) : Response.json({ error: { message: `model ${String(model)} isn't supported on this route` } }, { status: 400 })
    }
    return undefined
  },
}
