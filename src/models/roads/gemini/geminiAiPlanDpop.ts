import { createHash, randomBytes, webcrypto } from 'node:crypto'

export interface GeminiAiPlanDpopKey {
  kty: 'EC'
  crv: 'P-256'
  x: string
  y: string
  d: string
}

const P256 = { name: 'ECDSA', namedCurve: 'P-256' } as const

export function geminiAiPlanDpopKeyOf(value: unknown): GeminiAiPlanDpopKey | undefined {
  if (typeof value !== 'object' || value === null) return undefined
  const { kty, crv, x, y, d } = value as Record<string, unknown>
  return kty === 'EC' && crv === 'P-256' && typeof x === 'string' && typeof y === 'string' && typeof d === 'string' ? { kty, crv, x, y, d } : undefined
}

export async function makeGeminiAiPlanDpopKey(): Promise<GeminiAiPlanDpopKey> {
  const pair = await webcrypto.subtle.generateKey(P256, true, ['sign', 'verify'])
  const key = geminiAiPlanDpopKeyOf(await webcrypto.subtle.exportKey('jwk', pair.privateKey))
  if (!key) throw new Error('no P-256 key could be made on this machine for the Google AI plan sign-in')
  return key
}

export function geminiAiPlanCodeJti(code: string): string {
  return createHash('sha256').update(code).digest('base64url')
}

export function geminiAiPlanRandomJti(): string {
  return randomBytes(24).toString('base64url')
}

function segment(value: unknown): string {
  return Buffer.from(JSON.stringify(value)).toString('base64url')
}

export async function signGeminiAiPlanDpopProof(key: GeminiAiPlanDpopKey, claims: { url: string; jti: string; iat: number; nonce?: string }): Promise<string> {
  const target = new URL(claims.url)
  const header = { typ: 'dpop+jwt', alg: 'ES256', jwk: { kty: key.kty, crv: key.crv, x: key.x, y: key.y } }
  const payload = { jti: claims.jti, htm: 'POST', htu: `${target.origin}${target.pathname}`, iat: claims.iat, ...(claims.nonce ? { nonce: claims.nonce } : {}) }
  const input = `${segment(header)}.${segment(payload)}`
  const signer = await webcrypto.subtle.importKey('jwk', key, P256, false, ['sign'])
  const signature = await webcrypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, signer, new TextEncoder().encode(input))
  return `${input}.${Buffer.from(signature).toString('base64url')}`
}
