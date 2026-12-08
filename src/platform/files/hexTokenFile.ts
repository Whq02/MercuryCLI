import { randomBytes } from 'node:crypto'
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import * as path from 'node:path'
import { passedOver } from '../errors/passedOver.js'

export type HexTokenOutcome =
  | { state: 'present'; token: string }
  | { state: 'absent' }
  | { state: 'unreadable'; path: string; error: string }

export function ensureHexTokenFile(file: string, override: string | undefined): string {
  if (override) return override
  if (existsSync(file)) {
    const existing = readFileSync(file, 'utf8').trim()
    if (/^[0-9a-f]{64}$/.test(existing)) return existing
  }
  const token = randomBytes(32).toString('hex')
  mkdirSync(path.dirname(file), { recursive: true })
  writeFileSync(file, token + '\n', { mode: 0o600 })
  chmodSync(file, 0o600)
  return token
}

export function readHexTokenFileOutcome(file: string, override: string | undefined): HexTokenOutcome {
  if (override) return { state: 'present', token: override }
  try {
    const existing = readFileSync(file, 'utf8').trim()
    return /^[0-9a-f]{64}$/.test(existing) ? { state: 'present', token: existing } : { state: 'absent' }
  } catch (error) {
    passedOver(error)
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { state: 'absent' }
    return { state: 'unreadable', path: file, error: error instanceof Error ? error.message : String(error) }
  }
}

export function presentHexToken(outcome: HexTokenOutcome): string | undefined {
  return outcome.state === 'present' ? outcome.token : undefined
}
