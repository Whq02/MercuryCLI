import { passedOver } from '../../../platform/errors/passedOver.js'
import { configuredCompatEndpoints } from '../../../platform/settings/compatEndpoints.js'
import { signIns } from './list.js'
import { standInWords } from './reach.js'
import { signInOn } from './switch.js'

export { signInOf } from './list.js'

export function signInRows(): readonly { label: string; value: `compat/${string}` }[] {
  let own: readonly string[] = []
  try {
    const endpoints = configuredCompatEndpoints()
    if (endpoints.some(endpoint => !endpoint.named)) return []
    own = endpoints.map(endpoint => endpoint.name)
  } catch (error) {
    passedOver(error)
  }
  const standIn = standInWords()
  return signIns()
    .filter(signIn => signIn.into === undefined && !own.includes(signIn.id) && signInOn(signIn))
    .map(signIn => ({ label: `${signIn.label} — ${signIn.how}${standIn === undefined ? '' : ` · ${standIn}`}`, value: `compat/${signIn.id}` as const }))
    .toSorted((a, b) => a.label.localeCompare(b.label))
}
