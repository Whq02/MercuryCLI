import type { ConnectedMCPServer, ScopedMcpServerConfig, MCPServerConnection, ServerResource } from '../../../integrations/mcp-shapes/mcpServerRecords.js'
import type { Command } from '../../../commands/catalogue/command.js'
import { getMcpConfigByName, getMercuryMcpConfigs, filterMcpServersByPolicy } from '../../../integrations/mcp/serverConfigs.js'
import { fetchToolsForClient, fetchCommandsForClient, fetchResourcesForClient, onMcpListChanged, reconnectMcpServerImpl, clearServerCache, supplementaryToolsForMcpClient, pruneStaleMcpResourceTools } from '../../../integrations/mcp/client.js'
import { getMcpPrefix } from '../../../integrations/mcp-shapes/mcpToolNames.js'
import { requestDeliberateToolChange } from '../../../models/roads/lawfulPrefixChange.js'
import { processMainOwner } from '../../../engine/run-owner/resolveOwner.js'
import { dynamicMcpConfigSnapshot, isStrictMcpConfigSeed } from '../../../integrations/mcp/dynamicMcpSeed.js'
import { watchLiveMcpConfig } from '../../../integrations/mcp/liveConfig.js'
import { mcpConfigAsWritten } from '../../../integrations/mcp/utils.js'
import { randomUUID } from 'node:crypto'
import { dropMcpServerFromAppState } from '../../../integrations/mcp/kitDial.js'
import { isMcpCatalogueMember } from '../../../integrations/mcp/membership.js'
import type { BootMade, BootStep, RunnerPorts } from '../runnerPorts.js'
import { passedOver } from '../../../platform/errors/passedOver.js'
import { sleep } from '../../../platform/async/sleep.js'

const LIST_CHANGED_KINDS = ['tools', 'prompts', 'resources'] as const
const LIST_READ_FLOOR_MS = 1000
type ListChangedKind = (typeof LIST_CHANGED_KINDS)[number]

function serverCommandsIn(commands: Command[], prefix: string, fresh: Command[]): Command[] {
  return [...commands.filter(existing => !existing.name.startsWith(prefix)), ...fresh]
}

function serverResourcesIn(resources: Record<string, ServerResource[]> | undefined, serverName: string, fresh: ServerResource[]): Record<string, ServerResource[]> {
  return {
    ...Object.fromEntries(Object.entries(resources ?? {}).filter(([key]) => key !== serverName)),
    ...(fresh.length > 0 ? { [serverName]: fresh } : {}),
  }
}

async function applyMcpClientLists(
  serverName: string,
  client: MCPServerConnection,
  setAppState: RunnerPorts['setAppState'],
  reason?: string,
): Promise<void> {
  const [tools, commandsForServer, resources] = await Promise.all([
    fetchToolsForClient(client),
    fetchCommandsForClient(client),
    fetchResourcesForClient(client),
  ])
  const allTools = [...tools, ...supplementaryToolsForMcpClient(client)]
  const prefix = getMcpPrefix(serverName)
  if (reason !== undefined || allTools.length > 0) {
    requestDeliberateToolChange(
      String(processMainOwner()),
      allTools,
      reason ?? `the MCP server ${serverName} joined or reconnected`,
    )
  }
  setAppState(previous => {
    const nextClients = previous.mcp.clients.some(existing => existing.name === serverName)
      ? previous.mcp.clients.map(existing =>
          existing.name === serverName ? client : existing,
        )
      : [...previous.mcp.clients, client]
    const seenTools = new Set<string>()
    const nextTools = pruneStaleMcpResourceTools(
      nextClients,
      [
        ...previous.mcp.tools.filter(tool => !tool.name.startsWith(prefix)),
        ...allTools,
      ].filter(tool => {
        if (seenTools.has(tool.name)) return false
        seenTools.add(tool.name)
        return true
      }),
    )
    return {
      ...previous,
      mcp: {
        ...previous.mcp,
        clients: nextClients,
        tools: nextTools,
        commands: serverCommandsIn(previous.mcp.commands, prefix, commandsForServer),
        resources: serverResourcesIn(previous.mcp.resources, serverName, resources),
      },
    }
  })
}

export function registerMcpListChanged(
  client: ConnectedMCPServer,
  ports: Pick<RunnerPorts, 'getAppState' | 'setAppState' | 'serializeMcpChange' | 'live'>,
): void {
  const queued = new Set<ListChangedKind>()
  const lastRead = new Map<ListChangedKind, Promise<void>>()
  const endedAt = new Map<ListChangedKind, number>()
  const read = async (kind: ListChangedKind): Promise<void> => {
    const current = ports.getAppState().mcp.clients.find(row => row.name === client.name)
    if (current?.type !== 'connected' || current.client !== client.client) return
    if (kind === 'tools') {
      fetchToolsForClient.cache.delete(client.name)
      await applyMcpClientLists(client.name, client, ports.setAppState, `the MCP server ${client.name} changed its tools`)
    } else if (kind === 'prompts') {
      fetchCommandsForClient.cache.delete(client.name)
      const commands = await fetchCommandsForClient(client)
      ports.setAppState(previous => ({ ...previous, mcp: { ...previous.mcp, commands: serverCommandsIn(previous.mcp.commands, getMcpPrefix(client.name), commands) } }))
    } else {
      fetchResourcesForClient.cache.delete(client.name)
      const resources = await fetchResourcesForClient(client)
      ports.setAppState(previous => ({ ...previous, mcp: { ...previous.mcp, resources: serverResourcesIn(previous.mcp.resources, client.name, resources) } }))
    }
  }
  const floor = (kind: ListChangedKind): Promise<void> | undefined => {
    const wait = (endedAt.get(kind) ?? Number.NEGATIVE_INFINITY) + LIST_READ_FLOOR_MS - Date.now()
    return wait > 0 ? sleep(wait, undefined, { unref: true }) : undefined
  }
  const refresh = (kind: ListChangedKind) => (): void => {
    if (queued.has(kind)) return
    queued.add(kind)
    const applied = (lastRead.get(kind) ?? Promise.resolve())
      .then(() => floor(kind))
      .then(() =>
        ports.serializeMcpChange(async () => {
          queued.delete(kind)
          try {
            await read(kind)
          } finally {
            endedAt.set(kind, Date.now())
          }
        }),
      )
      .catch(passedOver)
    lastRead.set(kind, applied)
    if (kind === 'tools') ports.live.toolListRefresh = applied
  }
  for (const kind of LIST_CHANGED_KINDS) {
    onMcpListChanged(client.client, kind, refresh(kind))
  }
}

function run(ports: RunnerPorts): BootMade<'resolveServerConfigFromAllSources' | 'applyReconnectedClient' | 'mcpSignIns' | 'permittedMcpConfig' | 'reconnectLiveMcp' | 'liveMcp'> {
  const { asks, elicitationRegistered, getAppState, isConcourseWorker, live, registerCleanup, registerPerTurnHandlers, serializeMcpChange, setAppState } = ports
  const resolveServerConfigFromAllSources = (
    serverName: string,
  ): ScopedMcpServerConfig | null => {
    const configured = getMcpConfigByName(serverName)
    if (configured) return configured
    const fromClients = getAppState().mcp.clients.find(client => client.name === serverName)
    return fromClients?.config ?? null
  }

  const applyReconnectedClient = (serverName: string, client: MCPServerConnection): Promise<void> =>
    applyMcpClientLists(serverName, client, setAppState)
  const mcpSignIns = new Map<string, { controller: AbortController; authorizationUrl?: string }>()
  const permittedMcpConfig = async (name: string): Promise<ScopedMcpServerConfig | null> => {
    const dynamic = dynamicMcpConfigSnapshot() ?? {}
    const resolved = isStrictMcpConfigSeed() ? { servers: {} } : await getMercuryMcpConfigs(dynamic)
    const { allowed } = filterMcpServersByPolicy({ ...resolved.servers, ...dynamic })
    return allowed[name] ?? null
  }
  const reconnectLiveMcp = async (name: string, config: ScopedMcpServerConfig): Promise<MCPServerConnection> => {
    const result = await reconnectMcpServerImpl(name, config)
    elicitationRegistered.delete(name)
    await applyReconnectedClient(name, result.client)
    registerPerTurnHandlers([result.client])
    return result.client
  }
  const liveMcp = watchLiveMcpConfig({
    hosted: isConcourseWorker,
    initial: Object.fromEntries(getAppState().mcp.clients.filter(client => ['user', 'local', 'project', 'enterprise'].includes(client.config.scope) || client.config.extensionSource !== undefined).map(client => [client.name, client.config])),
    ready: () => !live.awaitingSessionClaim && live.mcpInitialized,
    approve: async (name, config) => {
      const written = mcpConfigAsWritten(config)
      const target = written.url ?? written.command
      const key = `mcp-project-${randomUUID()}`
      const result = await asks.askPermission({
        kind: 'tool', tool_use_id: key, tool_name: 'MCP', title: `Trust new project MCP server ${name}`,
        input: { server: name, target, scope: 'project' },
        reason: 'MCP servers may execute code or access external systems. Use this project server?',
      }, { key })
      return result.outcome === 'allow' ? 'allow' : result.unanswered === true ? 'unanswered' : 'deny'
    },
    reconcile: (next, previous) => serializeMcpChange(async () => {
      for (const row of getAppState().mcp.clients) {
        const configuredScope = ['user', 'local', 'project', 'enterprise'].includes(row.config.scope) || row.name in previous
        if (!configuredScope || row.name in next) continue
        mcpSignIns.get(row.name)?.controller.abort()
        await clearServerCache(row.name, row.config).catch(passedOver)
        elicitationRegistered.delete(row.name)
        setAppState(state => {
          const pruned = dropMcpServerFromAppState(state, row.name, row.config)
          return { ...pruned, mcp: { ...pruned.mcp, clients: pruned.mcp.clients.filter(client => client.name !== row.name) } }
        })
      }
      for (const [name, config] of Object.entries(next)) {
        if (!isMcpCatalogueMember(name)) continue
        const row = getAppState().mcp.clients.find(client => client.name === name)
        if (row && JSON.stringify(row.config) === JSON.stringify(config)) continue
        await reconnectLiveMcp(name, config)
      }
      registerPerTurnHandlers(getAppState().mcp.clients)
    }),
  })
  registerPerTurnHandlers(getAppState().mcp.clients)
  registerCleanup(async () => {
    liveMcp.stop()
    for (const flow of mcpSignIns.values()) flow.controller.abort()
  })
  return { resolveServerConfigFromAllSources, applyReconnectedClient, mcpSignIns, permittedMcpConfig, reconnectLiveMcp, liveMcp }
}

export const watchLiveMcp: BootStep<'resolveServerConfigFromAllSources' | 'applyReconnectedClient' | 'mcpSignIns' | 'permittedMcpConfig' | 'reconnectLiveMcp' | 'liveMcp'> = { name: 'watchLiveMcp', makes: ['resolveServerConfigFromAllSources', 'applyReconnectedClient', 'mcpSignIns', 'permittedMcpConfig', 'reconnectLiveMcp', 'liveMcp'], run }
