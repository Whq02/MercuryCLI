import { randomUUID } from 'node:crypto'
import { cpSync, existsSync, mkdtempSync, readdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { noteProofSkip } from '../../lib/captureDriver.ts'

export const REPO = join(import.meta.dir, '..', '..', '..')

let failures = 0
export function check(label: string, ok: boolean, detail = ''): void {
  if (!ok) failures++
  console.log(`  [${ok ? 'PASS' : 'FAIL'}] ${label}${!ok && detail ? ` — ${detail}` : ''}`)
}
export function skip(label: string, why: string): void {
  noteProofSkip(label, why)
}
export function section(title: string): void {
  console.log(`\n── ${title} ──`)
}
export function finish(name: string): never {
  console.log(failures === 0 ? `\n${name}: GREEN` : `\n${name}: ${failures} FAILURE(S)`)
  process.exit(failures === 0 ? 0 : 1)
}

export function armEnvironment(): { home: string; engineDir: string; packPresent: boolean } {
  const home = mkdtempSync(join(tmpdir(), 'ast-tools-home-'))
  process.env.MERCURY_CONFIG_DIR = home
  const vscodeWasm = join(REPO, 'node_modules', '@vscode', 'tree-sitter-wasm', 'wasm')
  const packDir = join(REPO, 'vendor', 'grammars', 'extracted')
  const engineDir = mkdtempSync(join(tmpdir(), 'ast-tools-engine-'))
  for (const f of readdirSync(vscodeWasm)) cpSync(join(vscodeWasm, f), join(engineDir, f))
  const packPresent = existsSync(packDir)
  if (packPresent) {
    for (const f of readdirSync(packDir)) if (f.endsWith('.wasm')) cpSync(join(packDir, f), join(engineDir, f))
  }
  process.env.MERCURY_TREESITTER_VENDOR_DIR = engineDir
  return { home, engineDir, packPresent }
}

interface ProverContextOptions {
  mode?: string
  allow?: string[]
  deny?: string[]
  nonInteractive?: boolean
}

interface ProverContext {
  ctx: Record<string, unknown>
  readFileState: Map<string, unknown>
  fileHistory(): { snapshots: unknown[]; trackedFiles: Set<string>; snapshotSequence: number }
  updateFileHistoryState: (updater: (prev: never) => never) => void
}

export async function makeContext(tools: unknown[], opts: ProverContextOptions = {}): Promise<ProverContext> {
  const { getEmptyToolPermissionContext } = await import(join(REPO, 'src/tools/kit/tool.ts'))
  const toolPermissionContext = {
    ...getEmptyToolPermissionContext(),
    mode: (opts.mode ?? 'default') as never,
    alwaysAllowRules: opts.allow ? { cliArg: opts.allow } : {},
    alwaysDenyRules: opts.deny ? { cliArg: opts.deny } : {},
  }
  const appState = {
    toolPermissionContext,
    sessionHooks: new Map(),
    mcp: { clients: [], tools: [], commands: [], resources: {} },
  }
  let fileHistory = { snapshots: [] as unknown[], trackedFiles: new Set<string>(), snapshotSequence: 0 }
  const readFileState = new Map<string, unknown>()
  const updateFileHistoryState = (updater: (prev: never) => never): void => {
    fileHistory = updater(fileHistory as never) as never
  }
  const ctx: Record<string, unknown> = {
    abortController: new AbortController(),
    getAppState: () => appState,
    setAppState: () => {},
    messages: [],
    agentType: undefined,
    agentId: undefined,
    toolDecisions: new Map(),
    readFileState,
    nestedMemoryAttachmentTriggers: new Set<string>(),
    setResponseLength: () => {},
    updateFileHistoryState,
    updateAttributionState: () => {},
    options: { tools, mcpClients: [], isNonInteractiveSession: opts.nonInteractive ?? false },
  }
  return { ctx, readFileState, fileHistory: () => fileHistory, updateFileHistoryState }
}

interface DriveResult {
  text: string
  isError: boolean
  data: Record<string, unknown> | null
  asks: Array<{ behavior: string; message?: string }>
  messageId: string
}

export async function drive(
  tool: { name: string },
  input: Record<string, unknown>,
  prover: ProverContext,
  opts: { answer?: 'allow' | 'deny'; messageId?: string } = {},
): Promise<DriveResult> {
  const { runToolUse } = await import(join(REPO, 'src/engine/tool-dispatch/toolExecution.ts'))
  const { hasPermissionsToUseTool } = await import(join(REPO, 'src/permissions/rules/permissionDoor.ts'))
  const asks: DriveResult['asks'] = []
  const canUseTool = async (t: never, inp: never, c: never, msg: never, id: string): Promise<unknown> => {
    const decision = await hasPermissionsToUseTool(t, inp, c, msg, id)
    if (decision.behavior === 'ask') {
      asks.push({ behavior: 'ask', message: (decision as { message?: string }).message })
      if (opts.answer === 'deny') {
        return { behavior: 'deny', message: 'declined by the operator', decisionReason: { type: 'other', reason: 'declined' } }
      }
      return { behavior: 'allow', updatedInput: (decision as { updatedInput?: unknown }).updatedInput ?? inp }
    }
    return decision
  }
  const messageId = opts.messageId ?? randomUUID()
  const assistant = { uuid: messageId, requestId: `req_${messageId.slice(0, 8)}`, type: 'assistant', message: { id: `msg_${messageId.slice(0, 8)}`, content: [] } }
  let text = ''
  let isError = false
  let data: Record<string, unknown> | null = null
  for await (const update of runToolUse(
    { type: 'tool_use', id: `toolu_${messageId.slice(0, 8)}`, name: tool.name, input } as never,
    assistant as never,
    canUseTool as never,
    prover.ctx as never,
  )) {
    const u = update as { message?: { type?: string; message?: { content?: Array<{ type: string; content?: unknown; is_error?: boolean }> }; toolUseResult?: unknown } }
    const blocks = u.message?.message?.content ?? []
    for (const b of blocks) {
      if (b.type !== 'tool_result') continue
      text = typeof b.content === 'string' ? b.content : JSON.stringify(b.content)
      isError = b.is_error === true
    }
    if (u.message?.toolUseResult !== undefined && typeof u.message.toolUseResult === 'object' && u.message.toolUseResult !== null) {
      data = u.message.toolUseResult as Record<string, unknown>
    }
  }
  return { text, isError, data, asks, messageId }
}

export async function enterRoot(root: string): Promise<void> {
  const state = await import(join(REPO, 'src/boot/process-state/processState.ts'))
  const config = await import(join(REPO, 'src/platform/config/globalConfig.ts'))
  process.chdir(root)
  state.setOriginalCwd(root)
  state.setCwdState(root)
  state.setIsInteractive(true)
  config.enableConfigs()
}
