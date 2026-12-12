import { createCipheriv, createECDH, createHmac, createPrivateKey, ECDH, generateKeyPairSync, hkdfSync, randomBytes, sign } from 'node:crypto'
import { z } from 'zod'
import { phoneFile } from './state.ts'

const SUBJECT = 'https://mercury-cli.ai/'
const CURVE = 'prime256v1'
const encoded = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url')
const bytes = (value: string) => Buffer.from(value, 'base64url')
const keyBytes = (length: number) => z.string().refine(value => {
  const raw = bytes(value)
  return raw.length === length && raw.toString('base64url') === value
})

export const subscription = z.object({
  endpoint: z.string().refine(value => {
    if (!URL.canParse(value)) return false
    const url = new URL(value)
    const host = url.hostname
    const known = host.endsWith('.push.apple.com') || host === 'fcm.googleapis.com' || host === 'updates.push.services.mozilla.com'
    return known && url.protocol === 'https:' && !url.port && !url.username && !url.password && !url.hash && url.pathname.length > 1
  }),
  keys: z.object({
    auth: keyBytes(16),
    p256dh: keyBytes(65).refine(value => {
      try {
        const point = bytes(value)
        return point[0] === 4 && ECDH.convertKey(point, CURVE).equals(point)
      } catch {
        return false
      }
    }),
  }),
})

type Subscription = z.infer<typeof subscription>

export type Notice = { readonly chat: string; readonly ask: string; readonly expires: string | null }

function encrypt({ keys }: Subscription, message: Buffer): Buffer {
  const receiver = bytes(keys.p256dh)
  const sender = createECDH(CURVE)
  const point = sender.generateKeys()
  const info = Buffer.concat([Buffer.from('WebPush: info\0'), receiver, point])
  const ikm = hkdfSync('sha256', sender.computeSecret(receiver), bytes(keys.auth), info, 32)
  const salt = randomBytes(16)
  const key = hkdfSync('sha256', ikm, salt, 'Content-Encoding: aes128gcm\0', 16)
  const nonce = hkdfSync('sha256', ikm, salt, 'Content-Encoding: nonce\0', 12)
  const cipher = createCipheriv('aes-128-gcm', Buffer.from(key), Buffer.from(nonce))
  const header = Buffer.alloc(5)
  header.writeUInt32BE(4096)
  header[4] = point.length
  return Buffer.concat([salt, header, point, cipher.update(message), cipher.update(Buffer.from([2])), cipher.final(), cipher.getAuthTag()])
}

export function webPush(folder: string) {
  const stored = phoneFile<string | null>(folder, 'push-key.json', value => z.string().parse(value), null)
  if (!stored.get()) {
    const { privateKey } = generateKeyPairSync('ec', { namedCurve: CURVE })
    stored.set(privateKey.export({ type: 'pkcs8', format: 'pem' }).toString())
  }
  const key = createPrivateKey(stored.get()!)
  const { x, y } = key.export({ format: 'jwk' })
  const publicKey = Buffer.concat([Buffer.from([4]), bytes(x!), bytes(y!)]).toString('base64url')
  const tokens = new Map<string, { authorization: string; exp: number }>()
  function authorization(aud: string): string {
    const now = Math.floor(Date.now() / 1000)
    const prior = tokens.get(aud)
    if (prior && prior.exp > now + 60) return prior.authorization
    const exp = now + 12 * 3600
    const jwt = `${encoded({ typ: 'JWT', alg: 'ES256' })}.${encoded({ aud, exp, sub: SUBJECT })}`
    const signature = sign('sha256', Buffer.from(jwt), { key, dsaEncoding: 'ieee-p1363' })
    const authorization = `vapid t=${jwt}.${signature.toString('base64url')}, k=${publicKey}`
    tokens.set(aud, { authorization, exp })
    return authorization
  }
  async function send(to: Subscription, { chat, ask, expires }: Notice, signal: AbortSignal) {
    const ttl = expires === null ? 3600 : Math.min(3600, Math.floor((Date.parse(expires) - Date.now()) / 1000))
    if (!(ttl > 0)) return 'expired'
    const body = encrypt(to, Buffer.from(JSON.stringify({ chat, ask })))
    if (body.length > 4096) return 'failed'
    const response = await fetch(to.endpoint, {
      method: 'POST', redirect: 'error', signal: AbortSignal.any([signal, AbortSignal.timeout(8000)]),
      headers: {
        Authorization: authorization(new URL(to.endpoint).origin),
        'Content-Type': 'application/octet-stream',
        'Content-Encoding': 'aes128gcm',
        TTL: String(ttl), Urgency: 'high',
        Topic: createHmac('sha256', bytes(to.keys.auth)).update(chat).digest('base64url').slice(0, 32),
      },
      body: new Uint8Array(body),
    })
    await response.body?.cancel()
    if (response.status === 410 || response.status === 404) return 'gone'
    return response.status === 201 ? 'accepted' : 'failed'
  }
  return { publicKey, send }
}
