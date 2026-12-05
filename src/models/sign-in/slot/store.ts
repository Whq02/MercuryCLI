import { readdirSync, statSync, unlinkSync } from 'node:fs'
import { join } from 'node:path'
import { getAuthConfigHomeDir } from '../../../platform/environment/envUtils.js'
import { hostEnv } from '../../../platform/environment/hostEnv.js'
import { getErrnoCode, isENOENT } from '../../../platform/errors/errors.js'
import type { CompatEndpoint } from '../../../platform/settings/compatEndpoints.js'
import { isDurableTempName } from '../../../platform/substrate/durablePublish.js'
import { refuseProofWriteIntoAccountStore } from '../../roads/proofHomeGuard.js'
import { probeCredentialJson, publishAuthScopedJson } from '../account-ledger/providerSecrets.js'
import { noteCredentialChange, signInLedgerEpoch } from '../account-ledger/signInLedger.js'
import { signInOf, signInStoreName, signIns } from './list.js'
import { addressRefusal } from './reach.js'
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

interface Present {
  home: string
  epoch: number
  mtimeMs: number
  names: ReadonlySet<string>
  read: Map<string, { mtimeMs: number; size: number; stored: StoredSignIn | undefined }>
}

const seen: { present?: Present } = {}

function presentStores(): Present {
  const home = getAuthConfigHomeDir()
  const epoch = signInLedgerEpoch()
  const mtimeMs = statSync(home, { throwIfNoEntry: false })?.mtimeMs ?? -1
  const held = seen.present
  if (held !== undefined && held.home === home && held.epoch === epoch && held.mtimeMs === mtimeMs) return held
  let names: string[] = []
  try {
    names = mtimeMs === -1 ? [] : readdirSync(home).filter(entry => entry.startsWith('.signin-') && entry.endsWith('-auth.json'))
  } catch (error) {
    if (!isENOENT(error)) throw error
  }
  const present: Present = { home, epoch, mtimeMs, names: new Set(names), read: new Map() }
  seen.present = present
  return present
}

function storedOf(id: string, present: Present): StoredSignIn | undefined {
  const name = signInStoreName(id)
  if (!present.names.has(name)) return undefined
  const path = join(present.home, name)
  const stat = statSync(path, { throwIfNoEntry: false })
  if (stat === undefined) return undefined
  const known = present.read.get(name)
  if (known !== undefined && known.mtimeMs === stat.mtimeMs && known.size === stat.size) return known.stored
  const probe = probeCredentialJson(path)
  const login = probe.state === 'ok' ? loginOf(probe.file.login) : undefined
  const stored = probe.state !== 'ok' || login === undefined ? undefined : { login, borrowed: probe.file.borrowed === true, since: typeof probe.file.since === 'number' ? probe.file.since : 0 }
  present.read.set(name, { mtimeMs: stat.mtimeMs, size: stat.size, stored })
  return stored
}

export function storedSignIn(id: string): StoredSignIn | undefined {
  return storedOf(id, presentStores())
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

function tokenNamed(signIn: SignIn, env: SignInEnv): boolean {
  for (const name of signIn.env ?? []) if (env[name]) return true
  for (const name of signIn.sharedEnv ?? []) if (env[name]) return true
  return false
}

function ambientSignIn(signIn: SignIn, env: SignInEnv): { login: Login; envName: string } | Unused | undefined {
  if (!tokenNamed(signIn, env)) return undefined
  const declared = declaredEnv(signIn, env)
  if (signIn.ambient !== undefined) return signIn.ambient(declared)
  for (const envName of [...(signIn.env ?? []), ...(signIn.sharedEnv ?? [])]) {
    const accessToken = declared[envName]?.trim()
    if (accessToken) return { login: { accessToken }, envName }
  }
  return undefined
}

function storedStandingOf(signIn: SignIn, now: number, present: Present): StoredStanding {
  const stored = signInOn(signIn) ? storedOf(signIn.id, present) : undefined
  if (stored === undefined) return { state: 'absent' }
  const spent = stored.login.refreshToken === '' || (signIn.refresh === undefined && stored.login.expiresAtMs !== undefined && stored.login.expiresAtMs <= now)
  return { state: spent ? 'ended' : 'signed-in', source: 'stored', ...stored }
}

export function storedStanding(signIn: SignIn, now: number = Date.now()): StoredStanding {
  return storedStandingOf(signIn, now, presentStores())
}

function standingOf(signIn: SignIn, env: SignInEnv, now: number, present: Present): StandingSignIn {
  if (!signInOn(signIn)) return { state: 'absent' }
  const ambient = ambientSignIn(signIn, env)
  if (ambient !== undefined && 'login' in ambient) return { state: 'signed-in', source: 'env', login: ambient.login, envName: ambient.envName, borrowed: false }
  const stored = storedStandingOf(signIn, now, present)
  return ambient === undefined ? stored : { ...stored, unused: ambient }
}

export function standingSignIn(signIn: SignIn, env: SignInEnv = hostEnv(), now: number = Date.now()): StandingSignIn {
  return standingOf(signIn, env, now, presentStores())
}

export function sharedVariableAlone(signIn: SignIn, env: SignInEnv = hostEnv()): string | undefined {
  const present = presentStores()
  const standing = standingOf(signIn, env, Date.now(), present)
  return standing.state === 'signed-in' && standing.source === 'env' && (signIn.sharedEnv ?? []).includes(standing.envName) && storedOf(signIn.id, present) === undefined ? standing.envName : undefined
}

export function signedInWords(signIn: Pick<SignIn, 'borrows'>, standing: { login: Login; borrowed: boolean }): string {
  if (standing.borrowed) return `using ${signIn.borrows?.whose ?? 'another tool'}'s login`
  return standing.login.who === undefined ? 'signed in' : `signed in as ${standing.login.who}`
}

function wireOf(signIn: SignIn, env: SignInEnv, present: Present): SignInWire | undefined {
  if (signIn.wire === undefined || signIn.into !== undefined) return undefined
  const standing = standingOf(signIn, env, Date.now(), present)
  if (standing.state === 'absent') return undefined
  const wire = signIn.wire(standing.login)
  return addressRefusal(signIn, standing.login.fields ?? {}, wire.baseUrl) === undefined ? wire : undefined
}

export function standingWire(id: string, env: SignInEnv = hostEnv()): SignInWire | undefined {
  const signIn = signInOf(id)
  return signIn === undefined ? undefined : wireOf(signIn, env, presentStores())
}

function endpointOf(signIn: SignIn, env: SignInEnv, present: Present): CompatEndpoint | undefined {
  const wire = wireOf(signIn, env, present)
  if (wire === undefined) return undefined
  return { name: signIn.id, named: true, builtIn: true, baseUrl: wire.baseUrl, label: signIn.label, models: [], dialect: wire.dialect, ...(wire.headers ? { headers: { ...wire.headers } } : {}) }
}

export function signInEndpoints(env: SignInEnv, taken: (id: string) => boolean, among: readonly SignIn[] = signIns()): CompatEndpoint[] {
  const present = presentStores()
  const endpoints: CompatEndpoint[] = []
  for (const signIn of among) {
    if (!present.names.has(signInStoreName(signIn.id)) && !tokenNamed(signIn, env)) continue
    const endpoint = taken(signIn.id) ? undefined : endpointOf(signIn, env, present)
    if (endpoint !== undefined) endpoints.push(endpoint)
  }
  return endpoints
}
