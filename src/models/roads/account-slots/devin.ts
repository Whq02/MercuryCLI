import type { AccountSlot, AccountSlotReads } from './shapes.js'
import { DEVIN_ENV_KEY, readDevinSignIn } from '../devin/devinAccounts.js'
import { getCachedDevinCatalogue } from '../devin/devinCatalogue.js'
import { readStoredDevinApiKey } from '../../sign-in/account-ledger/providerSecrets.js'
import { readSignInRefusal, signInRefusalWords } from '../signInRefusal.js'
import { keyLaneSlots, label } from './keyLane.js'
import { hostEnv } from '../../../platform/environment/hostEnv.js'

const DEVIN_SIGNIN_EXPIRED_NOTE = 'sign-in expired — /logins devin signs in again'

export function devinSlots(reads: AccountSlotReads = {}): AccountSlot[] {
  const envKey = reads.devinEnvKey ? reads.devinEnvKey() : hostEnv()[DEVIN_ENV_KEY]?.trim() || undefined
  const signIn = (reads.devinSignIn ?? readDevinSignIn)()
  const storedKey = (reads.devinStoredKey ?? readStoredDevinApiKey)()
  const usable = signIn !== undefined && signIn.expiredMessage === undefined
  const refusal = readSignInRefusal('devin')
  const keys = keyLaneSlots({ family: 'devin', envVar: DEVIN_ENV_KEY, envKey, storedKey, storedRemoval: { route: 'devin-stored-key' } })
  const envSlot = keys.find(slot => slot.envPinned)
  const storedSlot = keys.find(slot => !slot.envPinned)
  const slots: AccountSlot[] = []
  if (envSlot) slots.push(envSlot)
  if (signIn) {
    const snapshot = getCachedDevinCatalogue()
    const email = !envKey && usable && snapshot?.source === 'sign-in' ? snapshot.status?.email || undefined : undefined
    slots.push({
      family: 'devin',
      id: 'devin:sign-in',
      name: 'devin',
      kind: 'subscription',
      kindLabel: 'Devin sign-in',
      identity: label(['Devin account', email]),
      ...(email ? { signInEmail: email } : {}),
      active: !envKey && usable,
      envPinned: false,
      signedIn: usable,
      ...(!usable
        ? { expired: true, stateNote: DEVIN_SIGNIN_EXPIRED_NOTE }
        : envKey
          ? { stateNote: 'shadowed — the environment variable wins' }
          : refusal !== undefined ? { stateNote: signInRefusalWords(refusal, 'devin') } : {}),
      removal: { route: 'devin-signin' },
    })
  }
  if (storedSlot) {
    slots.push({
      ...storedSlot,
      active: !envKey && !usable,
      ...(envKey
        ? { stateNote: 'shadowed — the environment variable wins' }
        : usable
          ? { stateNote: 'shadowed — the Devin sign-in wins' }
          : refusal !== undefined ? { stateNote: signInRefusalWords(refusal, 'devin') } : {}),
    })
  }
  return slots
}
