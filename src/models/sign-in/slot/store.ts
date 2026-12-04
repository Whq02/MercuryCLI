import { readdirSync, statSync, unlinkSync } from 'node:fs'
import { join } from 'node:path'
import { getAuthConfigHomeDir } from '../../../platform/environment/envUtils.js'
import { hostEnv } from '../../../platform/environment/hostEnv.js'
import { getErrnoCode, isENOENT } from '../../../platform/errors/errors.js'
import type { CompatEndpoint } from '../../../platform/settings/compatEndpoints.js'
import { isDurableTempName } from '../../../platform/substrate/durablePublish.js'
import { refuseProofWriteIntoAccountStore } from '../../roads/proofHomeGuard.js'
import { probeCredentialJson, publishAuthScopedJson } from '../account-ledger/providerSecrets.js'
import { noteCredentialChange } from '../account-ledger/signInLedger.js'
import { signInOf, signInStoreName } from './list.js'
import type { Login, SignIn, SignInEnv, SignInWire } from './signIn.js'
import { signInOn } from './switch.js'

const WHO_CEILING = 256
const CONTROL_CHARACTER = /[\x00-\x1f\x7f]/

interface StoredSignIn {
  login: Login
  borrowed: boolean
  since: number
}

type StoredStanding = ({ state: 'signed-in' | 'ended'; source: 'stored' } & StoredSignIn) | { state: 'absent' }

type Unused = { envName: string; lacks: string }

type StandingSignIn = (StoredStanding & { unused?: Unused }) | { state: 'signed-in'; source: 'env'; login: Login; envName: string; borrowed: false }

export function signInStorePath(id: string): string {
  return join(getAuthConfigHomeDir(), signInStoreName(id))
}

function wordsOf(value: unknown): Record<string, string> | undefined {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return undefined
  const words: Record<string, string> = {}
  for (const [name, word] of Object.entries(value)) if (typeof word === 'string') words[name] = word
  return Object.keys(words).length > 0 ? words : undefined
}

function nameOf(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  const name = value.trim()
  return name !== '' && name.length < WHO_CEILING && !CONTROL_CHARACTER.test(name) ? name : undefined
}

export function loginOf(value: unknown): Login | undefined {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return undefined
  const row = value as Record<string, unknown>
  if (typeof row.accessToken !== 'string' || row.accessToken.trim() === '') return undefined
  const who = nameOf(row.who)
  const fields = wordsOf(row.fields)
  const secrets = wordsOf(row.secrets)
  return {
    accessToken: row.accessToken,
    ...(typeof row.refreshToken === 'string' ? { refreshToken: row.refreshToken } : {}),
    ...(typeof row.expiresAtMs === 'number' && Number.isFinite(row.expiresAtMs) && row.expiresAtMs > 0 ? { expiresAtMs: row.expiresAtMs } : {}),
    ...(who !== undefined ? { who } : {}),
    ...(fields !== undefined ? { fields } : {}),
    ...(secrets !== undefined ? { secrets } : {}),
  }
}

export function storedSignIn(id: string): StoredSignIn | undefined {
  const path = signInStorePath(id)
  if (statSync(path, { throwIfNoEntry: false }) === undefined) return undefined
  const probe = probeCredentialJson(path)
  if (probe.state !== 'ok') return undefined
  const login = loginOf(probe.file.login)
  return login === undefined ? undefined : { login, borrowed: probe.file.borrowed === true, since: typeof probe.file.since === 'number' ? probe.file.since : 0 }
}

export function writeSignIn(id: string, login: Login, signedIn?: { borrowed: boolean }): void {
  publishAuthScopedJson(signInStoreName(id), file => ({
    version: 1,
    since: signedIn === undefined && typeof file.since === 'number' ? file.since : Date.now(),
    login,
    ...((signedIn?.borrowed ?? file.borrowed === true) ? { borrowed: true } : {}),
  }))
}

export function forgetSignIn(id: string): boolean {
  const home = getAuthConfigHomeDir()
  refuseProofWriteIntoAccountStore(home, `the sign-in ${id}`)
  const name = signInStoreName(id)
  const aside = `${name.slice(0, -'-auth.json'.length)}.corrupt.`
  let names: string[]
  try {
    names = readdirSync(home)
  } catch (error) {
    if (isENOENT(error)) return false
    throw error
  }
  const copies = names.filter(entry => entry === name || (entry.startsWith(aside) && entry.endsWith('-auth.json')) || (entry.startsWith(`.${name}.`) && isDurableTempName(entry)))
  for (const entry of copies) {
    try {
      unlinkSync(join(home, entry))
    } catch (error) {
      if (isENOENT(error)) continue
      const code = getErrnoCode(error) ?? 'EUNKNOWN'
      throw Object.assign(new Error(`${join(home, entry)} could not be removed (${code}); the sign-in is still stored there. Close what holds the file, then sign out again.`), { code })
    }
  }
  if (copies.length > 0) noteCredentialChange()
  return copies.includes(name)
}

export function declaredEnv(signIn: Pick<SignIn, 'env' | 'sharedEnv' | 'plainEnv'>, env: SignInEnv): SignInEnv {
  const declared: Record<string, string> = {}
  for (const name of [...(signIn.env ?? []), ...(signIn.sharedEnv ?? []), ...(signIn.plainEnv ?? [])]) {
    const value = env[name]
    if (value !== undefined) declared[name] = value
  }
  return declared
}

function ambientSignIn(signIn: SignIn, env: SignInEnv): { login: Login; envName: string } | Unused | undefined {
  const declared = declaredEnv(signIn, env)
  if (signIn.ambient !== undefined) return signIn.ambient(declared)
  for (const envName of [...(signIn.env ?? []), ...(signIn.sharedEnv ?? [])]) {
    const accessToken = declared[envName]?.trim()
    if (accessToken) return { login: { accessToken }, envName }
  }
  return undefined
}

export function storedStanding(signIn: SignIn, now: number = Date.now()): StoredStanding {
  const stored = signInOn(signIn) ? storedSignIn(signIn.id) : undefined
  if (stored === undefined) return { state: 'absent' }
  const spent = stored.login.refreshToken === '' || (signIn.refresh === undefined && stored.login.expiresAtMs !== undefined && stored.login.expiresAtMs <= now)
  return { state: spent ? 'ended' : 'signed-in', source: 'stored', ...stored }
}

export function standingSignIn(signIn: SignIn, env: SignInEnv = hostEnv(), now: number = Date.now()): StandingSignIn {
  if (!signInOn(signIn)) return { state: 'absent' }
  const ambient = ambientSignIn(signIn, env)
  if (ambient !== undefined && 'login' in ambient) return { state: 'signed-in', source: 'env', login: ambient.login, envName: ambient.envName, borrowed: false }
  const stored = storedStanding(signIn, now)
  return ambient === undefined ? stored : { ...stored, unused: ambient }
}

export function signedInWords(signIn: Pick<SignIn, 'borrows'>, standing: { login: Login; borrowed: boolean }): string {
  if (standing.borrowed) return `using ${signIn.borrows?.whose ?? 'another tool'}'s login`
  return standing.login.who === undefined ? 'signed in' : `signed in as ${standing.login.who}`
}

function wireOf(signIn: SignIn, env: SignInEnv): SignInWire | undefined {
  if (signIn.wire === undefined || signIn.into !== undefined) return undefined
  const standing = standingSignIn(signIn, env)
  return standing.state === 'absent' ? undefined : signIn.wire(standing.login)
}

export function standingWire(id: string, env: SignInEnv = hostEnv()): SignInWire | undefined {
  const signIn = signInOf(id)
  return signIn === undefined ? undefined : wireOf(signIn, env)
}

export function signInEndpoint(signIn: SignIn, env: SignInEnv): CompatEndpoint | undefined {
  const wire = wireOf(signIn, env)
  if (wire === undefined) return undefined
  return { name: signIn.id, named: true, builtIn: true, baseUrl: wire.baseUrl, label: signIn.label, models: [], dialect: wire.dialect, ...(wire.headers ? { headers: { ...wire.headers } } : {}) }
}
