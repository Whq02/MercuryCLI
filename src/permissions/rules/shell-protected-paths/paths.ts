import { toolShellStartingEnv } from '../../../platform/shell/shellExec.js'
import { protectedPathForms as pathFormsOf, mercurySecretPath as secretPathOf, credentialStorePath as storePathOf, spelling } from '../protectedPaths.js'
import { placedUnder } from '../runtimeProtection.js'
export { spelling }

const NAMED_VALUE = /\$\{(?:env:)?([a-z_]\w*)\}|\$(?:env:)?([a-z_]\w*)|%([a-z_][\w()]*)%/gi

export function shellWord(word: string, cwd?: string): string {
  if (!/[$%]/.test(word)) return word
  const env = toolShellStartingEnv()
  const names = Object.keys(env)
  return word.replace(NAMED_VALUE, (written: string, braced?: string, plain?: string, percent?: string) => {
    const name = (braced ?? plain ?? percent)!
    if (cwd !== undefined && name.toUpperCase() === 'PWD') return cwd
    return env[name] ?? env[names.find(key => key.toLowerCase() === name.toLowerCase()) ?? ''] ?? written
  })
}

export const mercurySecretPath = (path: string, cwd?: string): string | null => secretPathOf(placedUnder(path, cwd), cwd)
export const protectedPathForms = (path: string, cwd?: string): string[] => pathFormsOf(placedUnder(path, cwd), cwd)

export function credentialStorePath(path: string, cwd?: string): string | null {
  const written = storePathOf(placedUnder(path, cwd), cwd)
  if (written !== null) return written
  const word = shellWord(path, cwd)
  return word === path || word === '' ? null : storePathOf(placedUnder(word, cwd), cwd)
}
