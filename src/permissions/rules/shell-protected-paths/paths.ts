import { homedir } from 'node:os'
import { defaultMercuryHome, getAuthScope, getMercuryHome } from '../../../platform/environment/envUtils.js'
import { hostEnv } from '../../../platform/environment/hostEnv.js'
import { toolShellStartingEnv } from '../../../platform/shell/startingEnvironment.js'
import { windowsShellRoadActive } from '../../../platform/shell/windowsShellRoad.js'
import { UNREAD_PART } from '../decision/command-analysis/reading.js'
import { protectedPathForms as pathFormsOf, mercurySecretPath as secretPathOf, credentialStorePath as storePathOf, spelling } from '../protectedPaths.js'
import { placedUnder } from '../runtimeProtection.js'
export { spelling }

const NAMED_VALUE = /\$\{(env:)?([a-z_]\w*)(?:(:?)[-=]((?:[^{}]|\{[^{}]*\})*))?\}|\$(env:)?([a-z_]\w*)|%([a-z_][\w()]*)%/gi
const SHELL_SETS = /^(?:_|SHLVL|SHELL|OLDPWD|IFS|S?RANDOM|SECONDS|EPOCH\w+|LINENO|HOSTNAME|HOSTTYPE|OSTYPE|MACHTYPE|PPID|E?UID|GROUPS|COLUMNS|LINES|OPT(?:IND|ARG|ERR)|PS[0-4]|BASH\w*|FUNCNAME|PIPESTATUS|DIRSTACK|REPLY)$/
const UNKNOWN_PART = `(?:${UNREAD_PART}|\\$\\{[^}]*\\}|\\$\\((?:[^()]|\\([^()]*\\))*\\)|\`[^\`]*\`|\\$(?:[a-z]+:)?[a-z_]\\w*|\\$[0-9@*#?!$_-]|%[a-z_][\\w()]*%)`
const UNKNOWN_PARTS = new RegExp(UNKNOWN_PART, 'gi')
const UNKNOWN_FOLDER = new RegExp(`^${UNKNOWN_PART}+(?:[\\\\/]\\.{1,2}(?=[\\\\/]))*(?=[\\\\/])`, 'i')

function givesAValue(command: string, name: string): boolean {
  const spelled = name.replace(/[()]/g, '\\$&')
  return new RegExp(`\\$\\{?(?:env:)?${spelled}\\}?[ \\t]*(?:[-+*/%]|\\?\\?)?=(?!=)|(?<![\\w$%]|\\$\\{|\\$env:|\\$\\{env:)${spelled}(?![\\w%])`, 'i').test(command)
}

export function shellWord(word: string, cwd?: string, command?: string, unset?: string): string {
  if (!/[$%]/.test(word)) return word
  const env = toolShellStartingEnv()
  const names = Object.keys(env)
  const held = (name: string, anyCase: boolean): { value: string | undefined } | null => {
    if (command !== undefined && givesAValue(command, name)) return null
    if (name.toUpperCase() === 'PWD') return { value: cwd }
    if (SHELL_SETS.test(name)) return null
    return { value: env[name] ?? (anyCase ? env[names.find(key => key.toLowerCase() === name.toLowerCase()) ?? ''] : undefined) }
  }
  const valued = (text: string): string =>
    text.replace(NAMED_VALUE, (written: string, bracedEnv?: string, braced?: string, orEmpty?: string, otherwise?: string, plainEnv?: string, plain?: string, percent?: string) => {
      const known = held((braced ?? plain ?? percent)!, bracedEnv !== undefined || plainEnv !== undefined || percent !== undefined)
      if (known === null) return written
      if (otherwise === undefined) return known.value ?? (percent === undefined ? (unset ?? written) : written)
      return known.value === undefined || (orEmpty === ':' && known.value === '') ? valued(otherwise) : known.value
    })
  return valued(word)
}

export const mercurySecretPath = (path: string, cwd?: string): string | null => secretPathOf(placedUnder(path, cwd), cwd)
export const protectedPathForms = (path: string, cwd?: string): string[] => pathFormsOf(placedUnder(path, cwd), cwd)

function underShellTemp(word: string): string[] {
  if (!/^[\\/]tmp(?=[\\/]|$)/i.test(word) || !windowsShellRoadActive()) return []
  const env = toolShellStartingEnv()
  return Object.keys(env).filter(name => /^te?mp$/i.test(name) && env[name]).map(name => env[name] + word.slice(4))
}

function storeAt(reading: string, cwd: string | undefined): string | null {
  for (const one of [reading, ...underShellTemp(reading)]) {
    const store = storePathOf(placedUnder(one, cwd), cwd)
    if (store !== null) return store
  }
  return null
}

export function credentialStorePath(path: string, cwd?: string, command?: string): string | null {
  const word = shellWord(path, cwd, command)
  return storeAt(path, cwd) ?? (word === path || word === '' ? null : storeAt(word, cwd))
}

export function credentialStoreBehind(path: string, cwd: string, command: string): { path: string; unknown?: string } | null {
  const known = credentialStorePath(path, cwd, command)
  if (known !== null) return { path: known }
  const word = shellWord(path, cwd, command)
  const unknown = word.match(UNKNOWN_PARTS)?.[0]
  if (unknown === undefined) return null
  const without = (text: string): string => text.replace(UNKNOWN_PARTS, '')
  const folder = UNKNOWN_FOLDER.exec(word)?.[0]
  const homes = [hostEnv().HOME, hostEnv().USERPROFILE, homedir(), getMercuryHome(), getAuthScope(), defaultMercuryHome()].filter((home): home is string => !!home)
  const emptied = shellWord(path, cwd, command, '')
  const readings = [emptied === word ? '' : emptied, ...(folder === undefined ? [] : homes.map(home => home + without(word.slice(folder.length))))]
  for (const reading of new Set(readings)) {
    const store = reading === '' ? null : storeAt(reading, cwd)
    if (store !== null) return { path: store, unknown: unknown === UNREAD_PART ? '$(…)' : unknown }
  }
  return null
}
