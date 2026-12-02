import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { drive, enterRoot, makeContext } from '../ast-tools/lib/harness.ts'

const REPO = realpathSync(join(import.meta.dir, '..', '..'))

export type Driven = Awaited<ReturnType<typeof drive>>

export interface MergeVerdict {
  kind: 'merge_verdict'
  schema?: unknown
  laneId?: unknown
  status?: unknown
  commitSha?: unknown
  [field: string]: unknown
}

interface FoldWorld {
  scratch: string
  root: string
  git(cwd: string, ...args: string[]): string
  gitOk(cwd: string, ...args: string[]): boolean
  put(base: string, rel: string, text: string): void
  call(toolName: string, input: Record<string, unknown>): Promise<Driven>
  checkoutState(): { head: string; index: Buffer; files: Map<string, string> }
}

const GIT_ENV = {
  GIT_AUTHOR_NAME: 'proof', GIT_AUTHOR_EMAIL: 'proof@example.invalid',
  GIT_COMMITTER_NAME: 'proof', GIT_COMMITTER_EMAIL: 'proof@example.invalid',
  GIT_CONFIG_NOSYSTEM: '1', GIT_OPTIONAL_LOCKS: '0',
}

function walk(root: string, dir: string, out: Map<string, string>): void {
  for (const name of readdirSync(join(root, dir)).sort()) {
    const rel = dir ? `${dir}/${name}` : name
    if (rel === '.git' || rel === '.mercury') continue
    const stat = lstatSync(join(root, rel))
    if (stat.isDirectory()) walk(root, rel, out)
    else out.set(rel, createHash('sha256').update(readFileSync(join(root, rel))).digest('hex'))
  }
}

export function findVerdict(result: Driven): MergeVerdict | null {
  const seen = new Set<unknown>()
  const search = (value: unknown): MergeVerdict | null => {
    if (typeof value !== 'object' || value === null || seen.has(value)) return null
    seen.add(value)
    if ((value as { kind?: unknown }).kind === 'merge_verdict') return value as MergeVerdict
    for (const inner of Object.values(value)) {
      const found = search(inner)
      if (found) return found
    }
    return null
  }
  const fromData = search(result.data)
  if (fromData) return fromData
  for (let start = result.text.indexOf('{'); start !== -1; start = result.text.indexOf('{', start + 1)) {
    for (let end = result.text.lastIndexOf('}'); end > start; end = result.text.lastIndexOf('}', end - 1)) {
      try {
        const found = search(JSON.parse(result.text.slice(start, end + 1)))
        if (found) return found
      } catch {
        continue
      }
    }
  }
  return null
}

export async function openFoldWorld(label: string, targetBranch: string, files: Record<string, string>): Promise<FoldWorld> {
  ;(globalThis as Record<string, unknown>).MACRO = { VERSION: '1.0.0' }
  process.env.MERCURY_LOCAL_PROBE_TARGETS = 'none'
  const scratch = realpathSync(mkdtempSync(join(tmpdir(), `${label}-`)))
  const root = join(scratch, 'repo')
  mkdirSync(root)
  const git = (cwd: string, ...args: string[]): string => execFileSync('git', args, { cwd, env: { ...process.env, ...GIT_ENV }, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()
  const gitOk = (cwd: string, ...args: string[]): boolean => {
    try {
      git(cwd, ...args)
      return true
    } catch {
      return false
    }
  }
  const put = (base: string, rel: string, text: string): void => {
    mkdirSync(dirname(join(base, rel)), { recursive: true })
    writeFileSync(join(base, rel), text)
  }
  git(root, 'init', '--quiet', `--initial-branch=${targetBranch}`)
  git(root, 'config', 'core.autocrlf', 'false')
  for (const [rel, text] of Object.entries(files)) put(root, rel, text)
  git(root, 'add', '--all')
  git(root, 'commit', '--quiet', '-m', 'base')
  await enterRoot(root)
  const { getAllBaseTools } = await import(join(REPO, 'src/tools/kit/toolList.ts'))
  const tools: Array<{ name: string }> = getAllBaseTools()
  const prover = await makeContext(tools, { mode: 'default' })
  return {
    scratch,
    root,
    git,
    gitOk,
    put,
    call: async (toolName, input) => {
      const tool = tools.find(candidate => candidate.name === toolName)
      if (!tool) return { text: `${toolName} is not in the tool registry of this build`, isError: true, data: null, asks: [], messageId: '' }
      return drive(tool, input, prover)
    },
    checkoutState: () => {
      const files = new Map<string, string>()
      walk(root, '', files)
      return { head: git(root, 'rev-parse', `refs/heads/${targetBranch}`), index: readFileSync(join(root, '.git', 'index')), files }
    },
  }
}
