import { passedOver } from '../../../platform/errors/passedOver.js'
import { configuredCompatEndpoints } from '../../../platform/settings/compatEndpoints.js'
import { signIns } from './list.js'
import { standInWords } from './reach.js'

export { signInOf } from './list.js'

export function signInRows(): readonly { label: string; value: `compat/${string}` }[] {
  let own: readonly string[] = []
  try {
    own = configuredCompatEndpoints().map(endpoint => endpoint.name)
  } catch (error) {
    passedOver(error)
  }
  const standIn = standInWords()
  return signIns()
    .filter(signIn => signIn.into === undefined && !own.includes(signIn.id))
    .map(signIn => ({ label: `${signIn.label} — ${signIn.how}${standIn === undefined ? '' : ` · ${standIn}`}`, value: `compat/${signIn.id}` as const }))
    .toSorted((a, b) => (a.label.toLowerCase() < b.label.toLowerCase() ? -1 : 1))
}
