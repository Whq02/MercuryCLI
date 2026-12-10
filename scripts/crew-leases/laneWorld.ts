import { execFileSync, spawn, type ChildProcess } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { enterRoot, makeContext } from '../ast-tools/lib/harness.ts'

const REPO = realpathSync(join(import.meta.dir, '..', '..'))
const HOLDER_ENTRY = join(import.meta.dir, 'holderProcess.ts')

export interface Driven {
  text: string
  isError: boolean
  data: Record<string, unknown> | null
  asks: Array<{ behavior: string; message?: string }>
}
type RegistryTool = { name: string }
type CallOptions = { onAsk?: () => Promise<void> | void; answer?: 'allow' | 'deny' }
type LaneOptions = { mode?: string; cwd?: string; crewmate?: boolean }

export interface Lane {
  agentId: string | undefined
  call(toolName: string, input: Record<string, unknown>, options?: CallOptions): Promise<Driven>
}

interface HolderProcess {
  pid: number
  sessionId: string
  agentId: string
  took: string
  say(word: 'release' | 'list'): Promise<string>
  kill(): Promise<void>
  end(): Promise<void>
}

export interface LaneWorld {
  scratch: string
  root: string
  sessionId: string
  tools: RegistryTool[]
  git(...args: string[]): string
  put(rel: string, text: string): void
  get(rel: string): string
  has(rel: string): boolean
  snapshot(): Map<string, string>
  changedSince(before: Map<string, string>): string[]
  lane(agentId: string | undefined, options?: LaneOptions): Promise<Lane>
  worktree(name: string): string
  holder(options: { sessionId: string; agentId?: string; paths: string[]; cwd?: string }): Promise<HolderProcess>
  close(): Promise<void>
}

export function armLaneEnvironment(): void {
  ;(globalThis as Record<string, unknown>).MACRO = { VERSION: '1.0.0' }
  const engineDir = mkdtempSync(join(tmpdir(), 'crew-lanes-engine-'))
  const vscodeWasm = join(REPO, 'node_modules', '@vscode', 'tree-sitter-wasm', 'wasm')
  for (const file of readdirSync(vscodeWasm)) cpSync(join(vscodeWasm, file), join(engineDir, file))
  const pack = join(REPO, 'vendor', 'grammars', 'extracted')
  if (existsSync(pack)) for (const file of readdirSync(pack)) if (file.endsWith('.wasm')) cpSync(join(pack, file), join(engineDir, file))
  process.env.MERCURY_TREESITTER_VENDOR_DIR = engineDir
  process.env.MERCURY_LSP_SIDECAR_ENTRY = join(REPO, 'src/integrations/lsp/ts-sidecar/entry.ts')
  process.env.MERCURY_LSP_CPP = '0'
  process.env.MERCURY_LSP_PYTHON = '0'
  process.env.MERCURY_LSP_RUFF = '0'
  process.env.MERCURY_LSP_WEB = '0'
  process.env.MERCURY_LOCAL_PROBE_TARGETS = 'none'
  for (const name of ['MERCURY_LSP', 'MERCURY_LSP_SERVERS', 'MERCURY_BARE', 'MERCURY_SHELL_ENGINE']) delete process.env[name]
}

const GIT_IDENTITY = {
  GIT_AUTHOR_NAME: 'proof', GIT_AUTHOR_EMAIL: 'proof@example.invalid',
  GIT_COMMITTER_NAME: 'proof', GIT_COMMITTER_EMAIL: 'proof@example.invalid',
  GIT_CONFIG_NOSYSTEM: '1',
}

function gitIn(cwd: string, ...args: string[]): string {
  return execFileSync('git', args, { cwd, env: { ...process.env, ...GIT_IDENTITY }, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
}

function walk(root: string, dir: string, out: Map<string, string>): void {
  for (const name of readdirSync(join(root, dir)).sort()) {
    const rel = dir ? `${dir}/${name}` : name
    if (rel === '.git' || rel === '.mercury' || rel === 'node_modules') continue
    const stat = lstatSync(join(root, rel))
    if (stat.isSymbolicLink()) out.set(rel, `link:${existsSync(join(root, rel)) ? realpathSync(join(root, rel)) : 'dangling'}`)
    else if (stat.isDirectory()) walk(root, rel, out)
    else out.set(rel, createHash('sha256').update(readFileSync(join(root, rel))).digest('hex'))
  }
}

export function treeSnapshot(root: string): Map<string, string> {
  const out = new Map<string, string>()
  walk(root, '', out)
  return out
}

export function treeChanges(before: Map<string, string>, after: Map<string, string>): string[] {
  const names = new Set([...before.keys(), ...after.keys()])
  return [...names].filter(name => before.get(name) !== after.get(name)).sort()
}

type Prover = Awaited<ReturnType<typeof makeContext>>

async function driveTool(tool: RegistryTool, input: Record<string, unknown>, prover: Prover, options: CallOptions): Promise<Driven> {
  const { runToolUse } = await import(join(REPO, 'src/engine/tool-dispatch/toolExecution.ts'))
  const { hasPermissionsToUseTool } = await import(join(REPO, 'src/permissions/rules/permissionDoor.ts'))
  const asks: Driven['asks'] = []
  const canUseTool = async (asked: never, askedInput: never, context: never, message: never, id: string): Promise<unknown> => {
    const decision = await hasPermissionsToUseTool(asked, askedInput, context, message, id)
    if (decision.behavior !== 'ask') return decision
    asks.push({ behavior: 'ask', message: (decision as { message?: string }).message })
    await options.onAsk?.()
    if (options.answer === 'deny') return { behavior: 'deny', message: 'declined by the operator', decisionReason: { type: 'other', reason: 'declined' } }
    return { behavior: 'allow', updatedInput: (decision as { updatedInput?: unknown }).updatedInput ?? askedInput }
  }
  const messageId = randomUUID()
  const assistant = { uuid: messageId, requestId: `req_${messageId.slice(0, 8)}`, type: 'assistant', message: { id: `msg_${messageId.slice(0, 8)}`, content: [] } }
  let text = ''
  let isError = false
  let data: Record<string, unknown> | null = null
  for await (const update of runToolUse({ type: 'tool_use', id: `toolu_${messageId.slice(0, 8)}`, name: tool.name, input } as never, assistant as never, canUseTool as never, prover.ctx as never)) {
    const row = update as { message?: { message?: { content?: Array<{ type: string; content?: unknown; is_error?: boolean }> }; toolUseResult?: unknown } }
    for (const block of row.message?.message?.content ?? []) {
      if (block.type !== 'tool_result') continue
      text = typeof block.content === 'string' ? block.content : Array.isArray(block.content) ? block.content.map(part => (typeof (part as { text?: unknown }).text === 'string' ? (part as { text: string }).text : JSON.stringify(part))).join('\n') : JSON.stringify(block.content)
      isError = block.is_error === true
    }
    if (typeof row.message?.toolUseResult === 'object' && row.message.toolUseResult !== null) data = row.message.toolUseResult as Record<string, unknown>
  }
  return { text, isError, data, asks }
}

async function startHolder(options: { root: string; sessionId: string; agentId?: string; paths: string[] }): Promise<HolderProcess> {
  const child: ChildProcess = spawn(process.execPath, [HOLDER_ENTRY, JSON.stringify(options)], { stdio: ['pipe', 'pipe', 'inherit'], env: process.env })
  let buffer = ''
  const waiting: Array<(line: string) => void> = []
  const lines: string[] = []
  child.stdout!.on('data', (chunk: Buffer) => {
    buffer += chunk.toString('utf8')
    for (let end = buffer.indexOf('\n'); end !== -1; end = buffer.indexOf('\n')) {
      const line = buffer.slice(0, end)
      buffer = buffer.slice(end + 1)
      if (!line.startsWith('holder:')) continue
      const next = waiting.shift()
      if (next) next(line.slice('holder:'.length))
      else lines.push(line.slice('holder:'.length))
    }
  })
  const closed = once(child, 'close')
  const nextLine = (): Promise<string> => {
    const have = lines.shift()
    if (have !== undefined) return Promise.resolve(have)
    return Promise.race([
      new Promise<string>(resolve => waiting.push(resolve)),
      closed.then(() => { throw new Error('the holder process ended before it answered') }),
    ])
  }
  const took = await nextLine()
  return {
    pid: child.pid!,
    sessionId: options.sessionId,
    agentId: options.agentId ?? 'main',
    took,
    say: async word => {
      child.stdin!.write(`${word}\n`)
      return nextLine()
    },
    kill: async () => {
      child.kill('SIGKILL')
      await closed
    },
    end: async () => {
      if (child.exitCode !== null || child.signalCode !== null) return
      child.stdin!.end()
      await closed
    },
  }
}

export async function openLaneWorld(label: string, sessionId: string, files: Record<string, string>, seed?: (world: Pick<LaneWorld, 'root' | 'git' | 'put'>) => void): Promise<LaneWorld> {
  const scratch = realpathSync(mkdtempSync(join(tmpdir(), `${label}-`)))
  const root = join(scratch, 'repo')
  mkdirSync(root)
  const git = (...args: string[]): string => gitIn(root, ...args)
  const put = (rel: string, text: string): void => {
    mkdirSync(dirname(join(root, rel)), { recursive: true })
    writeFileSync(join(root, rel), text)
  }
  git('init', '--quiet', '--initial-branch=main')
  git('config', 'core.autocrlf', 'false')
  for (const [rel, text] of Object.entries(files)) put(rel, text)
  put('.gitignore', 'node_modules\n.mercury/\n')
  git('add', '--all')
  git('commit', '--quiet', '-m', 'base')
  seed?.({ root, git, put })
  try {
    symlinkSync(join(REPO, 'node_modules'), join(root, 'node_modules'), 'junction')
    console.log("  [PASS] the lane world links the checkout's node_modules")
  } catch (error) {
    console.log(`  [FAIL] the lane world links the checkout's node_modules — ${String(error)}`)
    throw error
  }
  await enterRoot(root)
  const state = await import(join(REPO, 'src/boot/process-state/processState.ts'))
  state.switchSession(sessionId, root)
  const { getAllBaseTools } = await import(join(REPO, 'src/tools/kit/toolList.ts'))
  const lspManager = await import(join(REPO, 'src/integrations/lsp/serverManagerLifecycle.ts'))
  const evalKernels = await import(join(REPO, 'src/tools/engines/eval-kernels/kernelManager.ts'))
  lspManager.initializeLspServerManager()
  await lspManager.waitForInitialization()
  const mcp = await import(join(REPO, 'src/integrations/mcp/client.ts'))
  const { mercuryServerConfig } = await import(join(REPO, 'src/integrations/mcp/mercuryServer.ts'))
  const { MERCURY_SERVER_NAME } = await import(join(REPO, 'src/integrations/mcp/mercuryServerName.ts'))
  const serverRef = { ...mercuryServerConfig()[MERCURY_SERVER_NAME], scope: 'dynamic' }
  const connection = await mcp.connectToServer(MERCURY_SERVER_NAME, serverRef)
  const leaseTools = connection.type === 'connected' ? await mcp.fetchToolsForClient(connection) : []
  const tools: RegistryTool[] = [...getAllBaseTools(), ...leaseTools]
  const cwdDoor = await import(join(REPO, 'src/platform/files/cwd.ts'))
  const crewDoor = await import(join(REPO, 'src/crew/agents/crewmateContext.ts'))
  const holders: HolderProcess[] = []
  return {
    scratch,
    root,
    sessionId,
    tools,
    git,
    put,
    get: rel => readFileSync(join(root, rel), 'utf8'),
    has: rel => existsSync(join(root, rel)),
    snapshot: () => treeSnapshot(root),
    changedSince: before => treeChanges(before, treeSnapshot(root)),
    lane: async (agentId, options = {}) => {
      const prover = await makeContext(tools, { mode: options.mode ?? 'default' })
      prover.ctx.agentId = agentId
      return {
        agentId,
        call: async (toolName, input, callOptions = {}) => {
          const tool = tools.find(candidate => candidate.name === toolName)
          if (!tool) return { text: `${toolName} is not in the tool registry of this build`, isError: true, data: null, asks: [] }
          const run = (): Promise<Driven> => driveTool(tool, input, prover, callOptions)
          const placed = options.cwd === undefined ? run : (): Promise<Driven> => cwdDoor.runWithCwdOverride(options.cwd, run)
          return options.crewmate === true && agentId !== undefined ? crewDoor.runWithCrewmateContext({ agentType: 'subagent', agentId }, placed) : placed()
        },
      }
    },
    worktree: name => {
      const path = join(scratch, name)
      git('worktree', 'add', '--quiet', '-b', `lane-${name}`, path, 'HEAD')
      return path
    },
    holder: async options => {
      const started = await startHolder({ root: options.cwd ?? root, sessionId: options.sessionId, ...(options.agentId !== undefined ? { agentId: options.agentId } : {}), paths: options.paths })
      holders.push(started)
      return started
    },
    close: async () => {
      for (const holder of holders) await holder.end()
      await lspManager.shutdownLspServerManager()
      await evalKernels.evalKernelManager.disposeAll()
      await mcp.clearServerCache(MERCURY_SERVER_NAME, serverRef)
    },
  }
}
