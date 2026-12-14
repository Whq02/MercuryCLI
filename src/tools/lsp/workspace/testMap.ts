import { lstat } from 'node:fs/promises'
import { join, relative, resolve } from 'node:path'
import picomatch from 'picomatch'
import { toPosixSeparators } from '../../../platform/host-os/paths.js'
import { MERCURY_PROJECT_DIR } from '../../../platform/settings/projectConfig.js'
import { inside, readWorkspaceText, workspaceFiles, type ReadScope } from './files.js'
import { family } from './graph.js'
import { jsonManifest } from './manifests.js'

export const TEST_MAP = `${MERCURY_PROJECT_DIR}/test-map.json`
export const DECLARED_CHECKS = 8

export type DeclaredTests = {
  files: ReadonlyMap<string, readonly string[]>
  sources: ReadonlySet<string>
  limits(selected: ReadonlySet<string>): string[]
}

const AREAS = 64
const PATTERNS = 32
const CANDIDATES = 400
const LISTED = 3
const MAGIC = /[*?[\]{}]/

type Pattern = { pattern: string; wide: boolean; matches(path: string): boolean }
type Notes = { refused: string[]; long: boolean }
type Named = { pattern: string; wide: boolean; reason: string; files: string[]; hidden: number; packaged: number }

const none: DeclaredTests = { files: new Map(), sources: new Set(), limits: () => [] }

function patterns(value: unknown, notes: Notes): Pattern[] {
  const rows: Pattern[] = []
  const items: unknown[] = Array.isArray(value) ? value : []
  if (items.length > PATTERNS) notes.long = true
  for (const item of items.slice(0, PATTERNS)) {
    const pattern = typeof item === 'string' && item.length <= 256 && !/[\x00-\x1f\x7f\\]/.test(item) ? item.replace(/^(?:\.\/)+/, '').replace(/\/+$/, '') : ''
    try {
      if (!pattern || pattern === '.' || /^(?:\/|~|!|[a-z][\w+.-]*:)/i.test(pattern) || pattern.split('/').includes('..')) throw new Error('outside the repository')
      if (rows.some(row => row.pattern === pattern)) continue
      const wide = MAGIC.test(pattern)
      const glob = wide ? picomatch(pattern, { dot: true, strictBrackets: true, noext: true }) : undefined
      rows.push({ pattern, wide, matches: path => glob ? glob(path) : path === pattern || path.startsWith(`${pattern}/`) })
    } catch {
      notes.refused.push(typeof item === 'string' ? JSON.stringify(item.slice(0, 60)) : 'a non-string entry')
    }
  }
  return rows
}

function some(items: readonly string[]): string {
  return `${items.slice(0, LISTED).join(', ')}${items.length > LISTED ? ` and ${items.length - LISTED} more` : ''}`
}

export async function testMapHonoured(root: string): Promise<boolean> {
  try {
    const { isSettingSourceAllowedAtLaunch } = await import('../../../platform/settings/settingSources.js')
    if (!isSettingSourceAllowedAtLaunch('projectSettings')) return false
    const { isPathTrusted, checkHasTrustDialogAccepted } = await import('../../../platform/config/trust.js')
    const { getOriginalCwd } = await import('../../../boot/process-state/processState.js')
    return isPathTrusted(root) || inside(getOriginalCwd(), root) && checkHasTrustDialogAccepted()
  } catch {
    return false
  }
}

export async function declaredTests(root: string, changed: readonly string[], scope: ReadScope, honoured: (root: string) => boolean | Promise<boolean> = testMapHonoured): Promise<DeclaredTests> {
  scope.signal?.throwIfAborted()
  const file = join(root, TEST_MAP)
  const home = join(root, MERCURY_PROJECT_DIR)
  const only = (words: string): DeclaredTests => ({ ...none, limits: () => [`${TEST_MAP} ${words}`] })
  if (!await lstat(home).then(info => info.isDirectory(), () => false)) return none
  if (scope.allow && !scope.allow(home)) return none
  const kind = await lstat(file).then(info => info.isFile(), () => undefined)
  if (kind === undefined) return none
  if (!kind) return only('is not a regular file, so it declares no test')
  if (!await honoured(root)) return only('was not read: this folder is not trusted or project settings are off')
  if (scope.allow && !scope.allow(file)) return only('may not be read, so it declares no test here')
  let text: string
  try {
    text = await readWorkspaceText(file, scope)
  } catch {
    scope.signal?.throwIfAborted()
    return only('could not be read, so it declares no test here')
  }
  let rows: unknown[]
  try {
    const data = jsonManifest(text)
    if (data.schema !== 1 || !Array.isArray(data.areas)) throw new Error('another shape')
    rows = data.areas
  } catch {
    return only('is not {"schema": 1, "areas": [{"sources": [...], "tests": [...]}]}, so it declares no test')
  }
  const local = new Map(changed.filter(path => inside(root, path) && (!scope.allow || scope.allow(path))).map(path => [path, toPosixSeparators(relative(root, path))]))
  const faults: string[] = []
  const notes: Notes = { refused: [], long: false }
  const files = new Map<string, string[]>()
  const sources = new Set<string>()
  const named: Named[] = []
  let cut = false
  let walked: Array<[string, string]> | undefined
  if (rows.length > AREAS) faults.push(`only the first ${AREAS} areas were read`)
  for (const row of rows.slice(0, AREAS)) {
    const area: Record<string, unknown> = row && typeof row === 'object' ? { ...row } : {}
    const hit: string[] = []
    for (const source of patterns(area.sources, notes)) {
      let any = false
      for (const [path, name] of local) {
        if (!source.matches(name)) continue
        sources.add(path)
        any = true
      }
      if (any) hit.push(source.pattern)
    }
    if (!hit.length) continue
    const reason = hit.join(', ')
    const tests = patterns(area.tests, notes)
    if (!tests.length) faults.push(`the area for ${reason} lists no test`)
    for (const test of tests) {
      scope.signal?.throwIfAborted()
      walked ??= (await workspaceFiles(root, () => true, scope, [])).map(path => [path, toPosixSeparators(relative(root, path))])
      const found = walked.filter(([, name]) => test.matches(name)).map(([path]) => path)
      const entry: Named = { pattern: test.pattern, wide: test.wide || !found.includes(resolve(root, test.pattern)), reason, files: [], hidden: 0, packaged: 0 }
      for (const path of found) {
        const built = family(path)
        if (scope.allow && !scope.allow(path)) entry.hidden++
        else if (built === 'cmake') entry.packaged++
        else if (!files.has(path) && files.size >= CANDIDATES) cut = true
        else {
          const reasons = files.get(path) ?? []
          for (const pattern of hit) if (!reasons.includes(pattern)) reasons.push(pattern)
          files.set(path, reasons)
          entry.files.push(path)
        }
      }
      named.push(entry)
    }
  }
  const { refused, long } = notes
  if (long) faults.push(`only the first ${PATTERNS} paths of a list were read`)
  if (refused.length) faults.push(`${some(refused)} ${refused.length === 1 ? 'is' : 'are'} not a path or pattern inside the repository and ${refused.length === 1 ? 'was' : 'were'} skipped`)
  if (cut) faults.push(`more than ${CANDIDATES} files match its test patterns; the rest were left out`)
  return {
    files,
    sources,
    limits: selected => {
      const rows = [...new Set(named.flatMap(entry => {
        const what = `${JSON.stringify(entry.pattern)} (for ${entry.reason})`
        const lines: string[] = []
        if (entry.hidden) lines.push(`${what} names ${entry.hidden} file(s) that may not be read`)
        if (entry.packaged) lines.push(`${what} names ${entry.packaged} CTest file(s); those tests are selected by target, not by file`)
        if (lines.length || entry.files.some(path => selected.has(path))) return lines
        if (!entry.files.length) return [`${what} matches no file`]
        return [entry.wide ? `${what} matches ${entry.files.length} file(s), none a test that a declared run collects` : `${what} is not a test that a declared run collects`]
      }))]
      return [...faults, ...rows.slice(0, LISTED), ...(rows.length > LISTED ? [`${rows.length - LISTED} more of its test patterns selected nothing`] : [])].map(words => `${TEST_MAP}: ${words}`)
    },
  }
}
