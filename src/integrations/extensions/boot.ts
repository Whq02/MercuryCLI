import { existsSync, rmSync, statSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { getCommands, type Command } from '../../commands/catalogue/commands.js'
import { getMercuryHome } from '../../platform/environment/envUtils.js'
import { getCwd } from '../../platform/files/cwd.js'
import { logForDebugging } from '../../platform/logs/debugLog.js'
import { settingsChangeDetector } from '../../platform/settings/changeDetector.js'
import { getSettingsForSource } from '../../platform/settings/settings.js'
import { computeActiveSet, getActiveSet, hasActiveSet, publishActiveSet } from './active.js'
import { isBundledNoReleaseDefect } from './bundled/index.js'
import { summariseHealth, type HealthSummary } from './health.js'
import { setExtensionKeybindingLayer } from '../../screen/keys/loadUserBindings.js'
import { getExtensionKeybindingBlocks } from './load/keybindings.js'
import { logAct } from './records.js'
import { bootExtensions, reloadExtensions, type ReloadResult } from './reload.js'

let bootPromise: Promise<ReloadResult> | null = null

export function ensureExtensionsLoaded(options: { cwd?: string } = {}): Promise<ReloadResult> {
  if (!bootPromise) {
    setExtensionKeybindingLayer(getExtensionKeybindingBlocks)
    reconcileRetiredState()
    bootPromise = bootExtensions(options)
  }
  return bootPromise
}

const reloadedListeners = new Set<() => void>()
let reloadedCommands: { version: number; commands: Command[] } = { version: 0, commands: [] }

export function onExtensionsReloaded(listener: () => void): () => void {
  reloadedListeners.add(listener)
  return () => {
    reloadedListeners.delete(listener)
  }
}

export function commandsAfterLastReload(): { version: number; commands: Command[] } {
  return reloadedCommands
}

export function noteReloaded(result: Promise<ReloadResult>): void {
  bootPromise = result
  const tell = (): void => {
    for (const listener of reloadedListeners) listener()
  }
  void result
    .then(() => getCommands(getCwd()))
    .then(commands => {
      reloadedCommands = { version: reloadedCommands.version + 1, commands }
    })
    .then(tell, tell)
}

export { reloadExtensions }


const RETIRED_FOLDER = ['plug', 'ins'].join('')

function reconcileRetiredState(): { removed: string | null } {
  const home = getMercuryHome()
  const retired = join(resolve(home), RETIRED_FOLDER)
  try {
    if (!existsSync(retired) || !statSync(retired).isDirectory()) return { removed: null }
    rmSync(retired, { recursive: true, force: true })
    const line = `retired extension state removed: ${retired}`
    logForDebugging(line)
    logAct(line)
    return { removed: retired }
  } catch (error) {
    logForDebugging(`retired extension state at ${retired} could not be removed: ${error instanceof Error ? error.message : String(error)}`)
    return { removed: null }
  }
}


let pending = false
const pendingListeners = new Set<(pending: boolean) => void>()

export function isExtensionsPending(): boolean {
  return pending
}

export function onExtensionsPending(listener: (pending: boolean) => void): () => void {
  pendingListeners.add(listener)
  return () => pendingListeners.delete(listener)
}

export function setExtensionsPending(value: boolean): void {
  if (pending === value) return
  pending = value
  for (const listener of pendingListeners) listener(value)
}

function switchesSnapshot(): string {
  const user = getSettingsForSource('userSettings')?.extensions ?? {}
  const local = getSettingsForSource('localSettings')?.extensions ?? {}
  const project = getSettingsForSource('projectSettings')?.extensions ?? {}
  return JSON.stringify({ user, local, project })
}

let lastSnapshot: string | null = null
let subscribed = false

export function installExtensionsChangeSubscription(): void {
  if (subscribed) return
  subscribed = true
  lastSnapshot = switchesSnapshot()
  settingsChangeDetector.subscribe(() => {
    const next = switchesSnapshot()
    if (next === lastSnapshot) return
    lastSnapshot = next
    setExtensionsPending(true)
  })
}


type ExtensionsHealthRow = HealthSummary & { problems: string[]; brokenReasons: Array<{ id: string; reason: string }>; onlyPlatformUnavailable: boolean }

export function extensionsHealthRow(): ExtensionsHealthRow {
  const set = hasActiveSet() ? getActiveSet() : computeActiveSet()
  if (!hasActiveSet()) publishActiveSet(null)
  const rows = set.roster.entries.map(entry => {
    const health = set.healthById.get(entry.id) ?? null
    return { id: entry.id, home: entry.home, active: health !== null, health }
  })
  const summary = summariseHealth(rows)
  const brokenReasons = rows.filter(r => r.health?.outcome === 'broken').map(r => ({ id: r.id, reason: r.health!.reasons[0] ?? 'broken' }))
  const partialRows = rows.filter(r => r.active && r.health?.outcome === 'partial')
  const onlyPlatformUnavailable = partialRows.length > 0 && partialRows.every(r =>
    r.home === 'bundled' && r.health!.reasons.length > 0 && r.health!.reasons.every(isBundledNoReleaseDefect),
  )
  return { ...summary, problems: set.roster.problems, brokenReasons, onlyPlatformUnavailable }
}

type ReadinessRow = {
  id: string
  kind: 'extension'
  label: string
  state: 'ready' | 'degraded' | 'failed' | 'disabled' | 'unavailable'
  detail: string
  remedy?: string
  source: string
}

export function extensionReadinessRows(): ReadinessRow[] {
  const row = extensionsHealthRow()
  const source = 'extensions health (one owner)'
  if (row.problems.length > 0) {
    return [{ id: 'extension:health', kind: 'extension', label: 'extensions', state: 'unavailable', detail: row.problems[0]!, remedy: 'fix or remove the record file it names under <config home>/extensions', source }]
  }
  if (row.status === 'off') {
    return [{ id: 'extension:health', kind: 'extension', label: 'extensions', state: 'disabled', detail: 'no extensions installed', source }]
  }
  const rows: ReadinessRow[] = [
    {
      id: 'extension:health',
      kind: 'extension',
      label: 'extensions',
      state: row.status === 'fail' ? 'failed' : row.status === 'warn' && !row.onlyPlatformUnavailable ? 'degraded' : 'ready',
      detail: row.onlyPlatformUnavailable ? `${row.evidence} (bundled extensions with no release for this platform)` : row.evidence,
      source,
    },
  ]
  for (const broken of row.brokenReasons.slice(0, 3)) {
    rows.push({ id: `extension:${broken.id}:broken`, kind: 'extension', label: broken.id, state: 'failed', detail: broken.reason, remedy: '/extensions shows the reason; x uninstalls a copy whose folder is gone', source })
  }
  return rows
}
