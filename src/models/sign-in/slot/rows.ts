import { passedOver } from '../../../platform/errors/passedOver.js'
import { configuredCompatEndpoints } from '../../../platform/settings/compatEndpoints.js'
import { signInOf, signIns } from './list.js'
import { standInWords } from './reach.js'
import type { SignIn } from './signIn.js'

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
    .filter(signIn => signIn.into === undefined && (signIn.wire === undefined || (!besideUnnamed && !own.includes(signIn.id))))
    .map(signIn => ({ label: `${signIn.label} — ${signIn.how}${standIn === undefined ? '' : ` · ${standIn}`}`, value: `compat/${signIn.id}` as const }))
    .toSorted((a, b) => a.label.localeCompare(b.label))
}

export function signInRowsInto(family?: string): { label: string; value: `sign-in/${string}` }[] {
  return signIns()
    .filter(signIn => signIn.into !== undefined && (family === undefined || signIn.into.family === family))
    .map(signIn => ({ label: `${signIn.label} — ${signIn.how}`, value: `sign-in/${signIn.id}` as const }))
    .toSorted((a, b) => a.label.localeCompare(b.label))
}

export function offeredSignIn(value: string): SignIn | undefined {
  if (value.startsWith('sign-in/')) {
    const kept = signInOf(value.slice('sign-in/'.length))
    return kept?.into !== undefined ? kept : undefined
  }
  const signIn = value.startsWith('compat/') ? signInOf(value.slice('compat/'.length)) : undefined
  return signIn !== undefined && signInRows().some(row => row.value === value) ? signIn : undefined
}
