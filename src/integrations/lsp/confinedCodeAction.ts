import { mkdtemp, realpath, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { withDeadline } from '../../platform/async/deadline.js'
import type { GoSnapshot } from './goSnapshot.js'
import { classifyBwrapStartFailure, startOnSnapshot, startReadOnly } from './readOnlyLspLaunch.js'
import { createLSPClient, type LSPClient } from './LSPClient.js'
import type { LSPServerInstance } from './LSPServerInstance.js'
import { buildInitializeParams } from './server-instance/initializeParams.js'
import { MERCURY_PYRIGHT_SERVER_NAME, pyrightWorkspaceConfiguration } from './pyrightLane.js'
import type { WorkspaceEditLike } from './workspaceEditApply.js'

type EditReply = { applied: boolean; failureReason?: string }
type Command = { command: string; arguments?: unknown[] }
type Connection = {
  capabilities: LSPClient['capabilities']
  request<R>(method: string, params: unknown): Promise<R>
  notify(method: string, params: unknown): Promise<void>
  capture(command: Command): Promise<WorkspaceEditLike>
}

export function withConfinedCodeAction<T>(server: LSPServerInstance, cwd: string, signal: AbortSignal | undefined, run: (connection: Connection) => Promise<T>): Promise<T> {
  const root = server.config.workspaceFolder ?? cwd
  return commandSession(server, root, (client, cache) => startReadOnly(client, server, root, cache), server.config.initializationOptions, server.name === 'catalogue:gopls' ? 'index' : 'none', server.config.requestTimeout ?? 30_000, signal, run)
}

export function withSnapshotCommand<T>(server: LSPServerInstance, snapshot: GoSnapshot, signal: AbortSignal | undefined, run: (connection: Connection) => Promise<T>): Promise<T> {
  const options = server.config.initializationOptions
  return commandSession(server, snapshot.root, client => startOnSnapshot(client, server, snapshot), { ...(typeof options === 'object' ? options : {}), pullDiagnostics: true }, 'snapshot', server.config.requestTimeout ?? 120_000, signal, run)
}

async function commandSession<T>(server: LSPServerInstance, root: string, start: (client: LSPClient, cache?: string) => Promise<void>, initializationOptions: unknown, folder: 'none' | 'index' | 'snapshot', budget: number, signal: AbortSignal | undefined, run: (connection: Connection) => Promise<T>): Promise<T> {
  const client = createLSPClient(`${server.name}:code-action`)
  const reason = 'Captured for transactional preview'
  let capture: { count: number; edit?: WorkspaceEditLike } | undefined
  client.onRequest<{ edit: WorkspaceEditLike }, EditReply>('workspace/applyEdit', params => {
    if (!capture) return { applied: false, failureReason: 'No selected command is awaiting an edit' }
    if (++capture.count === 1) capture.edit = params?.edit
    return { applied: false, failureReason: reason }
  })
  client.onRequest<{ items: Array<{ section?: string }> }, unknown[]>('workspace/configuration', ({ items }) => items.map(item => server.name === MERCURY_PYRIGHT_SERVER_NAME ? pyrightWorkspaceConfiguration(item.section) : null))
  const within = <R>(work: Promise<R>, method: string, ms: number) => withDeadline(work, ms, () => { throw new Error(`confined ${method} timed out after ${ms} ms`) }, { signal })
  const request = <R>(method: string, params: unknown) => within(client.sendRequest<R>(method, params), method, budget)
  const cache = folder === 'index' ? await mkdtemp(join(tmpdir(), 'gopls-index-')) : undefined
  try {
    signal?.throwIfAborted()
    await start(client, cache ? await realpath(cache) : undefined)
    const initialization = buildInitializeParams(root, initializationOptions)
    initialization.capabilities.workspace = { ...initialization.capabilities.workspace, applyEdit: true, workspaceEdit: { documentChanges: true, resourceOperations: ['create'] } }
    try {
      await within(client.initialize(initialization), 'server initialization', server.config.startupTimeout ?? 10_000)
    } catch (error) {
      const bwrapRefusal = process.platform === 'linux' ? classifyBwrapStartFailure(error instanceof Error ? error.message : String(error)) : null
      if (bwrapRefusal) throw bwrapRefusal
      throw error
    }
    return await run({ capabilities: client.capabilities, request, notify: client.sendNotification.bind(client), capture: async command => {
      if (!client.capabilities?.executeCommandProvider?.commands.includes(command.command)) throw new Error(`the confined server does not advertise command ${command.command}`)
      const held: NonNullable<typeof capture> = { count: 0 }
      capture = held
      try {
        await request('workspace/executeCommand', command)
      } catch (error) {
        if (!held.count || !(error instanceof Error && error.message.includes(reason))) throw error
      } finally { capture = undefined }
      if (held.count > 1) throw new Error(`command ${command.command} emitted multiple workspace edits; nothing was written`)
      if (!held.edit) throw new Error(`command ${command.command} emitted no workspace edit`)
      return held.edit
    } })
  } finally {
    capture = undefined
    try {
      const stopped = await client.stop(folder === 'none' ? { gracefulTimeoutMs: server.config.shutdownTimeout } : 'killTree')
      if (folder !== 'none' && stopped?.survivors.length) throw new Error(`The language worker did not stop: ${stopped.survivors.join(', ')}`)
    }
    finally { if (cache) await rm(cache, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }) }
  }
}
