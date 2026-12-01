import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { drive, enterRoot, makeContext } from '../ast-tools/lib/harness.ts'

const REPO = realpathSync(join(import.meta.dir, '..', '..'))

export type Driven = Awaited<ReturnType<typeof drive>>
type RegistryTool = { name: string }

export interface Lane {
  agentId: string
  call(toolName: string, input: Record<string, unknown>): Promise<Driven>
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
  lane(agentId: string): Promise<Lane>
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
    if (stat.isDirectory()) walk(root, rel, out)
    else if (stat.isSymbolicLink()) out.set(rel, `link:${realpathSync(join(root, rel))}`)
    else out.set(rel, createHash('sha256').update(readFileSync(join(root, rel))).digest('hex'))
  }
}

function treeSnapshot(root: string): Map<string, string> {
  const out = new Map<string, string>()
  walk(root, '', out)
  return out
}

function treeChanges(before: Map<string, string>, after: Map<string, string>): string[] {
  const names = new Set([...before.keys(), ...after.keys()])
  return [...names].filter(name => before.get(name) !== after.get(name)).sort()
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
  for (const [rel, text] of Object.entries(files)) put(rel, text)
  put('.gitignore', 'node_modules\n.mercury/\n')
  git('add', '--all')
  git('commit', '--quiet', '-m', 'base')
  seed?.({ root, git, put })
  symlinkSync(join(REPO, 'node_modules'), join(root, 'node_modules'), 'dir')
  await enterRoot(root)
  const state = await import(join(REPO, 'src/boot/process-state/processState.ts'))
  state.switchSession(sessionId, root)
  const { getAllBaseTools } = await import(join(REPO, 'src/tools/kit/toolList.ts'))
  const lspManager = await import(join(REPO, 'src/integrations/lsp/serverManagerLifecycle.ts'))
  lspManager.initializeLspServerManager()
  await lspManager.waitForInitialization()
  const mcp = await import(join(REPO, 'src/integrations/mcp/client.ts'))
  const { mercuryServerConfig, MERCURY_SERVER_NAME } = await import(join(REPO, 'src/integrations/mcp/mercuryServer.ts'))
  const serverRef = { ...mercuryServerConfig()[MERCURY_SERVER_NAME], scope: 'dynamic' }
  const connection = await mcp.connectToServer(MERCURY_SERVER_NAME, serverRef)
  const leaseTools = connection.type === 'connected' ? await mcp.fetchToolsForClient(connection) : []
  const tools: RegistryTool[] = [...getAllBaseTools(), ...leaseTools]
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
    lane: async agentId => {
      const prover = await makeContext(tools, { mode: 'default' })
      prover.ctx.agentId = agentId
      return {
        agentId,
        call: async (toolName, input) => {
          const tool = tools.find(candidate => candidate.name === toolName)
          if (!tool) return { text: `${toolName} is not in the tool registry of this build`, isError: true, data: null, asks: [], messageId: '' }
          return drive(tool, input, prover)
        },
      }
    },
    close: async () => {
      await lspManager.shutdownLspServerManager()
      await mcp.clearServerCache(MERCURY_SERVER_NAME, serverRef)
    },
  }
}
