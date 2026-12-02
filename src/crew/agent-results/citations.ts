import { createHash } from 'node:crypto'
import { readFile, realpath, stat } from 'node:fs/promises'
import { basename, isAbsolute, resolve } from 'node:path'
import { findGitRoot } from '../../platform/git/gitRoot.js'
import { errorMessage, isENOENT, isFsInaccessible } from '../../platform/errors/errors.js'
import type { ToolPermissionContext } from '../../tools/kit/tool.js'
import { READ_TOOL_NAME } from '../../tools/kit/names/read.js'
import { CREW_PAYLOAD_BOUNDS } from '../payloads/contracts.js'
import { repositoryPath, type CitationFact } from '../payloads/observed.js'

const CITED_FILE_BYTES = 2 * 1024 * 1024
const CITATIONS_READ = 48
const CITATION = /(?<![\w./\\:@~-])((?:\.{1,2}[\\/]|[\\/]|[A-Za-z]:[\\/])?(?:[\w.@+~-]+[\\/])*(?:[\w.@+~-]+\.([A-Za-z][\w+-]{0,9})|Makefile|Dockerfile|Jenkinsfile|Rakefile|Gemfile|Procfile|Justfile)):(\d{1,7})(?:\s?-\s?(\d{1,7})|:\d{1,5})?(?![\w-])/g
const TEXT_ENDINGS = new Set(['ts', 'tsx', 'mts', 'cts', 'js', 'jsx', 'mjs', 'cjs', 'py', 'pyi', 'rs', 'go', 'java', 'kt', 'kts', 'swift', 'c', 'h', 'cc', 'cpp', 'cxx', 'hpp', 'hh', 'cs', 'rb', 'php', 'sh', 'bash', 'zsh', 'ps1', 'sql', 'md', 'mdx', 'txt', 'json', 'jsonc', 'yaml', 'yml', 'toml', 'ini', 'cfg', 'conf', 'xml', 'html', 'htm', 'css', 'scss', 'less', 'vue', 'svelte', 'lua', 'pl', 'r', 'scala', 'dart', 'zig', 'ex', 'exs', 'erl', 'hs', 'ml', 'tf', 'gradle', 'cmake', 'mk', 'proto', 'graphql', 'tsv', 'csv', 'gd', 'm', 'mm', 'sbt', 'clj', 'el', 'vim', 'nix', 'lock', 'snap'])

type Cited = { spelled: string; first: number; last: number }
export type TakenCitation = { fact: CitationFact; file: string | null }

function citationsIn(text: string): Cited[] {
  const found = new Map<string, Cited>()
  for (const match of text.matchAll(CITATION)) {
    const spelled = match[1]!
    if (!/[\\/]/.test(spelled) && match[2] !== undefined && !TEXT_ENDINGS.has(match[2].toLowerCase())) continue
    const first = Number(match[3])
    const second = match[4] === undefined ? first : Number(match[4])
    if (first < 1 || second < 1) continue
    const cited = { spelled, first: Math.min(first, second), last: Math.max(first, second) }
    found.set(`${spelled}:${cited.first}-${cited.last}`, cited)
    if (found.size >= CITATIONS_READ) break
  }
  return [...found.values()]
}

type OwnRead = (file: string) => string | null

async function ownReadOf(permission: ToolPermissionContext | undefined, root: string): Promise<OwnRead> {
  const { checkReadPermissionForTool } = await import('../../permissions/rules/filesystem.js')
  const { modeBypassesPermissions } = await import('../../permissions/rules/permissionMode.js')
  const { runWithCwdOverride } = await import('../../platform/files/cwd.js')
  const rules = permission ?? await rulesOnDisk()
  const reader = { name: READ_TOOL_NAME, getPath: (input: { file_path: string }): string => input.file_path }
  return file => runWithCwdOverride(root, () => {
    const verdict = checkReadPermissionForTool(reader, { file_path: file }, rules)
    if (verdict.behavior === 'allow' || (verdict.behavior === 'ask' && modeBypassesPermissions(rules.mode))) return null
    return verdict.behavior === 'deny'
      ? 'the citing agent\'s own Read is refused there, by the session\'s rules or by Mercury'
      : 'the citing agent\'s own Read would have asked first: the path, or what it links to, is outside what that agent reads unasked'
  })
}

async function rulesOnDisk(): Promise<ToolPermissionContext> {
  const { getEmptyToolPermissionContext } = await import('../../tools/kit/tool.js')
  const { applyPermissionRulesToPermissionContext } = await import('../../permissions/rules/permissionDoor.js')
  const { loadAllPermissionRulesFromDisk } = await import('../../permissions/rules/permissionsLoader.js')
  return applyPermissionRulesToPermissionContext(getEmptyToolPermissionContext(), loadAllPermissionRulesFromDisk())
}

async function present(file: string): Promise<boolean> {
  try {
    return (await stat(file)).isFile()
  } catch (error) {
    if (isFsInaccessible(error)) return false
    throw error
  }
}

async function resolved(cited: Cited, root: string, ownRead: OwnRead, known: readonly string[]): Promise<TakenCitation> {
  const lineRange: [number, number] = [cited.first, cited.last]
  const literal = isAbsolute(cited.spelled) ? resolve(cited.spelled) : resolve(root, cited.spelled)
  const namesakes = /[\\/]/.test(cited.spelled) || (await present(literal)) ? [] : [...new Set(known.filter(file => basename(file) === cited.spelled))]
  const absolute = namesakes.length === 1 ? namesakes[0]! : literal
  const path = repositoryPath(findGitRoot(root) ?? root, absolute) ?? cited.spelled
  const unresolved = (why: string): TakenCitation => ({ fact: { path, lineRange, unresolved: why }, file: null })
  const refused = ownRead(absolute)
  if (refused !== null) return unresolved(refused)
  let bytes: Buffer
  let real: string
  try {
    real = await realpath(absolute)
    const refusedThere = real === absolute ? null : ownRead(real)
    if (refusedThere !== null) return unresolved(refusedThere)
    const facts = await stat(real)
    if (!facts.isFile()) return unresolved('not a file')
    if (facts.size > CITED_FILE_BYTES) return unresolved(`the file is ${facts.size} bytes, past the ${CITED_FILE_BYTES} read for a citation`)
    bytes = await readFile(real)
  } catch (error) {
    return unresolved(isENOENT(error) ? 'no such file in the helper\'s working tree' : `the file could not be read: ${errorMessage(error)}`)
  }
  if (bytes.subarray(0, 8192).includes(0)) return unresolved('not a text file')
  const lines = bytes.toString('utf8').split('\n')
  if (lines.at(-1) === '') lines.pop()
  if (cited.first > lines.length) return unresolved(`line ${cited.first} is past the end: the file has ${lines.length} lines`)
  if (cited.last > lines.length) return unresolved(`lines ${cited.first}-${cited.last} run past the end: the file has ${lines.length} lines`)
  const span = lines.slice(cited.first - 1, cited.last)
  return { fact: { path, lineRange, sha256: createHash('sha256').update(bytes).digest('hex'), lines: span.slice(0, CREW_PAYLOAD_BOUNDS.citedLines), omittedLines: Math.max(0, span.length - CREW_PAYLOAD_BOUNDS.citedLines) }, file: real }
}

export async function citedSourceOf(text: string, root: string, permission: ToolPermissionContext | undefined, changed: readonly string[]): Promise<TakenCitation[]> {
  const cited = citationsIn(text)
  if (cited.length === 0) return []
  const ownRead = await ownReadOf(permission, root)
  const known = [...changed, ...cited.filter(citation => /[\\/]/.test(citation.spelled)).map(citation => (isAbsolute(citation.spelled) ? resolve(citation.spelled) : resolve(root, citation.spelled)))]
  const taken: TakenCitation[] = []
  for (const citation of cited) taken.push(await resolved(citation, root, ownRead, known))
  return taken
}
