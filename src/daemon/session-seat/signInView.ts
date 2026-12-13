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
const refreshedHeard = new Set<() => void>()

export function onSignInReadsRefreshed(heard: () => void): () => void {
  refreshedHeard.add(heard)
  return () => void refreshedHeard.delete(heard)
}

export async function signInStoreOpened(): Promise<void> {
  if (!keychainReachable()) await getSecureStorage().readAsync().catch(passedOver)
}

export function refreshSignInReads(force = false): boolean {
  const now = Date.now()
  if (!force && now - lastLiveReadAt < LIVE_READ_TTL_MS) return false
  lastLiveReadAt = now
  dropCredentialMemos()
  resetComputedDefaultMemo()
  for (const heard of refreshedHeard) heard()
  return true
}

export function composeSignInView(opts?: { refresh?: boolean }): DaemonSignInViewV1 {
  const { presenceSignedIn, providerFamilyPresences } = require('../../models/roads/providerUsage.js') as typeof import('../../models/roads/providerUsage.js')
  const refreshed = refreshSignInReads(opts?.refresh === true)
  const decision = computedDefault()
  const presences = providerFamilyPresences()
  const presenceById = new Map(presences.map(presence => [presence.id, presence] as const))
  const considered = new Map(decision.considered.map(c => [c.family, c] as const))
  const catalogueTimes = new Map<string, number>(readModelListFacts().flatMap(fact => fact.list.kind === 'list' ? [[fact.family, fact.list.fetchedAtMs] as const] : []))
  const presenceMeta = (family: string): Pick<SignInFamilyViewV1, 'unprobed' | 'processPresence'> => {
    const presence = presenceById.get(family as typeof presences[number]['id'])
    const unprobed = presence?.reason?.startsWith('discovery-pending:') === true || presence?.presence?.probed === false
    const processPresence = presence?.presence?.basis === 'process' ? { keyed: presence.presence.keyed } : undefined
    return {
      ...(unprobed ? { unprobed: true } : {}),
      ...(processPresence !== undefined ? { processPresence } : {}),
    }
  }
  const families: SignInFamilyViewV1[] = decision.considered.map(c => ({
    family: c.family,
    credentialed: true,
    ...(c.label !== undefined ? { label: c.label } : {}),
    usable: c.verdict.usable,
    ...(c.verdict.usable ? { row: c.verdict.row } : {}),
    ...(!c.verdict.usable && c.verdict.unfetched === true ? { unfetched: true } : {}),
    ...presenceMeta(c.family),
    why: c.verdict.why,
    signedInAt: c.at,
    ...(catalogueTimes.has(c.family) ? { catalogueReadAt: catalogueTimes.get(c.family) } : {}),
    refused: readSignInRefusal(c.family),
  }))
  for (const presence of presences) {
    if (considered.has(presence.id)) continue
    const meta = presenceMeta(presence.id)
    families.push({
      family: presence.id,
      credentialed: presence.credentialed,
      ...(presence.credentialLabel !== undefined ? { label: presence.credentialLabel } : {}),
      usable: false,
      ...meta,
      why: !presence.credentialed
        ? meta.unprobed ? 'not probed yet' : 'no credential'
        : presenceSignedIn(presence)
          ? 'a credential is present but the read did not enumerate it'
          : `${presence.credentialLabel ?? 'its key'} is a variable other tools read too, so it is no sign-in`,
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
  const unprobed = view.families.filter(f => !f.credentialed && f.unprobed).map(f => f.family)
  const none = view.families.filter(f => !f.credentialed && !f.unprobed).map(f => f.family)
  const words = signedIn.map(f => `${f.family}: ${f.refused ? signInRefusalWords(f.refused, f.family) : f.usable ? `usable (${f.row ?? '?'})` : `no usable row (${f.why ?? '?'})`}`)
  const parts = [
    words.length > 0 ? words.join(' · ') : 'no family signed in',
    ...(unprobed.length > 0 ? [`not probed yet: ${unprobed.join(', ')}`] : []),
    ...(none.length > 0 ? [`no credential: ${none.join(', ')}`] : []),
  ]
  return parts.join(' · ')
}

interface SignInViewDifference {
  family: string
  client: string
  daemon: string
}

export function compareSignInViews(client: DaemonSignInViewV1, daemon: DaemonSignInViewV1): SignInViewDifference[] {
  const words = (f: SignInFamilyViewV1 | undefined, compareKeyOnly: boolean): string => {
    if (f === undefined) return 'not listed'
    if (compareKeyOnly) return f.processPresence?.keyed ? 'API key present' : 'no API key'
    if (f.refused) return signInRefusalWords(f.refused, f.family)
    if (f.unprobed && !f.credentialed) return 'not probed yet'
    return !f.credentialed ? 'no credential' : f.usable ? `signed in, usable (${f.row ?? '?'})` : `signed in, no usable row (${f.why ?? '?'})`
  }
  const same = (a: SignInFamilyViewV1 | undefined, b: SignInFamilyViewV1 | undefined): boolean => {
    if (a?.refused?.status !== b?.refused?.status) return false
    if (a?.processPresence !== undefined || b?.processPresence !== undefined) {
      if (a?.processPresence !== undefined && b?.processPresence !== undefined) {
        return a.processPresence.keyed === b.processPresence.keyed
      }
      return true
    }
    if (a?.unprobed || b?.unprobed) return true
    if ((a?.credentialed ?? false) !== (b?.credentialed ?? false)) return false
    if ((a?.usable ?? false) === (b?.usable ?? false)) return true
    return Boolean(a?.unfetched) || Boolean(b?.unfetched)
  }
  const out: SignInViewDifference[] = []
  const names = new Set([...client.families.map(f => f.family), ...daemon.families.map(f => f.family)])
  for (const family of names) {
    const mine = client.families.find(f => f.family === family)
    const theirs = daemon.families.find(f => f.family === family)
    if (same(mine, theirs)) continue
    const refusedDiff = mine?.refused?.status !== theirs?.refused?.status
    const keyOnly = !refusedDiff && mine?.processPresence !== undefined && theirs?.processPresence !== undefined
    out.push({ family, client: words(mine, keyOnly), daemon: words(theirs, keyOnly) })
  }
  return out
}
