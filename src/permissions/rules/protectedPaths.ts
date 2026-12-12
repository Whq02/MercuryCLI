import { homedir, userInfo } from 'node:os'
import { posix, resolve } from 'node:path'
import { getCwd } from '../../platform/files/cwd.js'
import { defaultMercuryHome, getAuthScope, getMercuryHome } from '../../platform/environment/envUtils.js'
import { getPathsForPermissionCheck } from '../../platform/files/fsOperations.js'
import { hostEnv } from '../../platform/environment/hostEnv.js'
import { projectConsentFolder } from '../../platform/settings/projectConsent.js'
import { passedOver } from '../../platform/errors/passedOver.js'

function ownTilde(word: string): string {
  try {
    const { username, homedir: home } = userInfo()
    if (username === '' || home === '') return word
    return word.replace(new RegExp(`^~${username.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?=/|$)`), home.replace(/\\/g, '/'))
  } catch (error) {
    passedOver(error)
    return word
  }
}

function homed(word: string): string {
  const home = hostEnv().HOME || hostEnv().USERPROFILE || homedir()
  const profile = hostEnv().USERPROFILE || home
  return ownTilde(word)
    .replace(/^~(?=\/|$)/, home.replace(/\\/g, '/'))
    .replace(/^(?:\$\{HOME\}|\$HOME|%HOME%)(?=\/|$)/i, home.replace(/\\/g, '/'))
    .replace(/^(?:%USERPROFILE%|\$\{?(?:env:)?USERPROFILE\}?)(?=\/|$)/i, profile.replace(/\\/g, '/'))
    .replace(/^(?:\$\{MERCURY_CONFIG_DIR\}|\$MERCURY_CONFIG_DIR|%MERCURY_CONFIG_DIR%|\$env:MERCURY_CONFIG_DIR)(?=\/|$)/i, getMercuryHome().replace(/\\/g, '/'))
}

const slashed = (path: string): string => path.trim().replace(/\\/g, '/')

export function spelling(path: string): string {
  return homed(slashed(path).replace(/^(?:[a-z0-9_.]+\/)?filesystem::(?=[a-z]:|[/~$%])/i, ''))
    .replace(/^\/+(?:\/[?.]|\?\?)\/+(?=[a-z]:)/i, '')
    .replace(/^\/(?:(?:mnt|cygdrive|proc\/cygdrive)\/)?([a-z])(?:\/|$)/i, '$1:/')
}

function comparable(path: string): string {
  return posix.normalize(spelling(path)).replace(/\/$/, '').normalize('NFC').toLowerCase()
}

export function protectedPathForms(path: string, cwd = getCwd()): string[] {
  const starts = new Set([spelling(path), homed(slashed(path))].map(word => (word.startsWith('/') || /^[a-z]:\//i.test(word) ? word : resolve(cwd, word))))
  return [...new Set([...starts].flatMap(start => getPathsForPermissionCheck(start)).map(comparable))]
}

const HOME_TREES = ['.ssh', '.aws', '.gnupg', '.kube', '.docker', '.azure', '.config/gh', '.config/gcloud', 'library/keychains', '.local/share/keyrings']
const HOME_FILES = ['.netrc', '.pgpass', '.npmrc', '.pypirc', '.git-credentials']
const SYSTEM_TREES = ['/etc/sudoers.d', '/etc/systemd', '/library/keychains']
const SYSTEM_FILES = ['/etc/sudoers', '/etc/passwd', '/etc/shadow']
const inside = (path: string, base: string): boolean => path === base || path.startsWith(base + '/')

export function credentialStorePath(path: string, cwd = getCwd()): string | null {
  const own = mercurySecretPath(path, cwd)
  if (own !== null) return own
  const consent = [getMercuryHome(), getAuthScope(), defaultMercuryHome()].filter((home): home is string => !!home).flatMap(home => protectedPathForms(projectConsentFolder(home), cwd))
  for (const candidate of protectedPathForms(path, cwd)) {
    if (consent.some(folder => inside(candidate, folder))) return candidate
  }
  const homes = [hostEnv().HOME, hostEnv().USERPROFILE, homedir()].filter((p): p is string => !!p).flatMap(p => protectedPathForms(p, cwd))
  for (const candidate of protectedPathForms(path, cwd)) {
    const system = candidate.replace(/^\/private\/etc(?=\/|$)/, '/etc')
    if (SYSTEM_FILES.includes(system) || SYSTEM_TREES.some(base => inside(system, base))) return candidate
    const conventional = candidate.match(/^(?:\/(?:users|home)\/[^/]+|\/root|[a-z]:\/users\/[^/]+)(?=\/|$)/)?.[0]
    for (const home of conventional ? [...homes, conventional] : homes) {
      if (HOME_FILES.some(file => candidate === `${home}/${file}`) || HOME_TREES.some(dir => inside(candidate, `${home}/${dir}`))) return candidate
    }
  }
  return null
}

const MERCURY_SECRET_PATTERNS = ['.credentials.json', '.provider-secrets.json', '*-auth.json', 'browser-secrets.json', '.credentials.json.corrupt.*', '.provider-secrets.json.corrupt.*']

export function mercurySecretReadIgnores(): Map<string, string[]> {
  return new Map([getMercuryHome(), getAuthScope(), defaultMercuryHome()].filter((path): path is string => !!path)
    .flatMap(home => getPathsForPermissionCheck(spelling(home)).map(path => [path, MERCURY_SECRET_PATTERNS] as [string, string[]])))
}

export function mercurySecretPath(path: string, cwd = getCwd()): string | null {
  const trimmed = path.trim()
  let target = trimmed
  if (/^mercury:\/\/file\//i.test(trimmed)) {
    const raw = trimmed.slice('mercury://file/'.length).split('?')[0]!
    try { target = decodeURIComponent(raw) } catch { target = raw }
  }
  const plain = target.replace(/:[-\d+,]+$/, '')
  const homes = [...mercurySecretReadIgnores().keys()].map(comparable)
  for (const candidate of protectedPathForms(plain, cwd)) {
    const parent = posix.dirname(candidate)
    const name = posix.basename(candidate)
    const conventional = /^(?:\/(?:users|home)\/[^/]+|\/root|[a-z]:\/users\/[^/]+)\/\.mercury$/.test(parent)
    if (!conventional && !homes.includes(parent)) continue
    if (/^(?:\.credentials\.json|\.provider-secrets\.json)(?:\.corrupt\.[^/]+)?$/.test(name) || /^.+-auth\.json$/.test(name) || name === 'browser-secrets.json') return candidate
  }
  return null
}
