import { costCredential } from '../usage/spendCredential.js'

const stated = new Map<string, number>()

function scopeOf(model: string): string {
  return `${model.trim().replace(/\[[^\]]*\]/g, '').toLowerCase()}\n${costCredential(model) ?? ''}`
}

export function noteProviderStatedWindow(model: string, limitTokens: number): boolean {
  if (!Number.isFinite(limitTokens) || limitTokens <= 0) return false
  const scope = scopeOf(model)
  const held = stated.get(scope)
  if (held !== undefined && held <= limitTokens) return false
  stated.set(scope, limitTokens)
  return true
}

export function providerStatedWindow(model: string): number | undefined {
  return stated.size === 0 ? undefined : stated.get(scopeOf(model))
}
