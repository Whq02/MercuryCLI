import { clearAgentDefinitionsCache } from '../../tools/crewmate/loadAgentsDir.js'
import { clearCommandMemoizationCaches } from '../../commands/catalogue/commands.js'
import { reinitializeLspServerManager } from '../lsp/serverManagerLifecycle.js'
import { invalidateKeybindingsCache } from '../../screen/keys/loadUserBindings.js'
import { logForDebugging } from '../../platform/logs/debugLog.js'
import { sameMembers } from '../../platform/primitives/array.js'
import { computeActiveSet, hasActiveSet, publishActiveSet, type ActiveSet } from './active.js'
import { settleFirstLoad } from './install.js'
import { clearExtensionAgentCache } from './load/agents.js'
import { clearExtensionCommandCaches, getExtensionCommands, getExtensionSkills } from './load/commands.js'
import { loadExtensionHooks } from './load/hooks.js'
import { clearExtensionLspServerCache, getExtensionLspServers } from './load/language.js'
import { clearExtensionMcpServerCache, loadExtensionMcpServers } from './load/servers.js'
import { activeEntries, setActiveSnapshot, type ActiveSnapshot } from './roster.js'

type ReloadCounts = {
  on: number
  partial: number
  broken: number
  off: number
  skills: number
  commands: number
  agents: number
  hooks: number
  servers: number
  language: number
  keybindings: number
}

export type ReloadResult = { set: ActiveSet; counts: ReloadCounts; line: string; warnings?: readonly string[] }

function reloadLine(counts: ReloadCounts): string {
  const parts = [
    `${counts.on} on`,
    `${counts.partial} partial`,
    `${counts.broken} broken`,
    `${counts.skills} skill${counts.skills === 1 ? '' : 's'}`,
    `${counts.agents} agent${counts.agents === 1 ? '' : 's'}`,
    `${counts.hooks} hook${counts.hooks === 1 ? '' : 's'}`,
    `${counts.servers} server${counts.servers === 1 ? '' : 's'}`,
  ]
  return `extensions: ${parts.join(' · ')}`
}

type ReloadOptions = { cwd?: string; set?: ActiveSet; onServersChanged?: () => void }

let reloading: Promise<ReloadResult> | null = null
let trailing: { result: Promise<ReloadResult>; asked: ReloadOptions[] } | null = null

function languageServerEntries(): string[] {
  return Object.entries(getExtensionLspServers()).map(entry => JSON.stringify(entry))
}

function reloadAfter(running: Promise<ReloadResult>, options: ReloadOptions): Promise<ReloadResult> {
  if (trailing === null) {
    const asked: ReloadOptions[] = []
    const run = (): Promise<ReloadResult> => {
      trailing = null
      const latest = asked[asked.length - 1]!
      return reloadExtensions({
        cwd: latest.cwd,
        set: latest.set,
        onServersChanged: () => {
          for (const each of asked) each.onServersChanged?.()
        },
      })
    }
    trailing = { result: running.then(run, run), asked }
  }
  trailing.asked.push(options)
  return trailing.result
}

export async function reloadExtensions(options: ReloadOptions = {}): Promise<ReloadResult> {
  if (reloading) return reloadAfter(reloading, options)
  reloading = (async () => {
    const set = options.set ?? computeActiveSet({ cwd: options.cwd })
    const languageBefore = hasActiveSet() ? languageServerEntries() : null
    publishActiveSet(set)
    clearExtensionCommandCaches()
    clearCommandMemoizationCaches()
    const skills = getExtensionSkills()
    const commands = getExtensionCommands()
    clearExtensionAgentCache()
    clearAgentDefinitionsCache()
    const hooks = loadExtensionHooks()
    clearExtensionMcpServerCache()
    const { servers, warnings } = loadExtensionMcpServers()
    options.onServersChanged?.()
    clearExtensionLspServerCache()
    const language = getExtensionLspServers()
    if (languageBefore === null || !sameMembers(languageServerEntries(), languageBefore)) void reinitializeLspServerManager()
    invalidateKeybindingsCache()
    const snapshot: ActiveSnapshot = new Map()
    for (const entry of activeEntries(set.roster.entries)) snapshot.set(entry.id, { version: entry.version, contributionsHash: entry.contributionsHash ?? '' })
    setActiveSnapshot(snapshot)
    for (const entry of set.roster.entries) {
      if (entry.record?.pendingFirstLoad && entry.home === 'installed') {
        const health = set.healthById.get(entry.id)
        settleFirstLoad(entry.id, health?.outcome === 'broken')
      }
    }
    let on = 0
    let partial = 0
    let broken = 0
    let off = 0
    let keybindings = 0
    for (const [, health] of set.healthById) {
      if (health === null) off++
      else if (health.outcome === 'loads') on++
      else if (health.outcome === 'partial') partial++
      else broken++
    }
    for (const ext of set.active) {
      keybindings += ext.switches.keybindings ? ext.resolution.keybindings.filter(k => !k.taken).length : 0
    }
    const agents = (await import('./load/agents.js')).getExtensionAgents().length
    const counts: ReloadCounts = {
      on,
      partial,
      broken,
      off,
      skills: skills.length,
      commands: commands.length,
      agents,
      hooks: hooks.hookCount,
      servers: Object.keys(servers).length,
      language: Object.keys(language).length,
      keybindings,
    }
    const baseLine = reloadLine(counts)
    const line = warnings.length > 0 ? `${baseLine} · ${warnings.join(' · ')}` : baseLine
    logForDebugging(line)
    return warnings.length > 0 ? { set, counts, line, warnings } : { set, counts, line }
  })().finally(() => {
    reloading = null
  })
  return reloading
}

export async function bootExtensions(options: { cwd?: string } = {}): Promise<ReloadResult> {
  return reloadExtensions(options)
}
