import { readSignInRefusal, signInRefusalWords } from '../../models/roads/signInRefusal.js'
import { readModelListFacts } from '../../models/roads/typedModelIds.js'
import { dropCredentialMemos } from '../../models/sign-in/lifecycle/oauthLifecycle.js'
import { getAuthConfigHomeDir } from '../../platform/environment/envUtils.js'
import { computedDefault, resetComputedDefaultMemo } from '../../models/catalogue/computedDefault.js'
import { getSecureStorage, keychainReachable } from '../../platform/secure-storage/index.js'
import { passedOver } from '../../platform/errors/passedOver.js'
import type { DaemonSignInViewV1, SignInFamilyViewV1 } from '../control/protocol.js'

const LIVE_READ_TTL_MS = 2_000
let lastLiveReadAt = 0

export async function signInStoreOpened(): Promise<void> {
  if (!keychainReachable()) await getSecureStorage().readAsync().catch(passedOver)
}

export function refreshSignInReads(force = false): boolean {
  const now = Date.now()
  if (!force && now - lastLiveReadAt < LIVE_READ_TTL_MS) return false
  lastLiveReadAt = now
  dropCredentialMemos()
  resetComputedDefaultMemo()
  return true
}

export function composeSignInView(opts?: { refresh?: boolean }): DaemonSignInViewV1 {
  const { presenceSignedIn, providerFamilyPresences } = require('../../models/roads/providerUsage.js') as typeof import('../../models/roads/providerUsage.js')
  const refreshed = refreshSignInReads(opts?.refresh === true)
  const decision = computedDefault()
  const considered = new Map(decision.considered.map(c => [c.family, c] as const))
  const catalogueTimes = new Map<string, number>(readModelListFacts().flatMap(fact => fact.list.kind === 'list' ? [[fact.family, fact.list.fetchedAtMs] as const] : []))
  const families: SignInFamilyViewV1[] = decision.considered.map(c => ({
    family: c.family,
    credentialed: true,
    ...(c.label !== undefined ? { label: c.label } : {}),
    usable: c.verdict.usable,
    ...(c.verdict.usable ? { row: c.verdict.row } : {}),
    ...(!c.verdict.usable && c.verdict.unfetched === true ? { unfetched: true } : {}),
    why: c.verdict.why,
    signedInAt: c.at,
    ...(catalogueTimes.has(c.family) ? { catalogueReadAt: catalogueTimes.get(c.family) } : {}),
    refused: readSignInRefusal(c.family),
  }))
  for (const presence of providerFamilyPresences()) {
    if (considered.has(presence.id)) continue
    families.push({
      family: presence.id,
      credentialed: presence.credentialed,
      ...(presence.credentialLabel !== undefined ? { label: presence.credentialLabel } : {}),
      usable: false,
      why: !presence.credentialed ? 'no credential' : presenceSignedIn(presence) ? 'a credential is present but the read did not enumerate it' : `${presence.credentialLabel ?? 'its key'} is a variable other tools read too, so it is no sign-in`,
    })
  }
  return {
    home: getAuthConfigHomeDir(),
    store: getSecureStorage().name,
    defaultFamily: decision.provider,
    readAt: Date.now(),
    refreshed,
    families,
  }
}

export function describeSignInRead(family: string): string {
  const view = composeSignInView()
  const where = `the daemon read the ${view.store} credential store in ${view.home}`
  const entry = view.families.find(f => f.family === family)
  if (entry?.refused) return `${where}; ${signInRefusalWords(entry.refused, family)}`
  if (entry !== undefined && entry.credentialed && !entry.usable) {
    return `${where}; a credential is present for ${family} but no usable row (${entry.why ?? 'no row'}) — a catalogue fix, not a sign-in`
  }
  return where
}

export function summarizeSignInView(view: DaemonSignInViewV1): string {
  const signedIn = view.families.filter(f => f.credentialed)
  const none = view.families.filter(f => !f.credentialed).map(f => f.family)
  const words = signedIn.map(f => `${f.family}: ${f.refused ? signInRefusalWords(f.refused, f.family) : f.usable ? `usable (${f.row ?? '?'})` : `no usable row (${f.why ?? '?'})`}`)
  return `${words.length > 0 ? words.join(' · ') : 'no family signed in'}${none.length > 0 ? ` · no credential: ${none.join(', ')}` : ''}`
}

interface SignInViewDifference {
  family: string
  client: string
  daemon: string
}

export function compareSignInViews(client: DaemonSignInViewV1, daemon: DaemonSignInViewV1): SignInViewDifference[] {
  const words = (f: SignInFamilyViewV1 | undefined): string =>
    f === undefined ? 'not listed' : !f.credentialed ? 'no credential' : f.usable ? `signed in, usable (${f.row ?? '?'})` : `signed in, no usable row (${f.why ?? '?'})`
  const same = (a: SignInFamilyViewV1 | undefined, b: SignInFamilyViewV1 | undefined): boolean => {
    if ((a?.credentialed ?? false) !== (b?.credentialed ?? false)) return false
    if (a?.refused?.status !== b?.refused?.status || a?.refused?.at !== b?.refused?.at) return false
    if ((a?.usable ?? false) === (b?.usable ?? false)) return true
    return Boolean(a?.unfetched) || Boolean(b?.unfetched)
  }
  const out: SignInViewDifference[] = []
  const names = new Set([...client.families.map(f => f.family), ...daemon.families.map(f => f.family)])
  for (const family of names) {
    const mine = client.families.find(f => f.family === family)
    const theirs = daemon.families.find(f => f.family === family)
    if (same(mine, theirs)) continue
    out.push({ family, client: words(mine), daemon: words(theirs) })
  }
  return out
}
