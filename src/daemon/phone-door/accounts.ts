import { createHmac, randomBytes } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { deriveFamilySlotGroups } from '../../models/roads/accountSlots.js'
import type { ModelSpendRowV1 } from '../../engine/connector/types.js'
import { familySpendCredential } from '../../models/roads/providerIdentityLine.js'
import { declaredRouteOf } from '../../models/roads/routeLaw.js'
import { readSignInRecord } from '../../models/sign-in/account-ledger/signInLedger.js'
import { recordedCredential, type SpendCredential } from '../../models/usage/spendCredential.js'
import { activeWalletEntry, type WalletProvider } from '../../models/wallet/wallet.js'
import { isENOENT } from '../../platform/errors/errors.js'
import { passedOver } from '../../platform/errors/passedOver.js'
import { isRecord } from '../../platform/primitives/isRecord.js'
import { publishInDaemonHome } from '../control/daemonHome.js'
import type { AccountId } from './wire/directory.ts'

export const ACCOUNTS_KEPT = 'phone-accounts.json'
const SECRET_KEPT = 'phone-account.key'
const SECRET = /^[0-9a-f]{64}$/
const SIGN_IN: SpendCredential = 'sign-in'
const WALLET_PROVIDERS: readonly string[] = ['anthropic', 'openai', 'openrouter', 'gemini', 'moonshot', 'huggingface'] satisfies readonly WalletProvider[]

type KeptAccount = { readonly account_id: AccountId; readonly since?: number }
export type KeptAccounts = Readonly<Record<string, Readonly<Record<string, KeptAccount>>>>

function textIn(path: string): string | null {
  try {
    return readFileSync(path, 'utf8')
  } catch (error) {
    if (!isENOENT(error)) passedOver(error)
    return null
  }
}

function secretIn(daemonDir: string): string | null {
  const path = join(daemonDir, SECRET_KEPT)
  const kept = textIn(path)?.trim()
  if (kept !== undefined && SECRET.test(kept)) return kept
  const made = randomBytes(32).toString('hex')
  return publishInDaemonHome('the secret of this profile’s account ids for the phone', path, `${made}\n`, { dir: daemonDir }) === 'published' ? made : null
}

function accountIdOf(secret: string, family: string, identity: string): AccountId {
  return createHmac('sha256', secret).update(`${family}\0${identity}`).digest('hex').slice(0, 20) as AccountId
}

function signedInAs(family: string, stated: string | undefined): string | undefined {
  if (!WALLET_PROVIDERS.includes(family)) return stated
  const entry = activeWalletEntry(family as WalletProvider)
  return entry === undefined || entry.kind === 'api-key' ? stated : (entry.identity?.accountId ?? entry.identity?.email ?? stated)
}

export function accountsOfThisHome(daemonDir: string, families: readonly string[]): KeptAccounts {
  const secret = secretIn(daemonDir)
  if (secret === null) return {}
  const kept: Record<string, Record<string, KeptAccount>> = {}
  const groups = deriveFamilySlotGroups()
  for (const family of families) {
    const group = groups.find(candidate => candidate.family.id === family)
    const of: Record<string, KeptAccount> = {}
    for (const slot of (group?.slots ?? []).filter(slot => slot.signedIn)) {
      if (slot.keyFingerprint !== undefined) {
        const sentOn: SpendCredential = `key:${slot.keyFingerprint}`
        of[sentOn] = { account_id: accountIdOf(secret, family, sentOn) }
        continue
      }
      if (of[SIGN_IN] !== undefined) continue
      const since = readSignInRecord(family)?.at
      const who = signedInAs(family, group?.family.identity?.trim() || slot.signInEmail) ?? (since === undefined ? undefined : `at:${since}`)
      if (who !== undefined) of[SIGN_IN] = { account_id: accountIdOf(secret, family, `${SIGN_IN}\0${who}`), ...(since === undefined ? {} : { since }) }
    }
    if (Object.keys(of).length > 0) kept[family] = of
  }
  return kept
}

export function sendingAccountOf(accounts: KeptAccounts, family: string): AccountId | undefined {
  const sentOn = familySpendCredential(family)
  return sentOn === undefined ? undefined : accounts[family]?.[sentOn]?.account_id
}

export function keepAccountsOfThisHome(daemonDir: string, accounts: KeptAccounts): void {
  const path = join(daemonDir, ACCOUNTS_KEPT)
  const text = `${JSON.stringify(accounts)}\n`
  if (textIn(path) !== text) publishInDaemonHome('the account ids kept for the phone', path, text, { dir: daemonDir })
}

export function accountsKeptIn(daemonDir: string): KeptAccounts {
  const text = textIn(join(daemonDir, ACCOUNTS_KEPT))
  if (text === null) return {}
  try {
    const read: unknown = JSON.parse(text)
    if (!isRecord(read)) return {}
    const kept: Record<string, Record<string, KeptAccount>> = {}
    for (const [family, of] of Object.entries(read)) {
      if (!isRecord(of)) continue
      const known: Record<string, KeptAccount> = {}
      for (const [sentOn, account] of Object.entries(of)) {
        if (recordedCredential({ sentOn }) === undefined || !isRecord(account) || typeof account.account_id !== 'string' || account.account_id === '') continue
        const since = typeof account.since === 'number' && Number.isFinite(account.since) && account.since > 0 ? account.since : undefined
        known[sentOn] = { account_id: account.account_id as AccountId, ...(since === undefined ? {} : { since }) }
      }
      kept[family] = known
    }
    return kept
  } catch (error) {
    passedOver(error)
    return {}
  }
}

export function accountSentOn(accounts: KeptAccounts, family: string, sentOn: string, sentAt: number | undefined): AccountId | undefined {
  const known = accounts[family]?.[sentOn]
  if (known === undefined) return undefined
  if (sentOn !== SIGN_IN) return known.account_id
  return known.since !== undefined && sentAt !== undefined && sentAt >= known.since ? known.account_id : undefined
}

export function accountThatSent(accounts: KeptAccounts, spend: readonly ModelSpendRowV1[] | undefined, family: string): AccountId | undefined {
  let last: ModelSpendRowV1 | undefined
  for (const row of spend ?? []) {
    if (row.sentOn === undefined || row.workload !== undefined || declaredRouteOf(row.model) !== family) continue
    if (last === undefined || (row.lastUsedAtMs ?? 0) > (last.lastUsedAtMs ?? 0)) last = row
  }
  return last?.sentOn === undefined ? undefined : accountSentOn(accounts, family, last.sentOn, last.lastUsedAtMs)
}
