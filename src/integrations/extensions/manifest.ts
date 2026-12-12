import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { isAbsolute, join, relative, resolve, sep } from 'node:path'
import { stripBOM } from '../../platform/storage/jsonRead.js'
import { z } from 'zod'
import { HOOK_EVENTS, HOOK_TIMEOUT_MAX_S } from '../event-hooks/contract.js'
import { matcherCompiles } from '../event-hooks/matcherGrammar.js'
import { LspServerConfigSchema } from '../lsp/lspServerConfigSchema.js'
import { lazySchema } from '../../platform/primitives/lazySchema.js'
import { SHELL_TYPES } from '../../platform/shell/shellProvider.js'
import { MANIFEST_FILE } from './paths.js'
import { treeFileDigests } from './tree.js'
import { isOneOf } from '../../platform/primitives/isOneOf.js'


export const NAME_PATTERN = /^[a-z0-9][a-z0-9-]{0,39}$/
export const NAME_RULE = 'lowercase letters, digits and hyphens, 1–40 characters, starting with a letter or digit'
export const RESERVED_LABELS = ['project', 'session', 'mercury'] as const
export const RESERVED_MODULE_REASON = 'this build loads declarative extensions; `module` is reserved'
export const DESCRIPTION_MAX = 200

export const CONTRIBUTION_KINDS = [
  'skills',
  'commands',
  'agents',
  'hooks',
  'servers',
  'language',
  'keybindings',
] as const
export type ContributionKind = (typeof CONTRIBUTION_KINDS)[number]

export const SWITCH_KINDS = ['hooks', 'servers', 'language', 'agents', 'skills', 'keybindings'] as const
export type SwitchKind = (typeof SWITCH_KINDS)[number]


const relativeDirSchema = lazySchema(() =>
  z
    .string()
    .min(1)
    .describe('A directory path relative to the extension root (`./skills`). It must stay inside the root.'),
)

const extensionHookSchema = lazySchema(() =>
  z.strictObject({
    run: z
      .string()
      .min(1)
      .describe('The command line. `${MERCURY_EXTENSION_ROOT}`, `${MERCURY_EXTENSION_DATA}` and `${option.KEY}` substitute before it runs.'),
    name: z.string().optional().describe('The words every line about the hook uses, and the status row while it runs.'),
    match: z.string().optional().describe("Names (`Write|Edit`) or a regular expression matched against the event's match field. Absent matches everything."),
    shell: z.enum(SHELL_TYPES).optional().describe("Shell to run the command with: 'bash' or 'powershell'. Defaults to bash."),
    timeout: z.number().positive().max(HOOK_TIMEOUT_MAX_S).optional().describe('Seconds before the hook is ended; 600 unless set.'),
    background: z.boolean().optional().describe('Run in the background without holding the moment; the answer arrives at the next turn.'),
    wake: z.boolean().optional().describe('Run in the background and wake the model when the hook blocks. Implies background.'),
    once: z.boolean().optional().describe('Run this hook once per session, then stand down.'),
    watch: z.array(z.string().min(1)).optional().describe('file.changed only: the files to watch, relative to the project.'),
  }).superRefine((entry, ctx) => {
    if (matcherCompiles(entry.match)) return
    ctx.addIssue({ code: 'custom', message: `match is not a valid regular expression: ${JSON.stringify(entry.match)}` })
  }),
)

const stdioServerSchema = lazySchema(() =>
  z.strictObject({
    type: z.literal('stdio').optional().describe("The transport. Absent means 'stdio'."),
    command: z.string().min(1).describe('The executable. `${MERCURY_EXTENSION_ROOT}` and `${option.KEY}` substitute; a bare name is looked up on PATH.'),
    args: z.array(z.string()).optional().describe('Arguments, each substituted the same way.'),
    env: z.record(z.string(), z.string()).optional().describe('Environment for the server process, values substituted. MERCURY_EXTENSION_ROOT and MERCURY_EXTENSION_DATA are always set.'),
  }),
)

const remoteServerSchema = lazySchema(() =>
  z.strictObject({
    type: z.enum(['http', 'sse']).describe("The transport: 'http' (streamable HTTP) or 'sse'."),
    url: z
      .string()
      .min(1)
      .regex(/^https?:\/\//i, "must start with http:// or https:// (the transport rides HTTP; `${option.KEY}` substitutes in the rest)")
      .describe('The endpoint URL. `${option.KEY}` substitutes.'),
    headers: z.record(z.string(), z.string()).optional().describe('Request headers, values substituted.'),
  }),
)

const serverSchema = lazySchema(() => z.union([stdioServerSchema(), remoteServerSchema()]))

const optionSchema = lazySchema(() =>
  z.strictObject({
    type: z.enum(['string', 'number', 'boolean', 'directory', 'file']).describe('The value kind the operator is asked for.'),
    title: z.string().optional().describe('The short label shown when the operator is asked.'),
    description: z.string().optional().describe('One line explaining what the value is for.'),
    required: z.boolean().optional().describe('A required option left empty makes the extension partial with the reason "option X not set".'),
    default: z.union([z.string(), z.number(), z.boolean(), z.array(z.string())]).optional().describe('The value used until the operator sets one.'),
    sensitive: z.boolean().optional().describe('Stored in the secure store, never the settings file; never substituted into prose the model reads (a placeholder naming the key appears instead).'),
    multiple: z.boolean().optional().describe('Accept a list of values.'),
    min: z.number().optional().describe('Lower bound for a number option.'),
    max: z.number().optional().describe('Upper bound for a number option.'),
  }),
)

export const ContributesSchema = lazySchema(() =>
  z.strictObject({
    skills: z.array(relativeDirSchema()).optional().describe('Directories whose child directories each hold a SKILL.md — one skill each, registered as /<name>:<skill>.'),
    commands: z.array(relativeDirSchema()).optional().describe('Directories of <cmd>.md prompt files (one level deep; a subdirectory namespaces /<name>:<dir>:<cmd>), registered as /<name>:<cmd>.'),
    agents: z.array(relativeDirSchema()).optional().describe('Directories of <agent>.md definitions, registered as agent type <name>:<agent>. Privilege-raising frontmatter (permission mode, hooks, servers) is ignored with a health note.'),
    hooks: z
      .record(z.string(), z.array(extensionHookSchema()))
      .optional()
      .describe("Hook event name → command hooks, the operator's own hooks shape (`run` entries only, each with its own `match`). The event names are the one table's; a name outside it is skipped with a health note."),
    servers: z
      .record(z.string(), serverSchema())
      .optional()
      .describe("MCP servers by short name, the operator's own server shape (stdio, http or sse). Connected as ext:<name>:<server>; their tools pass the permission engine like any MCP tool."),
    language: z
      .record(z.string(), LspServerConfigSchema())
      .optional()
      .describe("Language servers by short name, Mercury's language-server config shape. Started as ext:<name>:<server>."),
    keybindings: z
      .record(z.string(), z.string())
      .optional()
      .describe("Default chords → one of THIS extension's own commands or skills (`/<name>:…`). Applied only when the operator's keybindings leave the chord free."),
  }),
)

export const NeedsSchema = lazySchema(() =>
  z.strictObject({
    binaries: z.array(z.string().min(1)).optional().describe('Executables that must be on PATH. Probed at health time; missing ⇒ partial with "x not on PATH".'),
    env: z.array(z.string().min(1)).optional().describe('Environment variables the extension reads. Probed; unset ⇒ partial with "X unset".'),
    network: z.array(z.string().min(1)).optional().describe('Hosts it talks to. Informative: painted on the approval card and the detail pane; not enforced.'),
    options: z
      .record(z.string().regex(/^[A-Za-z_][A-Za-z0-9_]*$/, 'option keys are identifiers (letters, digits, underscore)'), optionSchema())
      .optional()
      .describe('Operator-configured values, collected on approval and editable later. Each reaches hooks as MERCURY_EXTENSION_OPTION_<KEY> and substitutes as `${option.KEY}`.'),
  }),
)

const authorSchema = lazySchema(() =>
  z.strictObject({
    name: z.string().min(1).describe("The author's name."),
    url: z.string().url().optional().describe("The author's URL."),
  }),
)

export const ExtensionManifestSchema = lazySchema(() =>
  z.object({
    name: z.string().regex(NAME_PATTERN, `name: ${NAME_RULE}`).describe(`The extension's name — half of its id (<name>@<source label>) and the namespace of every contribution. ${NAME_RULE}.`),
    version: z.string().min(1).regex(/^\S+$/, 'version: no whitespace').describe('Any non-empty string without whitespace. Keys updates and approval; Mercury detects "different", the catalogue says which is newer.'),
    description: z.string().min(1).max(DESCRIPTION_MAX).refine(s => !s.includes('\n'), 'description: one line').describe(`One line, at most ${DESCRIPTION_MAX} characters; shown on the approval card and on the extension's card and side pane in /extensions, and printed by mercury extensions enable.`),
    author: authorSchema().optional().describe('Shown in the detail pane.'),
    homepage: z.string().url().optional().describe('A URL, shown in the detail pane.'),
    license: z.string().optional().describe('The licence identifier, shown in the detail pane.'),
    mercury: z
      .string()
      .regex(/^>=\d+\.\d+\.\d+/, 'mercury: a version floor of the form >=x.y.z')
      .optional()
      .describe('A version floor (`>=x.y.z`). Unmet ⇒ broken with the reason "needs Mercury ≥ x.y.z".'),
    contributes: ContributesSchema().optional().describe('What the extension adds to Mercury. Skills, agents, hooks and servers keep the shape the operator places by hand in the project config estate; commands are the extension\'s own.'),
    needs: NeedsSchema().optional().describe('What the extension requires from the machine and the operator.'),
    module: z.unknown().optional().describe(`Reserved for the in-process code tier. ${RESERVED_MODULE_REASON}.`),
  }),
)

export type ExtensionManifest = z.infer<ReturnType<typeof ExtensionManifestSchema>>

export const COMPANION_KINDS = ['computer'] as const
export type CompanionKind = (typeof COMPANION_KINDS)[number]
const COMPANION_REFUSAL = 'contributes.companion: a companion for computer use comes only with an extension that ships inside Mercury, never with one that is installed'

export type BundledManifest = ExtensionManifest & { contributes?: NonNullable<ExtensionManifest['contributes']> & { companion?: CompanionKind } }

export function bundledManifestOf(name: string, raw: Record<string, unknown>): BundledManifest {
  const contributes = raw.contributes !== null && typeof raw.contributes === 'object' ? (raw.contributes as Record<string, unknown>) : null
  const { companion, ...rest } = contributes ?? {}
  if (companion !== undefined && !isOneOf(COMPANION_KINDS, companion)) throw new Error(`${name}: contributes.companion is ${JSON.stringify(companion)}; it is one of ${COMPANION_KINDS.join(', ')}`)
  const parsed = parseManifestValue(contributes === null ? raw : { ...raw, contributes: rest }, { strict: true })
  if (!parsed.ok) throw new Error(`${name}: ${parsed.errors.join('; ')}`)
  return companion === undefined ? parsed.manifest : { ...parsed.manifest, contributes: { ...parsed.manifest.contributes, companion } }
}

export type ManifestNeeds = NonNullable<ExtensionManifest['needs']>
export type ManifestOption = z.infer<ReturnType<typeof optionSchema>>
export type ManifestHook = z.infer<ReturnType<typeof extensionHookSchema>>
export type ManifestServer = z.infer<ReturnType<typeof serverSchema>>

export const KNOWN_TOP_LEVEL_KEYS: ReadonlySet<string> = new Set([
  'name',
  'version',
  'description',
  'author',
  'homepage',
  'license',
  'mercury',
  'contributes',
  'needs',
  'module',
])


export type ManifestParse =
  | { ok: true; manifest: ExtensionManifest; warnings: string[] }
  | { ok: false; errors: string[]; warnings: string[] }

export function issuePath(path: ReadonlyArray<PropertyKey>): string {
  return path.map(p => (typeof p === 'number' ? `[${p}]` : String(p))).join('.').replace(/\.\[/g, '[')
}

export function parseManifestText(text: string, options: { strict?: boolean } = {}): ManifestParse {
  let raw: unknown
  try {
    raw = JSON.parse(stripBOM(text))
  } catch (error) {
    return { ok: false, errors: [`manifest is not JSON: ${error instanceof Error ? error.message : String(error)}`], warnings: [] }
  }
  return parseManifestValue(raw, options)
}

export function parseManifestValue(raw: unknown, options: { strict?: boolean } = {}): ManifestParse {
  const warnings: string[] = []
  const errors: string[] = []
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    return { ok: false, errors: ['manifest must be a JSON object'], warnings }
  }
  const record = raw as Record<string, unknown>
  for (const key of Object.keys(record)) {
    if (!KNOWN_TOP_LEVEL_KEYS.has(key)) {
      const line = `unknown top-level key "${key}"`
      if (options.strict) errors.push(line)
      else warnings.push(line)
    }
  }
  const contributes = record['contributes']
  const companion = contributes !== null && typeof contributes === 'object' && !Array.isArray(contributes) && Object.hasOwn(contributes, 'companion')
  if (companion) errors.push(COMPANION_REFUSAL)
  const { companion: _companion, ...declared } = companion ? (contributes as Record<string, unknown>) : {}
  const parsed = ExtensionManifestSchema().safeParse(companion ? { ...record, contributes: declared } : record)
  if (!parsed.success) {
    for (const issue of parsed.error.issues) {
      errors.push(`${issuePath(issue.path) || '<root>'}: ${issue.message}`)
    }
  }
  if (record['module'] !== undefined) {
    errors.push(RESERVED_MODULE_REASON)
  }
  if (errors.length > 0) return { ok: false, errors, warnings }
  return { ok: true, manifest: parsed.success ? parsed.data : (record as ExtensionManifest), warnings }
}

export type ManifestRead =
  | { status: 'ok'; manifest: ExtensionManifest; warnings: string[]; path: string }
  | { status: 'missing'; path: string }
  | { status: 'invalid'; errors: string[]; warnings: string[]; path: string }

export function readManifest(dir: string, options: { strict?: boolean } = {}): ManifestRead {
  const path = join(dir, MANIFEST_FILE)
  let text: string
  try {
    text = readFileSync(path, 'utf8')
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code
    if (code === 'ENOENT' || code === 'ENOTDIR') return { status: 'missing', path }
    return { status: 'invalid', errors: [`manifest unreadable: ${error instanceof Error ? error.message : String(error)}`], warnings: [], path }
  }
  const parsed = parseManifestText(text, options)
  if (!parsed.ok) return { status: 'invalid', errors: parsed.errors, warnings: parsed.warnings, path }
  const pathErrors = manifestPathErrors(parsed.manifest, dir)
  if (pathErrors.length > 0) return { status: 'invalid', errors: pathErrors, warnings: parsed.warnings, path }
  return { status: 'ok', manifest: parsed.manifest, warnings: parsed.warnings, path }
}


export function resolveInsideRoot(root: string, declared: string): string | null {
  const absoluteRoot = resolve(root)
  const candidate = isAbsolute(declared) ? resolve(declared) : resolve(absoluteRoot, declared)
  const rel = relative(absoluteRoot, candidate)
  if (rel === '') return candidate
  if (rel.startsWith('..') || isAbsolute(rel)) return null
  if (rel.split(sep)[0] === '..') return null
  return candidate
}

export function manifestPathErrors(manifest: ExtensionManifest, root: string): string[] {
  const errors: string[] = []
  const contributes = manifest.contributes ?? {}
  for (const kind of ['skills', 'commands', 'agents'] as const) {
    const dirs = contributes[kind] ?? []
    dirs.forEach((dir, index) => {
      if (resolveInsideRoot(root, dir) === null) {
        errors.push(`contributes.${kind}[${index}]: path "${dir}" resolves outside the extension root`)
      }
    })
  }
  return errors
}


export function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`
  if (value && typeof value === 'object') {
    const keys = Object.keys(value as Record<string, unknown>).sort()
    return `{${keys
      .filter(k => (value as Record<string, unknown>)[k] !== undefined)
      .map(k => `${JSON.stringify(k)}:${canonicalJson((value as Record<string, unknown>)[k])}`)
      .join(',')}}`
  }
  return JSON.stringify(value)
}

const HASH_EXCEPT: ReadonlySet<string> = new Set([MANIFEST_FILE])

export function contributionsHash(manifest: Pick<ExtensionManifest, 'contributes' | 'needs'>, root: string): string {
  const files = treeFileDigests(root, { except: HASH_EXCEPT })
  const canonical = canonicalJson({ contributes: manifest.contributes ?? {}, needs: manifest.needs ?? {}, files })
  return `sha256:${createHash('sha256').update(canonical).digest('hex')}`
}

export function shortHash(hash: string | null | undefined): string {
  if (!hash) return '—'
  const body = hash.replace(/^sha256:/, '')
  return body.slice(0, 7)
}


export function extensionId(name: string, label: string): string {
  return `${name}@${label}`
}

export function parseExtensionId(id: string): { name: string; label: string } | null {
  const at = id.indexOf('@')
  if (at <= 0 || at === id.length - 1) return null
  return { name: id.slice(0, at), label: id.slice(at + 1) }
}

export const SERVER_PREFIX = 'ext:'

export function serverRuntimeName(name: string, server: string): string {
  return `${SERVER_PREFIX}${name}:${server}`
}

export function parseServerRuntimeName(runtimeName: string): { name: string; server: string } | null {
  if (!runtimeName.startsWith(SERVER_PREFIX)) return null
  const rest = runtimeName.slice(SERVER_PREFIX.length)
  const colon = rest.indexOf(':')
  if (colon <= 0 || colon === rest.length - 1) return null
  return { name: rest.slice(0, colon), server: rest.slice(colon + 1) }
}

export function isReservedLabel(label: string): boolean {
  return isOneOf(RESERVED_LABELS, label)
}

export const HOOK_EVENT_NAMES: ReadonlySet<string> = new Set(HOOK_EVENTS)

export function declaredKinds(manifest: ExtensionManifest): ContributionKind[] {
  const c = manifest.contributes ?? {}
  const out: ContributionKind[] = []
  for (const kind of CONTRIBUTION_KINDS) {
    const value = c[kind]
    if (value === undefined) continue
    if (Array.isArray(value) ? value.length > 0 : Object.keys(value).length > 0) out.push(kind)
  }
  return out
}

export function contributionCounts(manifest: ExtensionManifest): Partial<Record<ContributionKind, number>> {
  const c = manifest.contributes ?? {}
  const counts: Partial<Record<ContributionKind, number>> = {}
  if (c.skills?.length) counts.skills = c.skills.length
  if (c.commands?.length) counts.commands = c.commands.length
  if (c.agents?.length) counts.agents = c.agents.length
  if (c.hooks) {
    let n = 0
    for (const hooks of Object.values(c.hooks)) n += hooks.length
    if (n > 0) counts.hooks = n
  }
  if (c.servers && Object.keys(c.servers).length) counts.servers = Object.keys(c.servers).length
  if (c.language && Object.keys(c.language).length) counts.language = Object.keys(c.language).length
  if (c.keybindings && Object.keys(c.keybindings).length) counts.keybindings = Object.keys(c.keybindings).length
  return counts
}
