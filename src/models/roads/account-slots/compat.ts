import type { AccountSlotReads, AccountSlot } from './shapes.js'
import { credentialFingerprint } from '../../sign-in/account-ledger/credentialIdentity.js'
import { flagEnv } from '../../../platform/substrate/flagRegistry.js'
import { keyLaneSlots } from './keyLane.js'
import { readStoredCompatApiKey } from '../../sign-in/account-ledger/providerSecrets.js'
import { signInOf, signIns } from '../../sign-in/slot/list.js'
import type { SignIn } from '../../sign-in/slot/signIn.js'
import { signedInWords, standingSignIn, storedStanding } from '../../sign-in/slot/store.js'
import { hostEnv } from '../../../platform/environment/hostEnv.js'

function signInSlots(signIn: SignIn): AccountSlot[] {
  const standing = standingSignIn(signIn)
  const stored = storedStanding(signIn)
  const pinned = standing.state === 'signed-in' && standing.source === 'env' ? standing.envName : undefined
  const slots: AccountSlot[] = []
  if (pinned !== undefined) {
    slots.push({ family: 'openai-compat', id: `openai-compat:${signIn.id}:env-token`, name: signIn.id, kind: 'api-key', keyFingerprint: credentialFingerprint(hostEnv()[pinned]), kindLabel: `${signIn.label} · token · env`, identity: `${pinned} (env)`, active: true, envPinned: true, signedIn: true, removal: { route: 'env', envVar: pinned } })
  }
  if (stored.state !== 'absent') {
    const ended = stored.state === 'ended'
    slots.push({
      family: 'openai-compat',
      id: `openai-compat:${signIn.id}:sign-in`,
      name: signIn.id,
      kind: 'oauth',
      kindLabel: `${signIn.label} · sign-in`,
      identity: ended ? stored.login.who ?? '' : signedInWords(signIn, stored),
      active: !ended && pinned === undefined,
      envPinned: false,
      signedIn: !ended,
      ...(ended ? { expired: true, stateNote: 'ended, sign in again' } : pinned !== undefined ? { stateNote: 'shadowed — the environment variable wins' } : {}),
      removal: { route: 'sign-in', id: signIn.id },
    })
  }
  return slots
}

export function compatSlots(reads: AccountSlotReads): AccountSlot[] {
  const feeding = reads.compatEnvKey || reads.compatStoredKey ? [] : signIns().filter(signIn => signIn.feeds !== undefined).flatMap(signInSlots)
  if (!reads.compatEnvKey && !reads.compatStoredKey) {
    const { configuredCompatEndpoints, compatKeyEnvName, resolveCompatApiKey } = require('../openaicompat/compatAccounts.js') as typeof import('../openaicompat/compatAccounts.js')
    const endpoints = configuredCompatEndpoints().filter(endpoint => endpoint.named)
    if (endpoints.length > 0) return [...endpoints.flatMap(endpoint => {
      const signIn = endpoint.builtIn ? signInOf(endpoint.name) : undefined
      if (signIn !== undefined) return signInSlots(signIn)
      const read = resolveCompatApiKey(hostEnv(), endpoint.name)
      const envVar = read?.source === 'env' && read.envName !== undefined ? read.envName : compatKeyEnvName(endpoint.name)
      return keyLaneSlots({ family: 'openai-compat', envVar, envKey: hostEnv()[envVar]?.trim() || undefined, storedKey: readStoredCompatApiKey(endpoint.name), storedRemoval: { route: 'compat-stored-key', endpoint: endpoint.name } })
        .map(slot => ({ ...slot, id: `openai-compat:${endpoint.name}:${slot.id}`, name: endpoint.name, kindLabel: `${endpoint.label} · ${slot.kindLabel}` }))
    }), ...feeding]
  }
  const envKey =
    reads.compatEnvKey ? reads.compatEnvKey() : flagEnv('MERCURY_COMPAT_API_KEY')?.trim() || undefined
  const storedKey = (reads.compatStoredKey ?? readStoredCompatApiKey)()
  return [...keyLaneSlots({
    family: 'openai-compat',
    envVar: 'MERCURY_COMPAT_API_KEY',
    envKey,
    storedKey,
    storedRemoval: { route: 'compat-stored-key' },
  }), ...feeding]
}
