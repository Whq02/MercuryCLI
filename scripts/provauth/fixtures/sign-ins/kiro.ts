import { crc32 } from 'node:zlib'
import type { Seen, StandIn } from '../../lib/signInStandIn.ts'

const OIDC = 'oidc.eu-west-1.amazonaws.com'
const PORTAL = 'walker.awsapps.com'
const PROFILE_US = 'arn:aws:codewhisperer:us-east-1:123456789012:profile/WALKERUS1'
const PROFILE_EU = 'arn:aws:codewhisperer:eu-central-1:123456789012:profile/WALKEREU1'
const USER_CODE = 'WALK-KIRO'
const KEY = 'ksk_walker-kiro-key-0001-zz'
const LISTED = ['claude-sonnet-5.5', 'qwen3-coder-next']
const UTF8 = new TextEncoder()

let clientSecret: string | undefined
let deviceCode: string | undefined
const access = new Set<string>()
const refresh = new Set<string>()

function frame(headers: Record<string, string>, payload: unknown): Buffer {
  const block = Buffer.concat(
    Object.entries(headers).map(([name, value]) => {
      const named = UTF8.encode(name)
      const valued = UTF8.encode(value)
      const out = Buffer.alloc(4 + named.length + valued.length)
      out.writeUInt8(named.length, 0)
      out.set(named, 1)
      out.writeUInt8(7, 1 + named.length)
      out.writeUInt16BE(valued.length, 2 + named.length)
      out.set(valued, 4 + named.length)
      return out
    }),
  )
  const body = UTF8.encode(JSON.stringify(payload))
  const total = 16 + block.length + body.length
  const out = Buffer.alloc(total)
  out.writeUInt32BE(total, 0)
  out.writeUInt32BE(block.length, 4)
  out.writeUInt32BE(crc32(out.subarray(0, 8)) >>> 0, 8)
  out.set(block, 12)
  out.set(body, 12 + block.length)
  out.writeUInt32BE(crc32(out.subarray(0, total - 4)) >>> 0, total - 4)
  return out
}

function event(type: string, payload: unknown): Buffer {
  return frame({ ':message-type': 'event', ':event-type': type, ':content-type': 'application/json' }, payload)
}

function streamed(bytes: Buffer): Response {
  let at = 0
  return new Response(
    new ReadableStream<Uint8Array>({
      pull(controller) {
        if (at >= bytes.length) return controller.close()
        controller.enqueue(new Uint8Array(bytes.subarray(at, at + 7)))
        at += 7
      },
    }),
    { headers: { 'content-type': 'application/vnd.amazon.eventstream' } },
  )
}

function json(seen: Seen): Record<string, any> {
  try {
    return JSON.parse(seen.body)
  } catch {
    return {}
  }
}

function tokens(state: { shortLived: boolean }, mint: (kind: string) => string, kept?: string): Response {
  const accessToken = mint('access')
  const refreshToken = kept ?? mint('refresh')
  access.add(accessToken)
  refresh.add(refreshToken)
  return Response.json({ accessToken, refreshToken, expiresIn: state.shortLived ? 60 : 3600, tokenType: 'Bearer' })
}

function turnFault(seen: Seen, profileArn: string | undefined): string | undefined {
  const body = json(seen)
  const current = body.conversationState?.currentMessage?.userInputMessage
  if (seen.headers.get('x-amz-target') !== 'AmazonCodeWhispererStreamingService.GenerateAssistantResponse' || seen.headers.get('content-type') !== 'application/x-amz-json-1.0') return 'the request is not GenerateAssistantResponse in AWS JSON 1.0'
  if (body.profileArn !== profileArn) return `profileArn is ${String(body.profileArn)}, not ${profileArn ?? 'absent, as a key has no profile'}`
  if (current?.origin !== 'KIRO_CLI' || !LISTED.includes(current.modelId) || typeof body.conversationState?.conversationId !== 'string') return 'the current message lacks its origin, a listed model or the conversation'
  if (!(current.userInputMessageContext?.tools ?? []).some((tool: any) => tool.toolSpecification?.name === 'WarmthEcho' && typeof tool.toolSpecification.inputSchema?.json === 'object')) return 'the WarmthEcho tool is not declared'
  if (typeof current.content !== 'string' || !current.content.includes('Call the echo tool with hello.')) return 'the user words are not in the current message'
  return undefined
}

export const standIn: StandIn = {
  id: 'kiro',
  typed: { method: 'idc', startUrl: 'https://walker.awsapps.com/start', oidcRegion: 'eu-west-1', profile: PROFILE_EU },
  shared: { KIRO_API_KEY: KEY, KIRO_API_REGION: 'eu-central-1' },
  isTurn: seen => seen.method === 'POST' && seen.host.startsWith('runtime.'),
  answer(seen, state, tools) {
    const body = json(seen)
    if (seen.host === OIDC && seen.method === 'POST' && seen.path === '/client/register') {
      if (body.clientName !== 'Kiro CLI' || body.clientType !== 'public') return Response.json({ error: 'invalid_request' }, { status: 400 })
      clientSecret = tools.mint('client-secret')
      return Response.json({ clientId: 'walker-kiro-client', clientSecret, clientIdIssuedAt: 1, clientSecretExpiresAt: 2 })
    }
    if (seen.host === OIDC && seen.method === 'POST' && seen.path === '/device_authorization') {
      if (body.clientSecret !== clientSecret || body.startUrl !== 'https://walker.awsapps.com/start') return Response.json({ error: 'invalid_client' }, { status: 401 })
      deviceCode = tools.mint('device')
      return Response.json({ deviceCode, userCode: USER_CODE, verificationUri: `https://${PORTAL}/start/#/device`, verificationUriComplete: `https://${PORTAL}/start/#/device?user_code=${USER_CODE}`, interval: 1, expiresIn: 600 })
    }
    if (seen.host === PORTAL && seen.method === 'GET' && seen.path === '/start/') {
      state.approved = true
      return new Response('the AWS page that takes the code')
    }
    if (seen.host === OIDC && seen.method === 'POST' && seen.path === '/token') {
      if (body.clientId !== 'walker-kiro-client' || body.clientSecret !== clientSecret) return Response.json({ error: 'invalid_client' }, { status: 401 })
      if (body.grantType === 'urn:ietf:params:oauth:grant-type:device_code') {
        if (body.deviceCode !== deviceCode) return Response.json({ error: 'expired_token' }, { status: 400 })
        if (!state.approved) return Response.json({ error: 'authorization_pending', error_description: 'not yet' }, { status: 400 })
        return tokens(state, tools.mint)
      }
      if (body.grantType === 'refresh_token') {
        if (state.ended || !refresh.has(body.refreshToken)) return Response.json({ error: 'invalid_grant', error_description: 'the grant has ended' }, { status: 400 })
        return tokens(state, tools.mint, body.refreshToken)
      }
      return Response.json({ error: 'unsupported_grant_type' }, { status: 400 })
    }
    const bearer = tools.bearer(seen)
    const keyed = bearer === KEY && seen.headers.get('tokentype') === 'API_KEY' && !state.rejected.has(KEY)
    const signedIn = bearer !== undefined && access.has(bearer) && !state.rejected.has(bearer) && seen.headers.get('tokentype') === null
    const refused = (): Response => Response.json({ __type: 'com.amazon.aws.codewhisperer#UnauthorizedException', message: 'The bearer token is not valid.' }, { status: 401 })
    const management = /^management\.(us-east-1|eu-central-1)\.kiro\.dev$/.exec(seen.host)?.[1]
    if (management !== undefined && seen.method === 'POST' && seen.path === '/') {
      if (!keyed && !signedIn) return refused()
      const target = seen.headers.get('x-amz-target')
      if (target === 'AmazonCodeWhispererService.ListAvailableProfiles' && signedIn) return Response.json({ profiles: [management === 'us-east-1' ? { arn: PROFILE_US, profileName: 'Walker US' } : { arn: PROFILE_EU, profileName: 'Walker EU' }] })
      if (target === 'KiroControlPlaneBearerService.ListAvailableModels' && management === 'eu-central-1' && body.profileArn === (keyed ? undefined : PROFILE_EU) && body.origin === 'KIRO_CLI') {
        if (body.nextToken === undefined) {
          return Response.json({
            models: [{ modelId: 'claude-sonnet-5.5', modelName: 'Claude Sonnet 5.5', tokenLimits: { maxInputTokens: 1000000, maxOutputTokens: 64000 }, supportedInputTypes: ['TEXT', 'IMAGE'], additionalModelRequestFieldsSchema: { type: 'object', properties: { thinking: { type: 'object', properties: { type: { type: 'string', enum: ['adaptive', 'disabled'] } } }, output_config: { type: 'object', properties: { effort: { type: 'string', enum: ['low', 'medium', 'high', 'max'], default: 'high' } } } } }, rateUnit: 'Credit', rateMultiplier: 1.3 }],
            nextToken: 'walker-page-2',
          })
        }
        return Response.json({ models: [{ modelId: 'qwen3-coder-next', modelName: 'Qwen3 Coder Next', tokenLimits: { maxInputTokens: 262144, maxOutputTokens: 65536 }, supportedInputTypes: ['TEXT'] }, { modelId: 'walker-without-limits' }] })
      }
      return Response.json({ __type: 'ValidationException', message: `the stand-in has no answer for ${String(target)} in ${management}` }, { status: 400 })
    }
    if (seen.host === 'runtime.eu-central-1.kiro.dev' && seen.method === 'POST' && seen.path === '/') {
      if (!keyed && !signedIn) return refused()
      const fault = turnFault(seen, keyed ? undefined : PROFILE_EU)
      if (fault !== undefined) return Response.json({ __type: 'com.amazon.aws.codewhisperer#ValidationException', message: fault }, { status: 400 })
      return streamed(
        Buffer.concat([
          event('initial-response', { conversationId: body.conversationState.conversationId }),
          event('reasoningContentEvent', { text: 'The user wants the echo tool.' }),
          event('assistantResponseEvent', { content: 'Calling it.' }),
          event('toolUseEvent', { toolUseId: 'tooluse_walker_1', name: 'WarmthEcho', input: '{"text":' }),
          event('toolUseEvent', { toolUseId: 'tooluse_walker_1', name: 'WarmthEcho', input: '"hello"}' }),
          event('toolUseEvent', { toolUseId: 'tooluse_walker_1', name: 'WarmthEcho', stop: true }),
          event('contextUsageEvent', { contextUsagePercentage: 1.5 }),
          event('meteringEvent', { unit: 'credit', usage: 0.01 }),
          event('metadataEvent', { tokenUsage: { uncachedInputTokens: 30, outputTokens: 12, cacheReadInputTokens: 0, cacheWriteInputTokens: 0 } }),
        ]),
      )
    }
    return undefined
  },
}
