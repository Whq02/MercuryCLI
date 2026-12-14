import { extname, resolve } from 'node:path'
import { createHash } from 'node:crypto'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { withConfinedCodeAction } from '../../../integrations/lsp/confinedCodeAction.js'
import { checkReadPermissionForTool } from '../../../permissions/rules/filesystem.js'
import type { ServerCapabilities } from 'vscode-languageserver-protocol'
import { type LspRangeLike, type WorkspaceEditLike, normalizeWorkspaceEdit } from '../../../integrations/lsp/workspaceEditApply.js'
import { logForDebugging } from '../../../platform/logs/debugLog.js'
import type { MercuryLspOpInput, MercuryLspOpOutput, OpEnv } from './types.js'
import { displayPathFor, type LspWireDiagnostic, syncFileFromDisk } from './shared.js'
import { preparePython } from './pythonRefactor.js'
import { goSelection, prepareGoMove } from './goRefactor.js'
import { rustModule } from './rustModule.js'
import { nameExtraction } from './refactorSyntax.js'
import { pullFileDiagnostics, remedyForUnclaimedExtension } from './pull.js'
import { prepareApply, type PreparedApply } from './prepare.js'
import { previewOf } from './preview.js'
import { applyPrepared } from './apply.js'

export type WireCodeAction = {
  title: string
  kind?: string
  edit?: WorkspaceEditLike
  command?: unknown
  arguments?: unknown[]
  disabled?: { reason: string }
  data?: unknown
}

function commandOf(action: WireCodeAction): { command: string; arguments?: unknown[] } | undefined {
  const value = typeof action.command === 'string' ? action : action.command
  if (!value || typeof value !== 'object' || !('command' in value) || typeof value.command !== 'string') return undefined
  if ('arguments' in value && !Array.isArray(value.arguments)) return undefined
  return { command: value.command, ...('arguments' in value ? { arguments: value.arguments as unknown[] } : {}) }
}

function actionShape(action: WireCodeAction): 'edit' | 'command-only' | 'lazy' {
  if (action.edit) return 'edit'
  if (action.command) return 'command-only'
  return 'lazy'
}

function actionIdentity(action: WireCodeAction): string {
  const material = JSON.stringify([action.title, action.kind ?? '', actionShape(action), ...(!action.edit && action.command ? [commandOf(action)] : [])])
  return `ca-${createHash('sha256').update(material).digest('hex').slice(0, 8)}`
}

async function fetchCodeActions(
  env: OpEnv,
  range: LspRangeLike,
  contextDiagnostics: LspWireDiagnostic[],
  only?: string[],
  request = <R>(method: string, params: unknown) => env.manager.sendRequest<R>(env.absolutePath, method, params),
): Promise<WireCodeAction[]> {
  const uri = pathToFileURL(resolve(env.absolutePath)).href
  const response = await request<Array<WireCodeAction | null> | null>(
    'textDocument/codeAction',
    {
      textDocument: { uri },
      range,
      context: {
        diagnostics: contextDiagnostics,
        ...(only !== undefined ? { only } : {}),
      },
    },
  )
  if (!Array.isArray(response)) return []
  return response.filter(
    (action): action is WireCodeAction =>
      action !== null && typeof action === 'object' && typeof action.title === 'string',
  )
}

async function resolveActionEdit(
  env: OpEnv,
  action: WireCodeAction,
  capabilities = env.manager.getServerForFile(env.absolutePath)?.capabilities as ServerCapabilities | undefined,
  request = <R>(method: string, params: unknown) => env.manager.sendRequest<R>(env.absolutePath, method, params),
): Promise<{ edit?: WorkspaceEditLike; command?: ReturnType<typeof commandOf>; resolveFailure?: string }> {
  if (action.edit) return { edit: action.edit }
  const resolveProvider = Boolean(
    (capabilities?.codeActionProvider as { resolveProvider?: boolean } | undefined)
      ?.resolveProvider,
  )
  if (!resolveProvider || typeof action.command === 'string') return { command: commandOf(action) }
  try {
    const resolved = await request<WireCodeAction | null>(
      'codeAction/resolve',
      action,
    )
    return resolved?.edit ? { edit: resolved.edit } : { command: commandOf(resolved ?? action) }
  } catch (error) {
    const failure = error instanceof Error ? error.message : String(error)
    logForDebugging(
      `lsp ops: codeAction/resolve failed for "${action.title}": ${failure}`,
    )
    const command = commandOf(action)
    return command ? { command } : { resolveFailure: failure }
  }
}

export function inputRange(input: MercuryLspOpInput): LspRangeLike {
  const start = { line: (input.line ?? 1) - 1, character: (input.character ?? 1) - 1 }
  const end = {
    line: (input.endLine ?? input.line ?? 1) - 1,
    character: (input.endCharacter ?? input.character ?? 1) - 1,
  }
  return { start, end }
}

export function lineRangesOverlap(a: LspRangeLike, b: LspRangeLike): boolean {
  return a.start.line <= b.end.line && a.end.line >= b.start.line
}

function formatActionRows(actions: WireCodeAction[]): string {
  return actions
    .map((action, index) => {
      const kind = action.kind ? ` (${action.kind})` : ''
      return `  [${index}] id:${actionIdentity(action)} ${action.title}${kind} — ${actionShape(action)}`
    })
    .join('\n')
}

export const CODE_ACTION_RERUN_HINT =
  'Re-run with apply: true and actionId to apply one (actionIndex is the positional selector from this listing).'

function refuse(reason: string): MercuryLspOpOutput {
  return { result: `Refactor refused: ${reason}. Nothing was written.`, resultCount: 0, fileCount: 0, applied: false, effect: { outcome: 'failed', changedPaths: [], evidence: reason } }
}

function clangSelection(action: WireCodeAction, intent: string): boolean {
  const command = commandOf(action)
  const params = command?.arguments?.[0]
  if (command?.command !== 'clangd.applyTweak' || !params || typeof params !== 'object' || !('tweakID' in params)) return false
  switch (intent) {
    case 'extractVariable': return params.tweakID === 'ExtractVariable'
    case 'extractFunction': return params.tweakID === 'ExtractFunction'
    case 'moveSymbol': return params.tweakID === 'DefineInline' || (params.tweakID === 'DefineOutline' && action.title.startsWith('Move '))
    default: return false
  }
}

function rustSelection(action: WireCodeAction, intent: string): boolean {
  switch (intent) {
    case 'extractVariable': return action.kind === 'refactor.extract' && action.title === 'Extract into variable'
    case 'extractMethod':
    case 'extractFunction': return action.kind === 'refactor.extract' && action.title === 'Extract into function'
    case 'inline': return action.kind === 'refactor.inline' && (action.title === 'Inline variable' || action.title === 'Inline into all callers' || /^Inline `[^`]+`$/.test(action.title))
    case 'moveSymbol': return action.kind === 'refactor.extract' && action.title === 'Extract Module'
    default: return false
  }
}

export async function opCodeActions(env: OpEnv, target?: string): Promise<MercuryLspOpOutput> {
  const input = env.input
  const display = displayPathFor(env.cwd, env.absolutePath)
  const intent = target ? 'moveSymbol' : input.refactor
  const extension = extname(env.absolutePath).toLowerCase()
  const language = env.manager.getServerForFile(env.absolutePath)?.config.extensionToLanguage[extension]
  if (!language && intent !== undefined) return refuse(remedyForUnclaimedExtension(extension, env.cwd))
  if (intent === undefined && (input.newName !== undefined || input.value !== undefined)) return refuse('give a named refactor with newName or value')
  const clang = language === 'cpp' || language === 'c'
  if (intent !== undefined) {
    if (input.kind !== undefined || input.actionId !== undefined || input.actionIndex !== undefined) return refuse('choose refactor or an action selector, not both')
    if (!target && intent === 'moveSymbol') return refuse('use LspMoveSymbol with a targetPath')
    if (clang && !['extractFunction', 'extractVariable', 'moveSymbol'].includes(intent)) return refuse('clangd offers function and variable extraction and moves a function body, not call inlining or signature changes; use ChangeSet')
    if (!clang && language !== 'rust' && language !== 'go' && language !== 'python') return refuse('named refactors are not available here; omit refactor to list native actions')
    const adding = language === 'python' && intent === 'addParameter'
    if (!adding && (input.value !== undefined || (input.newName !== undefined && !intent.startsWith('extract')))) return refuse('newName is only for extraction or Python addParameter; omit value')
    if (adding && (!input.value?.trim() || !input.newName)) return refuse('Python addParameter needs newName and a value for existing calls')
    if (language === 'rust' && intent.endsWith('Parameter')) return refuse('rust-analyzer has no general change signature action; omit refactor to see any unused parameter assist, or use ChangeSet')
    if (language === 'go' && intent === 'addParameter') return refuse('gopls supports moving and removing parameters, not adding them; use ChangeSet')
    if (input.newName !== undefined && !/^[A-Za-z_][A-Za-z_0-9]*$/.test(input.newName)) return refuse('choose a non-empty identifier for newName')
  }
  const source = await syncFileFromDisk(env.manager, env.absolutePath, env.context)
  let range = inputRange(input)
  if (intent && language === 'python') {
    const prepared = await preparePython(env, source, intent, range, target)
    if (!prepared.ok) return refuse(prepared.reason)
    const operation = target ? 'moveSymbol' : 'codeActions'
    if (input.apply !== true) return previewOf(env, operation, prepared.files, prepared.snapshots, 'to apply this Python change')
    return (await applyPrepared(env, operation, prepared.files, prepared.snapshots, `Python ${intent} (Rope)\n`)).output
  }
  if (target && language === 'go') {
    const prepared = await prepareGoMove(env, source, target, range.start)
    if (!prepared.ok) return refuse(prepared.reason)
    const output = input.apply !== true ? previewOf(env, 'moveSymbol', prepared.files, prepared.snapshots, 'to apply this Go move') : (await applyPrepared(env, 'moveSymbol', prepared.files, prepared.snapshots, 'Go moveSymbol (gopls)\n')).output
    return prepared.leftover ? { ...output, result: `${output.result}\n${prepared.leftover}` } : output
  }
  let move: Awaited<ReturnType<typeof rustModule>> | undefined
  if (target && !clang) {
    try {
      move = await rustModule(source, env.absolutePath, target, range.start)
      range = move.range
    } catch (error) { return refuse(error instanceof Error ? error.message : String(error)) }
  }
  const kind = intent !== undefined ? 'refactor' : input.kind?.trim() || undefined
  const only = kind !== undefined ? [kind] : undefined
  const where = `${display}:${input.line ?? 1}:${input.character ?? 1}${kind !== undefined ? ` for kind ${kind}` : ''}`

  let contextDiagnostics: LspWireDiagnostic[] = []
  if (intent === undefined) try {
    const pulled = await pullFileDiagnostics(env.manager, env.absolutePath)
    if (pulled.kind === 'fresh' || pulled.kind === 'unchanged') {
      contextDiagnostics = pulled.items.filter(item => lineRangesOverlap(item.range, range))
    }
  } catch (error) {
    logForDebugging(
      `lsp ops: context diagnostics pull failed (continuing without): ${error instanceof Error ? error.message : String(error)}`,
    )
  }

  const actions = await fetchCodeActions(env, range, contextDiagnostics, only)
  let named: WireCodeAction | undefined
  if (intent !== undefined) {
    const accepts = clang ? clangSelection : language === 'go' ? goSelection : rustSelection
    const matches = actions.filter(action => accepts(action, intent))
    if (matches.length !== 1) {
      const reason = matches.length ? 'more than one action matches; narrow the selection' : clang ? 'clangd did not offer this tweak; check compile_commands.json and select complete statements, an expression or a definition with its matching declaration' : 'no matching action; select a whole expression, statements or an inlineable symbol, or use ChangeSet'
      return refuse(`${intent} at ${where}: ${reason}${actions.length ? `\n${formatActionRows(actions)}` : ''}`)
    }
    named = matches[0]
  }
  if (actions.length === 0) {
    return {
      result: `No code actions offered at ${where}.`,
      resultCount: 0,
      fileCount: 0,
      effect: {
        outcome: 'no-change',
        changedPaths: [],
        evidence: 'no actions offered',
      },
    }
  }

  const selecting = named !== undefined || input.apply === true || input.actionId !== undefined || input.actionIndex !== undefined
  if (!selecting) {
    return {
      result: `${actions.length} code action(s) at ${where}:\n${formatActionRows(actions)}\n${CODE_ACTION_RERUN_HINT}`,
      resultCount: actions.length,
      fileCount: 1,
      effect: {
        outcome: 'succeeded',
        changedPaths: [],
        evidence: `${actions.length} action(s) listed`,
        details: { preview: true },
      },
    }
  }

  let selected: WireCodeAction
  if (named) {
    selected = named
  } else if (input.actionId === undefined && input.actionIndex === undefined && kind !== undefined && actions.length === 1) {
    selected = actions[0]!
  } else if (input.actionId !== undefined) {
    const matches = actions.filter(action => actionIdentity(action) === input.actionId)
    if (matches.length === 0) {
      return {
        result: `Apply refused: actionId ${input.actionId} is not in the current list — the offered actions changed since the listing. Current list:\n${formatActionRows(actions)}`,
        resultCount: 0,
        fileCount: 0,
        applied: false,
        effect: {
          outcome: 'failed',
          changedPaths: [],
          evidence: 'actionId vanished — list changed',
        },
      }
    }
    if (matches.length > 1) {
      return {
        result: `Apply refused: actionId ${input.actionId} matches ${matches.length} identical actions — the selection is ambiguous. Narrow the range and re-list.`,
        resultCount: 0,
        fileCount: 0,
        applied: false,
        effect: {
          outcome: 'failed',
          changedPaths: [],
          evidence: 'ambiguous actionId',
        },
      }
    }
    selected = matches[0]!
    if (input.actionIndex !== undefined) {
      const byIndex = actions[input.actionIndex]
      if (!byIndex || actionIdentity(byIndex) !== input.actionId) {
        return {
          result: `Apply refused: actionId ${input.actionId} and actionIndex ${input.actionIndex} name different actions in the current list. Re-list and pass ONE selector.`,
          resultCount: 0,
          fileCount: 0,
          applied: false,
          effect: {
            outcome: 'failed',
            changedPaths: [],
            evidence: 'actionId/actionIndex disagree',
          },
        }
      }
    }
  } else {
    if (
      input.actionIndex === undefined ||
      input.actionIndex < 0 ||
      input.actionIndex >= actions.length
    ) {
      return {
        result: `apply: true requires actionId (preferred) or actionIndex in [0, ${actions.length - 1}]${kind !== undefined ? ` — or a kind that leaves exactly one action (${actions.length} match ${kind})` : ''}. Current list:\n${formatActionRows(actions)}`,
        resultCount: 0,
        fileCount: 0,
        applied: false,
        effect: {
          outcome: 'failed',
          changedPaths: [],
          evidence: 'no valid selector',
        },
      }
    }
    selected = actions[input.actionIndex]!
  }

  const selectedResolution = await resolveActionEdit(env, selected)
  if (selectedResolution.resolveFailure !== undefined) {
    return {
      result: `Apply refused: resolving the edit for "${selected.title}" failed: ${selectedResolution.resolveFailure}. Re-list and retry.`,
      resultCount: 0,
      fileCount: 0,
      applied: false,
      effect: {
        outcome: 'failed',
        changedPaths: [],
        evidence: 'edit resolution failed — nothing written',
      },
    }
  }
  const finish = async (prepared: PreparedApply): Promise<MercuryLspOpOutput> => {
    if (!prepared.ok) {
      return {
        result: `${input.apply === true ? 'Apply' : 'Preview'} failed for "${selected.title}": ${prepared.reason}`,
        resultCount: 0,
        fileCount: 0,
        applied: false,
        effect: {
          outcome: 'failed',
          changedPaths: [],
          evidence: 'code-action preparation failed — nothing written',
        },
      }
    }
    if (target && clang && !prepared.files.some(file => fileURLToPath(file.uri) === target)) return refuse('clangd did not choose the requested target; use the matching source or header')
    const operation = target ? 'moveSymbol' : 'codeActions'
    if (named && input.newName) {
      const [file] = prepared.files
      if (!file || prepared.files.length !== 1 || fileURLToPath(file.uri) !== env.absolutePath) return refuse('the extraction must affect only the source file')
      try { await nameExtraction(language!, source, file, input.newName) }
      catch (error) { return refuse(error instanceof Error ? error.message : String(error)) }
    }
    if (input.apply !== true) {
      const preview = previewOf(env, operation, prepared.files, prepared.snapshots, named ? 'to apply the same refactor' : `and actionId: "${actionIdentity(selected)}" to apply it`)
      return { ...preview, result: `"${selected.title}" (${actionIdentity(selected)})\n${preview.result}` }
    }
    const applied = await applyPrepared(
      env,
      operation,
      prepared.files,
      prepared.snapshots,
      `"${selected.title}" (${actionIdentity(selected)})\n`,
    )
    return applied.output
  }
  if (selected.disabled) return finish({ ok: false, reason: selected.disabled.reason })
  if (!selectedResolution.edit) {
    const selectedCommand = selectedResolution.command
    const server = env.manager.getServerForFile(env.absolutePath)
    if (!selectedCommand || !server) return finish({ ok: false, reason: 'the selected action has neither an edit nor a server command' })
    return finish(await prepareApply(env, snapshots => withConfinedCodeAction(server, env.cwd, env.context.abortController?.signal, async connection => {
      for (const [abs, text] of snapshots) {
        const languageId = server.config.extensionToLanguage[extname(abs).toLowerCase()]
        if (languageId) await connection.notify('textDocument/didOpen', { textDocument: { uri: pathToFileURL(abs).href, languageId, version: 1, text } })
      }
      const fresh = await fetchCodeActions(env, range, contextDiagnostics, only, connection.request)
      const matches = fresh.filter(action => actionIdentity(action) === actionIdentity(selected))
      if (matches.length !== 1 || matches[0]!.disabled) throw new Error('the selected action is no longer offered unambiguously in the confined session')
      const { command } = await resolveActionEdit(env, matches[0]!, connection.capabilities, connection.request)
      if (!command || JSON.stringify(command) !== JSON.stringify(selectedCommand)) throw new Error('the selected command changed in the confined session')
      const edit = await connection.capture(command)
      const normalized = normalizeWorkspaceEdit(edit, { allowCreate: !!move })
      if (!normalized.ok) throw new Error(normalized.reason)
      if (target && clang) {
        const files = new Set(normalized.files.map(file => fileURLToPath(file.uri)))
        if (files.size !== 2 || !files.has(env.absolutePath) || !files.has(target)) throw new Error('clangd did not move between the requested files; target the matching declaration or source file')
      }
      for (const entry of edit.documentChanges ?? []) {
        const doc = (entry as { textDocument?: { version?: number | null; uri: string } }).textDocument
        if (doc?.version === 0 && normalized.files.some(file => file.create && file.uri === doc.uri)) continue
        if (doc?.version != null && (doc.version !== 1 || !snapshots.has(fileURLToPath(doc.uri)))) throw new Error('command edit refers to a different document version')
      }
      for (const { uri } of normalized.files) {
        const path = fileURLToPath(uri)
        const decision = checkReadPermissionForTool(env.tool, { filePath: path }, env.context.getAppState().toolPermissionContext)
        if (decision.behavior === 'deny' || (decision.behavior !== 'allow' && path !== env.absolutePath)) throw new Error(`permission to read ${path} was not granted`)
      }
      return move ? move.transform(edit) : edit
    }), { synced: [env.absolutePath, source], allowCreate: !!move }))
  }

  const selectedTitle = selected.title
  const selectedKind = selected.kind
  const requestEdit = async (): Promise<WorkspaceEditLike | null> => {
    const fresh = await fetchCodeActions(env, range, contextDiagnostics, only)
    const matches = fresh.filter(
      action => action.title === selectedTitle && (action.kind ?? '') === (selectedKind ?? ''),
    )
    if (matches.length > 1) {
      throw new Error(
        `the action "${selectedTitle}" appears ${matches.length} times in the refreshed list — ambiguous`,
      )
    }
    const match = matches[0]
    if (!match) return null
    if (match.disabled) throw new Error(match.disabled.reason)
    const edit = (await resolveActionEdit(env, match)).edit
    return edit && move ? move.transform(edit) : edit ?? null
  }
  return finish(await prepareApply(env, requestEdit, named ? { synced: [env.absolutePath, source], allowCreate: !!move } : {}))
}
