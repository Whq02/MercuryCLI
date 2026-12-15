import { getInitializationStatus, getLspServerManager, reinitializeLspServerManager, waitForInitialization } from '../../integrations/lsp/serverManagerLifecycle.js'
import type { LSPStopResult } from '../../integrations/lsp/LSPClient.js'
import { formatSecondsShort } from '../../platform/text/format.js'
import type { LocalCommandCall } from '../catalogue/command.js'

const USAGE = 'Usage: `/lsp status` lists the language servers of this workspace · `/lsp restart [<server>]` restarts one of them, or all of them.'

function notRunning(failure: Error | undefined): string {
  if (failure !== undefined) return `The language servers did not start: ${failure.message}`
  if (getInitializationStatus().status === 'pending') return 'The language servers are still starting — ask again in a moment.'
  return 'The language servers are not running in this session.'
}

function stopWords(stop: LSPStopResult): string {
  if (stop.outcome === 'killed') return `killed after ${formatSecondsShort(stop.elapsedMs, { space: true })}`
  return stop.exitCode === 0 ? 'exited cleanly' : stop.exitCode !== null ? `exited with code ${stop.exitCode}` : 'stopped'
}

export const call: LocalCommandCall = async args => {
  const [verb = '', target = '', ...rest] = args.trim().split(/\s+/).filter(Boolean)
  if (verb === '' || rest.length > 0 || (verb !== 'status' && verb !== 'restart') || (verb === 'status' && target !== '')) {
    return { type: 'text', value: verb === '' ? USAGE : `\`/lsp ${args.trim()}\` is not a verb here. ${USAGE}` }
  }
  const { NO_LSP_SERVERS_CONFIGURED, serverStatusLines } = await import('../../tools/lsp/mercuryOps.js')
  const failure = await waitForInitialization()
  const manager = failure === undefined ? getLspServerManager() : undefined
  if (verb === 'status') {
    if (manager === undefined) return { type: 'text', value: notRunning(failure) }
    const lines = serverStatusLines(manager)
    return { type: 'text', value: lines.length === 0 ? NO_LSP_SERVERS_CONFIGURED : lines.join('\n') }
  }
  if (manager === undefined || getInitializationStatus().status === 'not-started') return { type: 'text', value: notRunning(failure) }
  if (target === '') {
    const { stopped, failure: restartFailure } = await reinitializeLspServerManager()
    const settled = restartFailure ?? await waitForInitialization()
    const fresh = settled === undefined ? getLspServerManager() : undefined
    if (fresh === undefined) return { type: 'text', value: notRunning(settled) }
    const outcomes = stopped?.flatMap(({ serverName, stop }) => stop ? [`${serverName} ${stopWords(stop)}`] : []) ?? []
    if (outcomes.length > 0) return { type: 'text', value: `Language services restarted — ${outcomes.join('; ')}. Servers start on the next request.` }
    const names = [...fresh.getAllServers().keys()]
    const roster = names.length === 0 ? NO_LSP_SERVERS_CONFIGURED : `${names.length} configured — ${names.join(', ')} — each starts on the first file it claims.`
    return { type: 'text', value: `Restarted the language servers of this workspace: ${roster}` }
  }
  const server = manager.getAllServers().get(target)
  if (server === undefined) {
    const names = [...manager.getAllServers().keys()]
    return { type: 'text', value: `No language server named \`${target}\` in this workspace — ${names.length === 0 ? 'none is configured.' : `the roster: ${names.join(', ')}.`}` }
  }
  try {
    const stopped = await server.restart()
    if (stopped) return { type: 'text', value: `Restarted ${server.name} — ${stopWords(stopped)}; ${server.state}.` }
    return { type: 'text', value: `Restarted ${server.name} — ${server.state} (gen ${server.generation}, restarts ${server.restartCount}).` }
  } catch (err) {
    return { type: 'text', value: `${server.name} did not come back: ${err instanceof Error ? err.message : String(err)} — now ${server.state}; \`/lsp status\` shows the roster.` }
  }
}
