import { errorMessageWithCause } from '../../../platform/errors/errors.js'
import { hostEnv } from '../../../platform/environment/hostEnv.js'
import { recordSignIn } from '../../sign-in/account-ledger/signInLedger.js'

interface CompatRoadLoginDescriptor<Listed extends { models: readonly unknown[] }> {
  lane: string
  keyOf: string
  keyPage: string
  receiptTail: string
  apiBase: (env: NodeJS.ProcessEnv) => string
  envKey: (env: NodeJS.ProcessEnv) => { name: string } | undefined
  fetchLive: (opts: { baseUrl: string; key: string; fetchImpl?: typeof fetch }) => Promise<Listed>
  refusal: abstract new (...args: never[]) => { readonly status: number }
  setAside?: (listed: Listed) => string
  writeStored: (key: string) => void
}

type StoreKeyLogin = (key: string, io?: { fetchImpl?: typeof fetch; env?: NodeJS.ProcessEnv }) => Promise<{ ok: boolean; stored: boolean; receipt: string }>

export function compatRoadKeyLogin<Listed extends { models: readonly unknown[] }>(road: CompatRoadLoginDescriptor<Listed>): StoreKeyLogin {
  return async (key, io) => {
    key = key.trim()
    if (!key) return { ok: false, stored: false, receipt: `Paste a non-empty ${road.keyOf} API key.` }
    const env = io?.env ?? hostEnv()
    const safe = (message: string): string => message.split(key).join('[redacted]')
    let note: string
    try {
      const result = await road.fetchLive({ baseUrl: road.apiBase(env), key, ...(io?.fetchImpl ? { fetchImpl: io.fetchImpl } : {}) })
      note = `${result.models.length} chat ${result.models.length === 1 ? 'model' : 'models'} listed${road.setAside?.(result) ?? ''}`
    } catch (error) {
      if (error instanceof road.refusal && (error.status === 401 || error.status === 403)) {
        return { ok: false, stored: false, receipt: `${road.keyOf} refused this key (HTTP ${error.status}) — nothing stored; ${road.keyPage} and paste again.` }
      }
      note = `UNVERIFIED — the model list could not confirm the key (${safe(errorMessageWithCause(error))})`
    }
    try {
      road.writeStored(key)
      recordSignIn(road.lane, 'api-key')
    } catch (error) {
      return { ok: false, stored: false, receipt: `Could not store the key: ${safe(errorMessageWithCause(error))}` }
    }
    const ambient = road.envKey(env)
    const shadow = ambient ? ` NOTE: ${ambient.name} is set and wins over this stored key.` : ''
    return { ok: true, stored: true, receipt: `${road.keyOf} API key stored (auth-scoped, mode 600) · ${note}. ${road.receiptTail}${shadow}` }
  }
}
