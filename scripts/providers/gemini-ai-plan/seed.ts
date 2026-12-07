import { generateKeyPairSync } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { STAND_IN_CLIENT_ID, STAND_IN_CLIENT_SECRET, PLAN_SCOPE } from './google-stand-in.ts'

export const GEMINI_AI_PLAN_SEED_ENV = { MERCURY_GEMINI_AI_PLAN_CLIENT_ID: STAND_IN_CLIENT_ID, MERCURY_GEMINI_AI_PLAN_CLIENT_SECRET: STAND_IN_CLIENT_SECRET } as const

export type SeededKey = { kty: 'EC'; crv: 'P-256'; x: string; y: string; d: string }

export function seededDpopKey(): SeededKey {
  const jwk = generateKeyPairSync('ec', { namedCurve: 'P-256' }).privateKey.export({ format: 'jwk' })
  return { kty: 'EC', crv: 'P-256', x: String(jwk.x), y: String(jwk.y), d: String(jwk.d) }
}

export function seedGeminiAiPlanSignIn(home: string, opts: { accessToken: string; expiresAtMs: number; email?: string; refreshToken?: string; key?: SeededKey; nonce?: string; clientId?: string; preferred?: boolean }): { refreshToken: string; key: SeededKey } {
  const path = join(home, '.gemini-auth.json')
  const existing = existsSync(path) ? (JSON.parse(readFileSync(path, 'utf8')) as Record<string, unknown>) : { version: 1 }
  const key = opts.key ?? seededDpopKey()
  const refreshToken = opts.refreshToken ?? '1//fixture-ai-plan-seeded-refresh-token'
  const aiPlan = {
    tokens: { accessToken: opts.accessToken, refreshToken, accessTokenExpiresAtMs: opts.expiresAtMs, scope: `openid https://www.googleapis.com/auth/userinfo.email ${PLAN_SCOPE}` },
    subject: '1170000000000000fixture',
    ...(opts.email !== undefined ? { email: opts.email } : { email: 'ultra@example.invalid' }),
    clientId: opts.clientId ?? STAND_IN_CLIENT_ID,
    dpopKey: key,
    ...(opts.nonce ? { dpopNonce: opts.nonce } : {}),
  }
  mkdirSync(home, { recursive: true })
  writeFileSync(path, JSON.stringify({ ...existing, version: 1, aiPlan, ...(opts.preferred ? { preferredSource: 'ai-plan' } : {}) }, null, 2) + '\n', { mode: 0o600 })
  return { refreshToken, key }
}
