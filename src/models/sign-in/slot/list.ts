import * as all from './all.js'
import type { SignIn } from './signIn.js'

const listed: readonly SignIn[] = Object.values(all)
const byId: ReadonlyMap<string, SignIn> = new Map(listed.map(signIn => [signIn.id, signIn]))
const storeNames: ReadonlyMap<string, string> = new Map(listed.map(signIn => [signIn.id, `.signin-${signIn.id}-auth.json`]))

export function signIns(): readonly SignIn[] {
  return listed
}

export function signInOf(id: string): SignIn | undefined {
  return byId.get(id)
}

export function signInEnvNames(): readonly string[] {
  return [...new Set(signIns().flatMap(signIn => signIn.env ?? []))]
}

export function signInSharedEnvNames(): readonly string[] {
  return [...new Set(signIns().flatMap(signIn => signIn.sharedEnv ?? []))]
}

export function signInStoreName(id: string): string {
  return storeNames.get(id) ?? `.signin-${id}-auth.json`
}

export function signInStoreIds(): readonly string[] {
  return signIns().flatMap(signIn => (signIn.into === undefined ? [signIn.id] : []))
}

export function signInStoreNames(): readonly string[] {
  return signInStoreIds().map(signInStoreName)
}
