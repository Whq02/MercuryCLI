import { logForDebugging } from '../../platform/logs/debugLog.js'
import { isBareMode } from '../../platform/environment/envUtils.js'
import { logError } from '../../platform/logs/errorLog.js'
import { createLSPServerManager, type LSPServerManager, type LSPShutdownResult } from './LSPServerManager.js'
import { registerLSPNotificationHandlers } from './publishedDiagnostics.js'


type InitState = 'not-started' | 'pending' | 'success'

let instance: LSPServerManager | undefined
let initState: InitState = 'not-started'
let requested = false
let lastFailure: Error | undefined
let initGeneration = 0
let initPromise: Promise<Error | undefined> | undefined
let restartPromise: Promise<{ stopped: LSPShutdownResult | undefined; failure: Error | undefined }> | undefined

export function initializeLspServerManager(): void {
  if (isBareMode()) return
  requested = true
  if (initState !== 'not-started') return
  const manager = createLSPServerManager()
  const generation = ++initGeneration
  instance = manager
  initState = 'pending'
  initPromise = manager
    .initialize()
    .then(() => {
      if (generation !== initGeneration) return undefined
      initState = 'success'
      lastFailure = undefined
      logForDebugging('LSP manager initialised')
      registerLSPNotificationHandlers(manager)
      return undefined
    })
    .catch((err: unknown) => {
      if (generation !== initGeneration) return undefined
      const error = err instanceof Error ? err : new Error(String(err))
      initState = 'not-started'
      instance = undefined
      lastFailure = error
      logError(error)
      logForDebugging(`LSP manager initialisation failed: ${error.message}`)
      return error
    })
}

export function getLspServerManager(): LSPServerManager | undefined {
  if (requested && initState === 'not-started') initializeLspServerManager()
  return instance
}

export function getInitializationStatus(): { status: InitState } {
  return { status: initState }
}

export function lastLspStartFailure(): Error | undefined {
  return lastFailure
}

export async function waitForInitialization(): Promise<Error | undefined> {
  if (requested && initState === 'not-started') initializeLspServerManager()
  if (initState !== 'pending' || initPromise === undefined) return undefined
  return initPromise
}

export function reinitializeLspServerManager(): Promise<{ stopped: LSPShutdownResult | undefined; failure: Error | undefined }> {
  if (restartPromise !== undefined) return restartPromise
  if (!requested) return Promise.resolve({ stopped: undefined, failure: undefined })
  const old = instance
  const initializing = initPromise
  const generation = ++initGeneration
  instance = undefined
  initState = 'pending'
  restartPromise = (async () => {
    await initializing
    const stopped = await old?.shutdown()
    if (generation !== initGeneration) return { stopped, failure: undefined }
    initState = 'not-started'
    initializeLspServerManager()
    return { stopped, failure: await waitForInitialization() }
  })().catch((err: unknown) => {
    const failure = err instanceof Error ? err : new Error(String(err))
    if (generation === initGeneration) {
      initState = 'not-started'
      lastFailure = failure
      logError(failure)
      logForDebugging(`LSP manager restart failed: ${failure.message}`)
    }
    return { stopped: undefined, failure }
  }).finally(() => {
    restartPromise = undefined
  })
  initPromise = restartPromise.then(({ failure }) => failure)
  return restartPromise
}

export async function shutdownLspServerManager(): Promise<void> {
  const old = instance
  const initializing = initPromise
  initGeneration++
  instance = undefined
  initState = 'not-started'
  requested = false
  lastFailure = undefined
  initPromise = undefined
  try {
    await initializing
    await old?.shutdown()
    logForDebugging('LSP manager shut down')
  } catch (err) {
    logError(err)
    logForDebugging(`LSP manager shutdown failed: ${String(err)}`)
  }
}

export async function releaseLspDocumentsForContext(reason: string): Promise<number> {
  const manager = instance
  if (manager === undefined) return 0
  let closed = 0
  try {
    closed = await manager.closeAllFiles()
    if (closed > 0) {
      logForDebugging(`LSP: released ${closed} document(s) for context (${reason})`)
    }
  } catch (err) {
    logForDebugging(`LSP: document release failed (${reason}): ${String(err)}`)
  }
  try {
    const ops = await import('../../tools/lsp/mercuryOps.js')
    ops.clearDiagnosticsBaselines()
  } catch (err) {
    logForDebugging(`LSP: baseline clear failed (${reason}): ${String(err)}`)
  }
  return closed
}
