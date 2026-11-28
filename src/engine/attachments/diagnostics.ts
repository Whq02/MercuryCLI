import { checkForLSPDiagnostics, foldDriveCase, settleWritesAwaitingReport, subscribePublishedReports, writesAwaitingReport } from '../../integrations/lsp/LSPDiagnosticRegistry.js'
import type { LSPServerManager } from '../../integrations/lsp/LSPServerManager.js'
import { pullWrittenFiles } from '../../integrations/lsp/publishedDiagnostics.js'
import { ownerFromToolUseContext } from '../run-owner/resolveOwner.js'
import type { OwnerKey } from '../run-owner/ownerKey.js'
import { toolMatchesName, type ToolUseContext } from '../../tools/kit/tool.js'
import { AST_EDIT_TOOL_NAME } from '../../tools/ast-edit/prompt.js'
import { CHANGESET_TOOL_NAME } from '../../tools/change-set/ChangeSetTool.js'
import { BASH_TOOL_NAME } from '../../tools/kit/names/bash.js'
import { EDIT_TOOL_NAME } from '../../tools/kit/names/edit.js'
import { LSP_TOOL_NAMES } from '../../tools/kit/names/lsp.js'
import { WRITE_TOOL_NAME } from '../../tools/kit/names/write.js'
import { logForDebugging } from '../../platform/logs/debugLog.js'
import { toError } from '../../platform/errors/errors.js'
import { logError } from '../../platform/logs/errorLog.js'
import type { Attachment } from '../attachment-shapes/attachmentTypes.js'
import { passedOver } from '../../platform/errors/passedOver.js'
import { startTimeout, stopTimeout } from '../../platform/async/timers.js'

const RESYNC_REPORT_WAIT_MS = 1_500

async function managerIfAny(): Promise<LSPServerManager | undefined> {
  try {
    const lsp = await import('../../integrations/lsp/serverManagerLifecycle.js')
    return lsp.getLspServerManager()
  } catch (error) {
    passedOver(error)
    return undefined
  }
}

async function refreshDiagnosticDocuments(manager: LSPServerManager | undefined): Promise<string[]> {
  try {
    const report = await manager?.revalidateOpenDocuments()
    return report?.resynced ?? []
  } catch (error) {
    passedOver(error)
    return []
  }
}

function awaitFreshReports(paths: readonly string[], deadlineMs = RESYNC_REPORT_WAIT_MS, stillAwaited?: (path: string) => boolean): Promise<string[]> {
  const waiting = new Set(paths.map(path => foldDriveCase(path)))
  if (waiting.size === 0) return Promise.resolve([])
  return new Promise(resolvePromise => {
    const finish = (): void => {
      stopTimeout(timer)
      unsubscribe()
      resolvePromise([...waiting])
    }
    const timer = startTimeout(finish, deadlineMs)
    const unsubscribe = subscribePublishedReports(event => {
      const plain = foldDriveCase(event.file.uri.startsWith('file://') ? event.file.uri.slice('file://'.length) : event.file.uri)
      if (!waiting.has(plain) || stillAwaited?.(plain) === true) return
      waiting.delete(plain)
      if (waiting.size === 0) finish()
    })
  })
}

function deliverDiagnostics(owner: OwnerKey | undefined): Attachment[] {
  try {
    const rows = checkForLSPDiagnostics(owner).map<Attachment>(set => ({ type: 'diagnostics', files: set.files, isNew: true }))
    if (rows.length) logForDebugging(`diagnostics: ${rows.length} sets attached for the model${owner === undefined ? '' : ` (lane ${owner})`}`)
    return rows
  } catch (failure) {
    logError(new Error(`Failed to get LSP diagnostic attachments: ${toError(failure).message}`))
    return []
  }
}

export async function deliverAfterRevalidation(
  resynced: readonly string[],
  deadlineMs = RESYNC_REPORT_WAIT_MS,
  settle?: { owner: OwnerKey | undefined; written: readonly string[] },
  manager?: LSPServerManager,
): Promise<Attachment[]> {
  const written = settle?.written ?? []
  const pulls = manager === undefined ? new Map<string, Promise<unknown>>() : pullWrittenFiles(manager, written, deadlineMs)
  const pushed = written.filter(path => !pulls.has(path))
  const waitFor = [...resynced, ...pushed]
  if (waitFor.length > 0) {
    const writtenKeys = new Set(pushed.map(path => foldDriveCase(path)))
    const stillAwaited = (path: string): boolean => writtenKeys.has(path) && writesAwaitingReport(settle?.owner).some(armed => foldDriveCase(armed) === path)
    const unanswered = await awaitFreshReports(waitFor, deadlineMs, stillAwaited)
    logForDebugging(`diagnostics: ${resynced.length} document(s) re-synced from disk and ${written.length} just written awaited before delivery${unanswered.length > 0 ? `; no fresh report within ${deadlineMs} ms for ${unanswered.join(', ')} — their earlier publishes are held back` : ''}`)
  }
  await Promise.all(pulls.values())
  if (settle !== undefined && written.length > 0) settleWritesAwaitingReport(settle.owner, written)
  return deliverDiagnostics(settle?.owner)
}

export async function getLSPDiagnosticAttachments(context: ToolUseContext): Promise<Attachment[]> {
  const fixers = [BASH_TOOL_NAME, EDIT_TOOL_NAME, WRITE_TOOL_NAME, CHANGESET_TOOL_NAME, AST_EDIT_TOOL_NAME, ...LSP_TOOL_NAMES.filter(name => name !== 'LspRead' && name !== 'LspRequest')]
  if (!context.options.tools.some(tool => fixers.some(name => toolMatchesName(tool, name)))) return []
  logForDebugging('LSP Diagnostics: getLSPDiagnosticAttachments called')
  const owner = ownerFromToolUseContext(context)
  const manager = await managerIfAny()
  const resynced = await refreshDiagnosticDocuments(manager)
  const armed = writesAwaitingReport(owner)
  const written = manager === undefined ? [] : armed.filter(path => isOpenOn(manager, path))
  const unserved = armed.filter(path => !written.includes(path))
  if (unserved.length > 0) settleWritesAwaitingReport(owner, unserved)
  return deliverAfterRevalidation(resynced, RESYNC_REPORT_WAIT_MS, { owner, written }, manager)
}

export async function settleWriterDiagnosticsAtTurnEnd(context: ToolUseContext): Promise<Attachment[]> {
  if (context.abortController.signal.aborted) return []
  const rows = await getLSPDiagnosticAttachments(context)
  if (context.abortController.signal.aborted) return []
  return rows.filter(row => row.type === 'diagnostics' && row.files.length > 0)
}

function isOpenOn(manager: LSPServerManager, path: string): boolean {
  try {
    return manager.isFileOpen(path)
  } catch (error) {
    passedOver(error)
    return false
  }
}
