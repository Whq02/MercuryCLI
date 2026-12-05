import { passedOver } from '../../../platform/errors/passedOver.js'
import { configuredCompatEndpoints } from '../../../platform/settings/compatEndpoints.js'
import { signIns } from './list.js'
import { standInWords } from './reach.js'
import { signInOn } from './switch.js'

export { signInOf } from './list.js'

export function signInRows(): readonly { label: string; value: `compat/${string}` }[] {
  let own: readonly string[] = []
  let besideUnnamed = false
  try {
    const endpoints = configuredCompatEndpoints()
    besideUnnamed = endpoints.some(endpoint => !endpoint.named)
    own = endpoints.map(endpoint => endpoint.name)
  } catch (error) {
    passedOver(error)
  }
  const standIn = standInWords()
  return signIns()
    .filter(signIn => signIn.into === undefined && signInOn(signIn) && (signIn.wire === undefined || (!besideUnnamed && !own.includes(signIn.id))))
    .map(signIn => ({ label: `${signIn.label} — ${signIn.how}${standIn === undefined ? '' : ` · ${standIn}`}`, value: `compat/${signIn.id}` as const }))
    .toSorted((a, b) => a.label.localeCompare(b.label))
}

export function signInRowsInto(family: string): readonly { id: string; label: string }[] {
  return signIns()
    .filter(signIn => signIn.into?.family === family && signInOn(signIn))
    .map(signIn => ({ id: signIn.id, label: `${signIn.label} — ${signIn.how}` }))
    .toSorted((a, b) => a.label.localeCompare(b.label))
}
