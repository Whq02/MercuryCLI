import { errorMessageWithCause } from '../../../platform/errors/errors.js'
import { writeStoredDevinApiKey } from '../../sign-in/account-ledger/providerSecrets.js'
import { hostEnv } from '../../../platform/environment/hostEnv.js'
import { passedOverAs } from '../../../platform/errors/passedOver.js'
import { DEVIN_ENV_KEY, devinServerBase, type DevinAccountRef } from './devinAccounts.js'
import { fetchDevinModels, refreshDevinCatalogue } from './devinCatalogue.js'
import { DevinUnaryError } from './devinClient.js'

interface DevinKeyLoginOutcome {
  ok: boolean
  stored: boolean
  receipt: string
}

export async function storeDevinApiKeyLogin(key: string, io?: { fetchImpl?: typeof fetch; env?: NodeJS.ProcessEnv }): Promise<DevinKeyLoginOutcome> {
  key = key.trim()
  if (!key) return { ok: false, stored: false, receipt: 'Paste a non-empty Devin API key.' }
  const env = io?.env ?? hostEnv()
  const safe = (message: string): string => message.split(key).join('[redacted]')
  let note: string
  try {
    const models = await fetchDevinModels({ base: devinServerBase(env), token: key, ...(io?.fetchImpl ? { fetchImpl: io.fetchImpl } : {}) })
    note = `${models.length} ${models.length === 1 ? 'model' : 'models'} listed`
  } catch (error) {
    if (error instanceof DevinUnaryError && error.refusesCredential) {
      return { ok: false, stored: false, receipt: `Devin refused this key (HTTP ${error.status}) — nothing stored; sign in with the browser instead, or paste the current token.` }
    }
    note = `UNVERIFIED — the model list could not confirm the key (${safe(errorMessageWithCause(error))})`
  }
  try {
    writeStoredDevinApiKey(key)
  } catch (error) {
    return { ok: false, stored: false, receipt: `Could not store the key: ${safe(errorMessageWithCause(error))}` }
  }
  const shadow = env[DEVIN_ENV_KEY]?.trim() ? ` NOTE: ${DEVIN_ENV_KEY} is set and wins over this stored key.` : ''
  return { ok: true, stored: true, receipt: `Devin API key stored (auth-scoped, mode 600) · ${note}. Turns draw the Devin plan behind the key.${shadow}` }
}

export async function finishDevinConnect(
  ref: DevinAccountRef,
  io?: { refreshCatalogue?: () => Promise<{ models: readonly unknown[]; lastError?: string; credentialRefused?: true } | null> },
): Promise<{ ok: boolean; receipt: string }> {
  const refresh = io?.refreshCatalogue ?? (() => refreshDevinCatalogue({ force: true }).catch(passedOverAs(null)))
  const snapshot = await refresh()
  if (snapshot?.credentialRefused) return { ok: false, receipt: `Devin signed you in, then its model list answered: ${snapshot.lastError}. No Devin model runs on this sign-in; /logins devin signs in again, /accounts removes it.` }
  const catalogueNote = snapshot?.lastError
    ? ` · model list: unavailable (${snapshot.lastError})`
    : snapshot && snapshot.models.length > 0
      ? ` · live model list: ${snapshot.models.length} model(s)`
      : ''
  return { ok: true, receipt: `Devin connected: ${ref.label}${catalogueNote}. The Devin rows join /model; /accounts manages the credential.` }
}

export function devinConnectFailedReceipt(error: unknown): string {
  return `Devin sign-in failed: ${errorMessageWithCause(error)} — retry from /logins.`
}
export const DEVIN_CONNECT_CANCELLED_RECEIPT = 'Devin sign-in cancelled — nothing stored.'
export const DEVIN_CONNECT_STOPPED_RECEIPT =
  'Devin sign-in cancelled — if the token exchange was already completing, the sign-in still lands; /accounts shows and removes it.'

export const DEVIN_CONNECT_ROWS = [
  { label: "Sign in with the browser — Devin's own sign-in page", value: 'browser' },
  { label: 'Headless — Devin shows a code you paste here', value: 'headless' },
  { label: 'Paste an API key (stored locally, mode 600)', value: 'key' },
]
export const DEVIN_CONNECT_INTRO = 'Sign in with your Devin account in the browser, or paste an API key. Turns draw your Devin plan.'
export const DEVIN_HEADLESS_WORDS = 'Open this URL on any signed-in browser; Devin displays a code — paste it below.'
