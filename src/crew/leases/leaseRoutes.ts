import { existsSync, lstatSync, realpathSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import * as path from 'node:path'
import { getOriginalCwd, getSessionProjectDir } from '../../boot/process-state/processState.js'
import { passedOver } from '../../platform/errors/passedOver.js'
import { findCanonicalGitRoot, findGitRoot } from '../../platform/git/git.js'
import { pathModuleFor, samePathCase } from '../../platform/host-os/paths.js'
import { logForDebugging } from '../../platform/logs/debugLog.js'
import { MERCURY_PROJECT_DIR } from '../../platform/settings/projectConfig.js'
import { LEASE_FILENAME, LEASE_STORAGE_NAMES, WHOLE_TREE, isGitStorage, isLeaseStorage, isLeaseStorageHome, uncoveredBy } from './leaseKeys.js'

export interface StoreRoute {
  root: string
  top: string
  file: string
  git: boolean
}

export interface LeaseTarget {
  route: StoreRoute
  rel: string
  storage?: 'file' | 'home'
}

interface PathFacts {
  real: string
  directory: boolean
  routes: StoreRoute[]
}

const PATH_IN_TEXT = /(?:[\w.@~+-]+|\.{1,2})?(?:\/[\w.@~+-]+)+\/?/g
const FACTS_TTL_MS = 3000
const FACTS_LIMIT = 2048
const pathFacts = new Map<string, PathFacts>()
const caseFolding = new Map<string, boolean>()
const plainRoots = new Set<string>()
const sessionPlain = { asked: '', root: null as string | null }
let pathFactsBornAt = 0

function routeOf(root: string, top: string, git: boolean): StoreRoute {
  return { root, top, git, file: path.join(root, MERCURY_PROJECT_DIR, LEASE_FILENAME) }
}

function within(root: string, file: string): boolean {
  const rel = path.relative(root, file)
  return rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel)
}

function errnoOf(error: unknown): string | undefined {
  return (error as NodeJS.ErrnoException | null)?.code
}

function realOf(file: string): string {
  return realpathSync.native(file).normalize('NFC')
}

function realThroughMissing(file: string): string {
  const tail: string[] = []
  let current = path.resolve(file)
  for (;;) {
    try {
      return path.join(realOf(current), ...tail)
    } catch (error) {
      passedOver(error)
    }
    const parent = path.dirname(current)
    if (parent === current) return path.resolve(file)
    tail.unshift(path.basename(current))
    current = parent
  }
}

function isDirectoryOnDisk(real: string): boolean {
  try {
    return lstatSync(real).isDirectory()
  } catch (error) {
    passedOver(error)
    return false
  }
}

function gitRoutes(realDir: string): StoreRoute[] {
  const routes: StoreRoute[] = []
  let from: string | null = realDir
  while (from !== null) {
    const top: string | null = findGitRoot(from)
    if (top === null) break
    const root = findCanonicalGitRoot(top) ?? top
    if (!routes.some(route => route.root === root)) routes.push(routeOf(root, top, true))
    const parent = path.dirname(top)
    from = parent === top ? null : parent
  }
  return routes
}

function sessionPlainRoot(): string | null {
  const asked = getSessionProjectDir() ?? getOriginalCwd()
  if (sessionPlain.asked === asked) return sessionPlain.root
  let root: string | null = null
  try {
    const real = realOf(asked)
    root = findGitRoot(real) === null ? real : null
  } catch (error) {
    passedOver(error)
  }
  sessionPlain.asked = asked
  sessionPlain.root = root
  return root
}

function routesUnder(realDir: string): StoreRoute[] {
  const routes = gitRoutes(realDir)
  const session = sessionPlainRoot()
  for (const plain of session === null || plainRoots.has(session) ? plainRoots : [...plainRoots, session]) {
    if (within(plain, realDir) && !routes.some(route => route.root === plain)) routes.push(routeOf(plain, plain, false))
  }
  return routes
}

function factsOf(absolute: string): PathFacts {
  const now = Date.now()
  if (now - pathFactsBornAt > FACTS_TTL_MS || pathFacts.size > FACTS_LIMIT) {
    pathFacts.clear()
    pathFactsBornAt = now
  }
  const known = pathFacts.get(absolute)
  if (known !== undefined) return known
  const facts = factsOnDisk(absolute)
  pathFacts.set(absolute, facts)
  return facts
}

function factsOnDisk(absolute: string): PathFacts {
  try {
    const real = realThroughMissing(absolute)
    const standing = isDirectoryOnDisk(real)
    return { real, directory: standing || absolute.endsWith(path.sep), routes: routesUnder(standing ? real : path.dirname(real)) }
  } catch (error) {
    logForDebugging(`lease routes: ${absolute} could not be read on disk (${errnoOf(error) ?? String(error)}), so no lease store is consulted for it`)
    return { real: path.resolve(absolute), directory: absolute.endsWith(path.sep), routes: [] }
  }
}

export function storeRoutesOf(absolute: string): StoreRoute[] {
  return factsOf(absolute).routes
}

export function realLeasePath(absolute: string): string {
  return factsOf(absolute).real
}

export function pathsNamedIn(text: string, root: string): string[] {
  const named: string[] = []
  for (const [word] of text.matchAll(PATH_IN_TEXT)) {
    const absolute = path.resolve(root, word.startsWith('~/') ? path.join(homedir(), word.slice(2)) : word)
    if (existsSync(absolute) || existsSync(path.dirname(absolute))) named.push(word.endsWith(path.posix.sep) ? `${absolute}${path.sep}` : absolute)
  }
  return named
}

export function forgetPathFacts(absolute?: string): void {
  if (absolute === undefined) pathFacts.clear()
  else pathFacts.delete(absolute)
}

export function primaryStoreRoute(projectRoot: string): StoreRoute {
  const real = realOf(projectRoot)
  const top = findGitRoot(real)
  if (top !== null) return routeOf(findCanonicalGitRoot(top) ?? top, top, true)
  if (!plainRoots.has(real)) {
    plainRoots.add(real)
    pathFacts.clear()
  }
  return routeOf(real, real, false)
}

function caseInsensitiveStore(root: string): boolean {
  const known = caseFolding.get(root)
  if (known !== undefined) return known
  const folded = probeCaseInsensitive(root)
  caseFolding.set(root, folded)
  return folded
}

function probeCaseInsensitive(root: string): boolean {
  if (samePathCase('A', 'a')) return true
  try {
    for (const entry of [path.join(root, '.git'), path.join(root, MERCURY_PROJECT_DIR), root]) {
      const name = path.basename(entry)
      const other = name.replace(/[A-Za-z]/g, letter => letter === letter.toLowerCase() ? letter.toUpperCase() : letter.toLowerCase())
      const original = other === name ? undefined : statSync(entry, { throwIfNoEntry: false })
      if (original === undefined) continue
      const alternate = statSync(path.join(path.dirname(entry), other), { throwIfNoEntry: false })
      return alternate !== undefined && original.dev === alternate.dev && original.ino === alternate.ino
    }
  } catch (error) {
    const code = errnoOf(error)
    if (code !== 'ENOENT' && code !== 'ENOTDIR') logForDebugging(`engine leases: whether ${root} is on a case-insensitive disk could not be read (${code ?? String(error)}), so its paths are leased as written`)
    passedOver(error)
  }
  return false
}

function spell(route: StoreRoute, top: string, real: string, directory: boolean): string {
  const relative = path.relative(top, real).split(path.sep).join(path.posix.sep).normalize('NFC')
  if (relative === '') return WHOLE_TREE
  return (caseInsensitiveStore(route.root) ? relative.toLowerCase() : relative) + (directory ? path.posix.sep : '')
}

function topWithin(route: StoreRoute, real: string): string {
  let from: string | null = real
  while (from !== null) {
    const top: string | null = findGitRoot(from)
    if (top === null) break
    if ((findCanonicalGitRoot(top) ?? top) === route.root) return top
    const parent = path.dirname(top)
    from = parent === top ? null : parent
  }
  return route.top
}

function storagePartOf(route: StoreRoute, real: string): LeaseTarget['storage'] {
  const home = path.dirname(route.file)
  if (real === home) return 'home'
  return path.dirname(real) === home && LEASE_STORAGE_NAMES.includes(path.basename(real)) ? 'file' : undefined
}

export function leaseTargetsOf(absolute: string): LeaseTarget[] {
  const facts = factsOf(absolute)
  const targets: LeaseTarget[] = []
  for (const route of facts.routes) {
    if (!within(route.top, facts.real)) continue
    const rel = spell(route, route.top, facts.real, facts.directory)
    if (isGitStorage(rel)) continue
    const storage = storagePartOf(route, facts.real)
    targets.push(storage === undefined ? { route, rel } : { route, rel, storage })
  }
  return targets
}

export function checkoutOf(dir: string): StoreRoute | null {
  let routes: StoreRoute[]
  try {
    routes = factsOf(dir).routes
  } catch (error) {
    passedOver(error)
    return null
  }
  return routes.find(route => route.git) ?? null
}

export function workspaceViewOf(projectDir: string, workspaceDir: string): string {
  const project = checkoutOf(projectDir)
  const workspace = checkoutOf(workspaceDir)
  if (project === null || workspace === null || project.root !== workspace.root || project.top === workspace.top) return projectDir
  return path.join(workspace.top, path.relative(project.top, realThroughMissing(projectDir)))
}

export function canonicalProjectLeasePath(projectRoot: string, input: string, route: StoreRoute = primaryStoreRoute(projectRoot)): string {
  const root = realOf(projectRoot)
  if (typeof input !== 'string' || !input.trim() || input.includes('\0') || /[*?\[\]{}]/.test(input)) throw new Error('lease paths name project files or directories, not globs')
  const value = input.replace(/^res:\/\//, '').replace(/\\/g, '/')
  const wantsDirectory = value.length > 1 && value.endsWith('/')
  if (value.split(path.posix.sep).includes('..') || (/^[A-Za-z]:/.test(value) && pathModuleFor() === path.posix)) throw new Error(`lease path is outside the project: ${input}`)
  const absolute = path.resolve(root, value)
  if (!within(root, absolute) || absolute === root) throw new Error(`lease path is outside the project: ${input}`)
  let current = root
  for (const part of path.relative(root, absolute).split(path.sep)) {
    current = path.join(current, part)
    try {
      lstatSync(current)
      current = realOf(current)
    } catch (error) {
      if (errnoOf(error) !== 'ENOENT') throw error
      try {
        if (lstatSync(current).isSymbolicLink()) throw new Error(`lease path has a dangling symlink: ${input}`)
      } catch (missing) {
        if (errnoOf(missing) !== 'ENOENT') throw missing
      }
    }
    if (!within(root, current)) throw new Error(`lease path escapes the project through a symlink: ${input}`)
  }
  let directory = wantsDirectory
  try {
    const target = lstatSync(current)
    if (target.isDirectory()) directory = true
    else if (wantsDirectory) throw new Error(`lease path names a file, not a directory: ${input}`)
  } catch (error) {
    if (errnoOf(error) !== 'ENOENT') throw error
  }
  const rel = spell(route, topWithin(route, current), current, directory)
  if (rel === WHOLE_TREE) throw new Error(`lease path is outside the project: ${input}`)
  if (isGitStorage(rel)) throw new Error(`${input} is git's own storage and cannot be leased`)
  if (isLeaseStorage(rel)) throw new Error(`${input} is the lease store itself and cannot be leased`)
  if (isLeaseStorageHome(rel)) throw new Error(`${input} holds the lease store and cannot be leased`)
  return rel
}

export function pathsOutsideLeases(root: string, leasePaths: readonly string[], repoRelativePaths: readonly string[]): string[] {
  const fold = caseInsensitiveStore(primaryStoreRoute(root).root)
  const spelled = (value: string): string => (fold ? value.toLowerCase() : value).normalize('NFC')
  const leases = leasePaths.map(spelled)
  return repoRelativePaths.filter(target => uncoveredBy(leases, [spelled(target)]).length > 0)
}
