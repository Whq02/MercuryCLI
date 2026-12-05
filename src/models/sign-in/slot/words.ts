import { join } from 'node:path'
import { displayConfigHome } from '../../../platform/environment/envUtils.js'
import type { SignIn } from './signIn.js'
import { standingSignIn } from './store.js'
import { signInOn } from './switch.js'

export function signInDoor(id: string): string {
  return `/logins compat/${id}`
}

export function absentWords(signIn: Pick<SignIn, 'id' | 'label'>): string {
  return `${signIn.label} is not signed in: ${signInDoor(signIn.id)} signs in.`
}

export function endedWords(signIn: Pick<SignIn, 'id' | 'label'>, reason?: string): string {
  return `${signIn.label} ended this sign-in${reason ? ` (${reason})` : ''}: ${signInDoor(signIn.id)} signs in again.`
}

export function offWords(signIn: Pick<SignIn, 'label' | 'offUnless' | 'offNote'>): string {
  return `${signIn.label} is off.${signIn.offNote === undefined ? '' : ` ${signIn.offNote}`} To turn it on at your own risk, set ${signIn.offUnless} to true in ${join(displayConfigHome(), 'settings.json')}.`
}

export function neededWords(signIn: SignIn, model: string): string {
  if (!signInOn(signIn)) return `Model '${model}' is ${signIn.label}'s. ${offWords(signIn)}`
  const standing = standingSignIn(signIn)
  if (standing.state === 'absent' && standing.unused !== undefined) {
    return `Model '${model}' needs a sign-in to ${signIn.label}: ${standing.unused.envName} is set, but ${standing.unused.lacks} is not, so it is not used. Set ${standing.unused.lacks}, or ${signInDoor(signIn.id)} signs in.`
  }
  return `Model '${model}' needs a sign-in to ${signIn.label}: ${signInDoor(signIn.id)} signs in${signIn.env?.[0] !== undefined ? `, or export ${signIn.env[0]}` : ''}.`
}
