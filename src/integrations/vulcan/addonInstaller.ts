
import { existsSync, lstatSync, mkdirSync, readFileSync, realpathSync, rmSync, unlinkSync, writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { renameWithWin32RetrySync } from '../../platform/substrate/durablePublish.js'
import * as path from 'node:path'
import { sleep } from '../../platform/async/sleep.js'
import { vulcanEnabled, vulcanLiteMode } from './vulcanGates.js'
import { listVulcanInstances, selectVulcanInstance } from './instances.js'
import type { VulcanAddonFile } from './addonFiles.generated.js'
import { readBundledAsset } from '../../platform/product/bundledAsset.js'
import { classCacheReport } from './classCache.js'
import {
  describePresenceProcesses,
  presenceNudge,
  derivePresence,
  takeCensus,
  type GodotEditorPresence,
} from './editorPresence.js'
import type { GodotProcess } from './godotProcessCensus.js'
import { getVulcanClient, type VulcanResult } from './vulcanClient.js'
import { passedOver } from '../../platform/errors/passedOver.js'
import { assertLeaseAllowsWrite, writeUnderLease } from '../../crew/leases/door.js'
import { sectionSpan } from './godotConfigSection.js'

export { sectionSpan }

const LEGACY_TOKEN_FILE = path.join('.godot', 'mercury-vulcan-token')

const ADDON_DIR = path.join('addons', 'mercury_vulcan')
const PLUGIN_CFG_RES = 'res://addons/mercury_vulcan/plugin.cfg'
const RUNTIME_AUTOLOAD = 'MercuryVulcanRuntimeBridge'
const RUNTIME_AUTOLOAD_SCRIPT = 'res://addons/mercury_vulcan/core/runtime_bridge.gd'
const RUNTIME_AUTOLOAD_ROW_VALUE = `"*${RUNTIME_AUTOLOAD_SCRIPT}"`
const RECEIPT_VALUE_CAP = 160

export interface VulcanInstallStatus {
  installed: boolean
  digestMatch: boolean
  enabled: boolean
  projectReadError?: string
  bundledFiles: number
}

let vulcanAddonFilesMemo: readonly VulcanAddonFile[] | undefined
let vulcanAddonDigestMemo: string | undefined

function loadSourceAddonGenerated(): { digest: string; files: readonly VulcanAddonFile[] } {
  const source = readFileSync(fileURLToPath(new URL('./addonFiles.generated.ts', import.meta.url)), 'utf8')
  const digestMatch = /VULCAN_ADDON_DIGEST\s*=\s*'([^']*)'/.exec(source)
  const filesStart = source.indexOf('VULCAN_ADDON_FILES:')
  const arrayStart = filesStart >= 0 ? source.indexOf('[', filesStart) : -1
  const arrayEnd = arrayStart >= 0 ? source.lastIndexOf(']') : -1
  return {
    digest: digestMatch?.[1] ?? '',
    files: arrayStart >= 0 && arrayEnd > arrayStart ? (JSON.parse(source.slice(arrayStart, arrayEnd + 1)) as VulcanAddonFile[]) : [],
  }
}

export function vulcanAddonDigest(): string {
  if (typeof MERCURY_VULCAN_ADDON_DIGEST === 'string') return MERCURY_VULCAN_ADDON_DIGEST
  if (vulcanAddonDigestMemo === undefined) vulcanAddonDigestMemo = loadSourceAddonGenerated().digest
  return vulcanAddonDigestMemo
}

function vulcanAddonFiles(): readonly VulcanAddonFile[] {
  if (vulcanAddonFilesMemo !== undefined) return vulcanAddonFilesMemo
  if (typeof MERCURY_VULCAN_ADDON_ASSET === 'string') {
    vulcanAddonFilesMemo = JSON.parse(readBundledAsset(MERCURY_VULCAN_ADDON_ASSET)!) as VulcanAddonFile[]
    return vulcanAddonFilesMemo
  }
  vulcanAddonFilesMemo = loadSourceAddonGenerated().files
  return vulcanAddonFilesMemo
}
export function vulcanInstallStatus(projectRoot: string): VulcanInstallStatus {
  const files = vulcanAddonFiles()
  const addonRoot = path.join(projectRoot, ADDON_DIR)
  const installed = existsSync(path.join(addonRoot, 'plugin.cfg'))
  let digestMatch = installed && files.length > 0
  if (digestMatch) {
    for (const f of files) {
      const target = path.join(addonRoot, f.path)
      try {
        if (readFileSync(target, 'utf8') !== f.content) {
          digestMatch = false
          break
        }
      } catch {
        digestMatch = false
        break
      }
    }
  }
  const enabledRead = readEnabledPluginsOutcome(projectRoot)
  return {
    installed,
    digestMatch,
    enabled: enabledRead.plugins.includes(PLUGIN_CFG_RES),
    ...(enabledRead.error !== undefined ? { projectReadError: enabledRead.error } : {}),
    bundledFiles: files.length,
  }
}


function projectGodotPath(projectRoot: string): string {
  return path.join(projectRoot, 'project.godot')
}

function readEnabledPluginsOutcome(projectRoot: string): { plugins: string[]; error?: string } {
  let text: string
  try {
    text = readFileSync(projectGodotPath(projectRoot), 'utf8')
  } catch (error) {
    passedOver(error)
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { plugins: [] }
    return { plugins: [], error: error instanceof Error ? error.message : String(error) }
  }
  return { plugins: enabledPluginsFromText(text) }
}

function enabledPluginsFromText(text: string): string[] {
  const m = text.match(/\[editor_plugins\][^[]*?enabled=PackedStringArray\(([^)]*)\)/s)
  if (!m) return []
  return [...m[1]!.matchAll(/"((?:[^"\\]|\\.)*)"/g)].map(x => x[1]!)
}


interface ProjectGodotEdit {
  section: string
  key: string
  previous?: string
  next?: string
  why: string
}

function clip(v: string): string {
  return v.length > RECEIPT_VALUE_CAP ? v.slice(0, RECEIPT_VALUE_CAP - 1) + '…' : v
}

function formatProjectGodotReceipt(edit: ProjectGodotEdit): string {
  const previous = edit.previous === undefined ? '(absent)' : clip(edit.previous)
  const next = edit.next === undefined ? '(removed)' : clip(edit.next)
  return `project.godot [${edit.section}] ${edit.key}: ${previous} → ${next} — ${edit.why}`
}

export interface ChangeRecordRoad {
  before?: (file: string) => Promise<void>
  after?: (file: string, previous: string, next: string) => void
}

const GODOT_MUTATION_ATTEMPTS = 3

type ProjectGodotMutation =
  | { ok: true; edits: ProjectGodotEdit[]; receipts: string[] }
  | { ok: false; conflict: string }

function publishUnderLease(tmp: string, file: string): void {
  writeUnderLease([file], () => renameWithWin32RetrySync(tmp, file))
}

async function mutateProjectGodot(
  projectRoot: string,
  mutate: (text: string) => { text: string; edits: ProjectGodotEdit[] },
  road: ChangeRecordRoad = {},
  publish: (tmp: string, file: string) => void = renameWithWin32RetrySync,
): Promise<ProjectGodotMutation> {
  const file = projectGodotPath(projectRoot)
  for (let attempt = 0; attempt < GODOT_MUTATION_ATTEMPTS; attempt++) {
    let original: string
    try {
      original = readFileSync(file, 'utf8')
    } catch (error) {
      if ((error as NodeJS.ErrnoException | null)?.code !== 'ENOENT') throw error
      original = ''
    }
    const out = mutate(original)
    if (out.text === original) {
      return { ok: true, edits: [], receipts: [] }
    }
    if (road.before) await road.before(file)
    const tmp = `${file}.mercury-tmp-${process.pid}-${attempt}`
    writeFileSync(tmp, out.text)
    let current: string
    try {
      current = readFileSync(file, 'utf8')
    } catch (error) {
      if ((error as NodeJS.ErrnoException | null)?.code !== 'ENOENT') {
        try {
          unlinkSync(tmp)
        } catch (unlinkError) {
          passedOver(unlinkError)
        }
        throw error
      }
      current = ''
    }
    if (current !== original) {
      try {
        unlinkSync(tmp)
      } catch (error) {
        passedOver(error)
      }
      continue
    }
    try {
      publish(tmp, file)
    } catch (error) {
      rmSync(tmp, { force: true })
      throw error
    }
    road.after?.(file, original, out.text)
    return { ok: true, edits: out.edits, receipts: out.edits.map(formatProjectGodotReceipt) }
  }
  return {
    ok: false,
    conflict:
      'project.godot kept changing under concurrent edits (is the editor saving?) — no partial write was made; retry when the editor is idle',
  }
}

function readRuntimeAutoloadEntry(projectRoot: string): string | undefined {
  let text: string
  try {
    text = readFileSync(projectGodotPath(projectRoot), 'utf8')
  } catch (error) {
    if ((error as NodeJS.ErrnoException | null)?.code === 'ENOENT') return undefined
    throw error
  }
  return runtimeAutoloadFromText(text)
}

function runtimeAutoloadFromText(text: string): string | undefined {
  const span = sectionSpan(text, 'autoload')
  if (!span) return undefined
  const m = text.slice(span[0], span[1]).match(new RegExp(`^${RUNTIME_AUTOLOAD}=(.*)$`, 'm'))
  return m ? m[1] : undefined
}

function explainRuntimeAutoloadRow(value: string | undefined, installed: boolean): string {
  if (value === undefined) {
    return installed
      ? `absent — the play-mode bridge cannot attach to play sessions; op:"vulcan_install" writes it`
      : 'absent'
  }
  if (value.includes('uid://')) {
    return `${value} — uid:// spelling written by the Godot editor (add_autoload_singleton stores "*" + path_to_uid once the script has a .uid sidecar; the same ${RUNTIME_AUTOLOAD_SCRIPT}; op:"project_uid_to_path" resolves it)`
  }
  if (value === RUNTIME_AUTOLOAD_ROW_VALUE) {
    return `${value} — the res:// row vulcan_install writes (receipted)`
  }
  return `${value} — an unexpected value; expected ${RUNTIME_AUTOLOAD_ROW_VALUE}`
}

function withRuntimeAutoload(text: string): { text: string; added: boolean } {
  const span = sectionSpan(text, 'autoload')
  const row = `${RUNTIME_AUTOLOAD}=${RUNTIME_AUTOLOAD_ROW_VALUE}`
  if (span) {
    const section = text.slice(span[0], span[1])
    if (new RegExp(`^${RUNTIME_AUTOLOAD}=`, 'm').test(section)) return { text, added: false }
    const kept = section.replace(/\s*$/, '')
    return { text: `${text.slice(0, span[0])}${kept}\n${row}\n${text.slice(span[1])}`, added: true }
  }
  return { text: text.replace(/\s*$/, `\n\n[autoload]\n\n${row}\n`), added: true }
}

function withoutRuntimeAutoload(text: string): { text: string; stripped: boolean } {
  const span = sectionSpan(text, 'autoload')
  if (!span) return { text, stripped: false }
  const section = text.slice(span[0], span[1])
  const lineRe = new RegExp(`^${RUNTIME_AUTOLOAD}=.*\\n?`, 'm')
  if (!lineRe.test(section)) return { text, stripped: false }
  return {
    text: text.slice(0, span[0]) + section.replace(lineRe, '') + text.slice(span[1]),
    stripped: true,
  }
}

function withEnabledPlugins(text: string, plugins: string[]): string {
  const arr = `PackedStringArray(${plugins.map(p => JSON.stringify(p)).join(', ')})`
  if (/\[editor_plugins\][^[]*?enabled=PackedStringArray\([^)]*\)/s.test(text)) {
    return text.replace(
      /(\[editor_plugins\][^[]*?enabled=)PackedStringArray\([^)]*\)/s,
      `$1${arr}`,
    )
  }
  if (/\[editor_plugins\]/.test(text)) {
    return text.replace(/\[editor_plugins\]\s*\n/, `[editor_plugins]\n\nenabled=${arr}\n`)
  }
  return text.replace(/\s*$/, `\n\n[editor_plugins]\n\nenabled=${arr}\n`)
}


const PLUGIN_RELOAD_SCRIPT =
  'func run():\n' +
  '\tEditorInterface.call_deferred("set_plugin_enabled", "mercury_vulcan", false)\n' +
  '\tEditorInterface.call_deferred("set_plugin_enabled", "mercury_vulcan", true)\n' +
  '\treturn "plugin reload scheduled"\n'

const RELOAD_SETTLE_MS = 6_000
const RELOAD_OP_TIMEOUT_MS = 8_000

function serverStartedMs(r: VulcanResult): number | undefined {
  if (!r.ok || typeof r.result !== 'object' || r.result === null) return undefined
  const v = (r.result as { vulcan_server_started_ms?: unknown }).vulcan_server_started_ms
  return typeof v === 'number' ? v : undefined
}

async function reloadPluginOverBridge(projectRoot?: string, selector?: unknown): Promise<string> {
  let client = getVulcanClient(projectRoot, selector)
  const selected = projectRoot ? selectVulcanInstance(projectRoot, selector) : null
  if (!client) return 'plugin reload skipped: no VULCAN client (flag off, or not a project)'
  const startedBefore = serverStartedMs(await client.request('editor_state', undefined, RELOAD_OP_TIMEOUT_MS))
  const asked = await client.request('editor_execute_script', { code: PLUGIN_RELOAD_SCRIPT }, RELOAD_OP_TIMEOUT_MS)
  if (!asked.ok) {
    return `plugin reload refused by the editor: [${asked.error.code}] ${asked.error.message} — disable and re-enable "Mercury VULCAN" under Project > Project Settings > Plugins`
  }
  const t0 = Date.now()
  let dropped = false
  let last: VulcanResult = asked
  while (Date.now() - t0 < RELOAD_SETTLE_MS) {
    if (projectRoot && selected?.ok) {
      const replacement = listVulcanInstances(projectRoot).find(row => row.pid === selected.instance.pid && row.role === selected.instance.role)
      if (replacement) client = getVulcanClient(projectRoot, replacement.id) ?? client
    }
    last = await client.request('editor_state', undefined, RELOAD_OP_TIMEOUT_MS)
    if (!last.ok) {
      dropped = true
      await sleep(Math.max(150, Math.min(client.backoffRemainingMs() + 50, 1_500)))
      continue
    }
    if (serverStartedMs(last) !== startedBefore) {
      return `the running editor reloaded the plugin (bridge back after ${Date.now() - t0}ms; the editor saved project.godot in its own layout on the way — see vulcan_status for the autoload row)`
    }
    await sleep(150)
  }
  return `plugin reload requested; the bridge ${dropped ? 'dropped and is back' : 'never dropped'} but the server start stamp did not change (${last.ok ? 'same server' : `[${last.error.code}] ${last.error.message}`}) — reload it by hand: Project > Project Settings > Plugins`
}


export function vulcanInstallerWrites(projectRoot: string, uninstall: boolean): string[] {
  const legacyToken = path.join(projectRoot, LEGACY_TOKEN_FILE)
  return [`${path.join(projectRoot, ADDON_DIR)}${path.sep}`, projectGodotPath(projectRoot), ...(uninstall && existsSync(legacyToken) ? [legacyToken] : [])]
}

export async function applyVulcanInstall(
  projectRoot: string,
  road: ChangeRecordRoad = {},
  opts: { census?: { ok: boolean; processes: GodotProcess[] }; instance?: unknown } = {},
): Promise<string> {
  const files = vulcanAddonFiles()
  if (files.length === 0) {
    return 'the addon bundle is empty (a dev build before regen-addon ran) — run: node scripts/vulcan/regen-addon.mjs and rebuild'
  }
  assertLeaseAllowsWrite(projectRoot, vulcanInstallerWrites(projectRoot, false))
  const before = vulcanInstallStatus(projectRoot)
  const addonRoot = path.join(projectRoot, ADDON_DIR)
  const written = writeUnderLease([`${addonRoot}${path.sep}`], () => {
    let count = 0
    for (const f of files) {
      const target = path.join(addonRoot, f.path)
      let current: string | undefined
      try {
        current = readFileSync(target, 'utf8')
      } catch {
        current = undefined
      }
      if (current === f.content) continue
      mkdirSync(path.dirname(target), { recursive: true })
      writeFileSync(target, f.content)
      count++
    }
    return count
  })
  const mutated = await mutateProjectGodot(
    projectRoot,
    text => {
      const edits: ProjectGodotEdit[] = []
      let next = text
      const enabled = enabledPluginsFromText(next)
      if (!enabled.includes(PLUGIN_CFG_RES)) {
        const list = [...enabled, PLUGIN_CFG_RES]
        next = withEnabledPlugins(next, list)
        edits.push({
          section: 'editor_plugins',
          key: 'enabled',
          ...(enabled.length > 0 ? { previous: enabled.join(', ') } : {}),
          next: list.join(', '),
          why: 'the editor loads the plugins listed here at startup (or from Project Settings > Plugins)',
        })
      }
      const autoload = withRuntimeAutoload(next)
      if (autoload.added) {
        next = autoload.text
        edits.push({
          section: 'autoload',
          key: RUNTIME_AUTOLOAD,
          next: RUNTIME_AUTOLOAD_ROW_VALUE,
          why: 'the play-mode bridge autoload — the game process reads [autoload] at launch; written here so the editor never has to add it (its own add_autoload_singleton respells the row as uid:// on later boots)',
        })
      }
      return { text: next, edits }
    },
    road,
    publishUnderLease,
  )
  if (!mutated.ok) {
    return `addon files staged under ${ADDON_DIR}/, but project.godot was NOT modified: ${mutated.conflict}`
  }
  const presence = await vulcanEditorPresence(projectRoot, opts.instance, opts.census)
  const lines = [
    `installed ${files.length} addon files under ${ADDON_DIR}/ (bundle ${vulcanAddonDigest().slice(0, 12)}…; ${written} written, ${files.length - written} already current)${
      before.installed ? (before.digestMatch ? ' — already up to date' : ' — refreshed an out-of-date copy') : ''
    }`,
    ...(mutated.receipts.length > 0
      ? mutated.receipts
      : ['project.godot: no change needed (plugin enabled, autoload row present)']),
    'each launched instance writes its own private token and discovery descriptor under .godot/mercury-vulcan',
    `editor: ${presence.words}`,
  ]
  if (presence.state === 'bridge-up') {
    if (!before.digestMatch) lines.push(await reloadPluginOverBridge(projectRoot, opts.instance))
    else lines.push('the running editor already serves the up-to-date addon — nothing to reload')
  } else {
    lines.push(`next: ${presenceNudge(presence, { installed: true, enabled: true })}`)
  }
  return lines.join('\n')
}

export async function applyVulcanUninstall(projectRoot: string, road: ChangeRecordRoad = {}): Promise<string> {
  const addonRoot = path.join(projectRoot, ADDON_DIR)
  const existed = existsSync(addonRoot)
  const writes = vulcanInstallerWrites(projectRoot, true)
  assertLeaseAllowsWrite(projectRoot, writes)
  writeUnderLease([`${addonRoot}${path.sep}`], () => rmSync(addonRoot, { recursive: true, force: true }))
  const mutated = await mutateProjectGodot(
    projectRoot,
    text => {
      const edits: ProjectGodotEdit[] = []
      let next = text
      const enabled = enabledPluginsFromText(next)
      if (enabled.includes(PLUGIN_CFG_RES)) {
        const list = enabled.filter(p => p !== PLUGIN_CFG_RES)
        next = withEnabledPlugins(next, list)
        edits.push({
          section: 'editor_plugins',
          key: 'enabled',
          previous: enabled.join(', '),
          ...(list.length > 0 ? { next: list.join(', ') } : { next: '(empty)' }),
          why: 'the plugin leaves the editor\'s enabled list',
        })
      }
      const row = runtimeAutoloadFromText(next)
      const stripped = withoutRuntimeAutoload(next)
      if (stripped.stripped) {
        next = stripped.text
        edits.push({
          section: 'autoload',
          key: RUNTIME_AUTOLOAD,
          ...(row !== undefined ? { previous: row } : {}),
          why: 'the play-mode bridge autoload would error-log on every editor boot and game launch once its script is gone',
        })
      }
      return { text: next, edits }
    },
    road,
    publishUnderLease,
  )
  for (const legacyToken of writes.slice(2)) writeUnderLease([legacyToken], () => rmSync(legacyToken, { force: true }))
  if (!mutated.ok) {
    return `addon files deleted and token removed, but project.godot was NOT modified: ${mutated.conflict}`
  }
  const head = existed
    ? 'mercury_vulcan removed: addon files deleted, token file removed'
    : 'mercury_vulcan was not installed; token cleaned anyway'
  return [head, ...(mutated.receipts.length > 0 ? mutated.receipts : ['project.godot: no change needed'])].join('\n')
}

export async function describeVulcanStatus(projectRoot: string, selector?: unknown): Promise<string> {
  const s = vulcanInstallStatus(projectRoot)
  const census = await takeCensus()
  const presence = await vulcanEditorPresence(projectRoot, selector, census)
  const port = presence.port
  const client = getVulcanClient(projectRoot, selector)
  const instances = listVulcanInstances(projectRoot)
  const lines = [
    `flag: ${vulcanEnabled() ? 'armed' : 'OFF'}${vulcanLiteMode() ? ' (lite subset)' : ''} · project: ${projectRoot}`,
    `addon: ${s.installed ? `installed${s.digestMatch ? ', up to date' : s.bundledFiles === 0 ? ' (bundle empty — dev build)' : ', out of date — op:"vulcan_install" refreshes it'}` : 'NOT installed (op:"vulcan_install")'} · plugin ${s.enabled ? 'enabled' : 'NOT enabled'}`,
    `instances: ${instances.length} discovered; default editor role: agent-editor; operator-editor requires an explicit selector`,
    ...instances.map(row => `instance ${row.id}: ${row.role} pid ${row.pid} port ${row.port} project ${row.projectRoot}`),
    `editor: ${presence.words}${presence.state === 'bridge-up' ? ` — answering on 127.0.0.1:${port}` : ` — 127.0.0.1:${port} dark`}`,
  ]
  if (presence.state !== 'bridge-up') lines.push(`next: ${presenceNudge(presence, s)}`)
  lines.push(`client: ${client ? client.status() : 'unavailable'}`)
  lines.push(`autoload row [autoload] ${RUNTIME_AUTOLOAD}: ${explainRuntimeAutoloadRow(readRuntimeAutoloadEntry(projectRoot), s.installed)}`)
  const { godotPortabilityReport } = await import('./portabilityHealth.js')
  const port2 = await godotPortabilityReport(projectRoot, { census: census.processes })
  lines.push(
    `godot executable: ${port2.executable.resolved ?? 'NOT FOUND'} (${port2.executable.source}: ${port2.executable.note}; ${port2.executable.probed.length} well-known roots walked)`,
  )
  const processes = describePresenceProcesses(presence)
  lines.push(
    processes.length === 0
      ? `godot processes: none seen${presence.censusOk ? '' : ' (process table unreadable)'}`
      : `godot processes: ${processes.length} — ${processes.slice(0, 4).join(' · ')}${processes.length > 4 ? ' · …' : ''}`,
  )
  const cache = classCacheReport(projectRoot, 5)
  lines.push(
    cache.state === 'fresh'
      ? `class cache: fresh (${cache.classTotal} global classes, ${cache.declaredTotal} class_name scripts)`
      : `class cache: ${cache.state.toUpperCase()} — ${cache.hint}`,
  )
  if (port2.absolutePaths.length > 0) {
    const first = port2.absolutePaths[0]!
    lines.push(`PORTABILITY: ${port2.absolutePaths.length} machine-absolute path(s) in project skills — e.g. ${first.skillFile}:${first.line} ${first.text} (skills are never rewritten; fix them for this machine or make them semantic)`)
  }
  for (const dsc of port2.controlDiscrepancies) {
    lines.push(`CONTROL DRIFT: ${dsc.skillFile} declares [${dsc.declaredNotLive.join(', ')}] not in project.godot [input]; live-but-undeclared: [${dsc.liveNotDeclared.join(', ')}]`)
  }
  if (!s.installed && readRuntimeAutoloadEntry(projectRoot) !== undefined) {
    lines.push(`DANGLING AUTOLOAD: project.godot still names ${RUNTIME_AUTOLOAD} with the addon gone — op:"vulcan_uninstall" strips it`)
  }
  return lines.join('\n')
}

export async function vulcanEditorPresence(projectRoot: string, selector?: unknown, census?: { ok: boolean; processes: GodotProcess[] }): Promise<GodotEditorPresence> {
  const seen = census ?? await takeCensus()
  const selected = selectVulcanInstance(projectRoot, selector)
  if (!selected.ok || !selected.instance.role.endsWith('-editor')) return derivePresence(0, false, seen, projectRoot)
  const client = getVulcanClient(projectRoot, selected.instance.id)
  const result = client ? await client.request('ping', undefined, 1000) : null
  const presence = derivePresence(selected.instance.port, result?.ok === true, seen, projectRoot)
  presence.words += `; instance ${selected.instance.id} (${selected.instance.role})`
  return presence
}

function preflightVulcanWorkerFiles(projectRoot: string, files: string[]): string[] {
  const root = path.resolve(projectRoot)
  const rootStat = lstatSync(root)
  if (rootStat.isSymbolicLink() || !rootStat.isDirectory()) throw new Error('worker tree must be a directory, not a symbolic link')
  const canonicalRoot = realpathSync(root)
  return files.map(file => {
    const target = path.resolve(root, file)
    const relative = path.relative(root, target)
    if (!relative || relative === '..' || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) throw new Error('worker write must stay inside the frozen tree')
    const parts = relative.split(path.sep)
    let current = root
    for (let i = 0; i < parts.length; i++) {
      current = path.join(current, parts[i]!)
      let stat
      try { stat = lstatSync(current) }
      catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') break
        throw error
      }
      if (stat.isSymbolicLink()) throw new Error(`worker write refuses a symbolic link: ${relative}`)
      if (i < parts.length - 1 ? !stat.isDirectory() : !stat.isFile()) throw new Error(`worker write has an invalid destination: ${relative}`)
      const canonicalRelative = path.relative(canonicalRoot, realpathSync(current))
      if (canonicalRelative === '..' || canonicalRelative.startsWith(`..${path.sep}`) || path.isAbsolute(canonicalRelative)) throw new Error('worker write must stay inside the frozen tree')
    }
    return target
  })
}

export async function installVulcanWorkerAddon(projectRoot: string): Promise<void> {
  const files = vulcanAddonFiles()
  if (files.length === 0) throw new Error('the bundled Godot addon is empty')
  const targets = preflightVulcanWorkerFiles(projectRoot, [
    ...files.map(file => path.join(ADDON_DIR, file.path)),
    'project.godot',
    ...Array.from({ length: GODOT_MUTATION_ATTEMPTS }, (_, attempt) => `project.godot.mercury-tmp-${process.pid}-${attempt}`),
  ])
  for (const [index, file] of files.entries()) {
    const target = targets[index]!
    mkdirSync(path.dirname(target), { recursive: true })
    writeFileSync(target, file.content)
  }
  const result = await mutateProjectGodot(projectRoot, text => {
    const plugins = enabledPluginsFromText(text)
    const enabled = plugins.includes(PLUGIN_CFG_RES) ? text : withEnabledPlugins(text, [...plugins, PLUGIN_CFG_RES])
    return { text: withRuntimeAutoload(enabled).text, edits: [] }
  })
  if (!result.ok) throw new Error(result.conflict)
}

export function injectVulcanWorkerScript(projectRoot: string, resScript: string): boolean {
  if (!resScript.startsWith('res://') || resScript.split('/').includes('..')) throw new Error('worker script must be a project-relative resource')
  const file = preflightVulcanWorkerFiles(projectRoot, [resScript.slice(6)])[0]!
  const source = readFileSync(file, 'utf8')
  const marker = 'root.has_node("MercuryVulcanRuntimeBridge")'
  if (source.includes(marker)) return true
  if (!/^extends[ \t]+SceneTree[ \t]*(?:#[^\r\n]*)?\r?$/m.test(source)) return false
  const declarations = [...source.matchAll(/\bfunc\s+_initialize\b/g)]
  const entry = /^func[ \t]+_initialize[ \t]*\([ \t]*\)[ \t]*(?:->[ \t]*void[ \t]*)?:[ \t]*(?:#[^\r\n]*)?\r?\n/m.exec(source)
  if (declarations.length > 1 || (declarations.length > 0 && !entry)) return false
  const at = entry ? entry.index + entry[0].length : source.length
  const indent = entry ? /^([ \t]+)(?=[^ \t\r\n#])/m.exec(source.slice(at))?.[1] ?? '\t' : '\t'
  const newline = source.includes('\r\n') ? '\r\n' : '\n'
  const body = [
    `${indent}if not ${marker}:`,
    `${indent}${indent}var mercury_runtime_bridge = load("${RUNTIME_AUTOLOAD_SCRIPT}").new()`,
    `${indent}${indent}mercury_runtime_bridge.name = "MercuryVulcanRuntimeBridge"`,
    `${indent}${indent}root.add_child(mercury_runtime_bridge)`,
    '',
  ].join(newline)
  const injected = entry ? source.slice(0, at) + body + source.slice(at) : source + `${newline}${newline}func _initialize() -> void:${newline}` + body
  writeFileSync(file, injected)
  return true
}
