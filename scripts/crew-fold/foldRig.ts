import { execFileSync, spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'

const DRIVER = join(import.meta.dir, 'foldDriver.ts')
const GIT_ENV = {
  GIT_AUTHOR_NAME: 'proof', GIT_AUTHOR_EMAIL: 'proof@example.invalid',
  GIT_COMMITTER_NAME: 'proof', GIT_COMMITTER_EMAIL: 'proof@example.invalid',
  GIT_CONFIG_NOSYSTEM: '1', GIT_OPTIONAL_LOCKS: '0',
}
const VERIFY_SCRIPT = `#!/bin/sh
log="$1"
hook="$2"
index="$(mktemp)"
rm -f "$index"
tree="$(GIT_INDEX_FILE="$index" git add --all . >/dev/null 2>&1 && GIT_INDEX_FILE="$index" git write-tree)"
rm -f "$index"
echo "start $$ $tree" >> "$log"
if [ -n "$hook" ] && [ -f "$hook" ]; then sh "$hook" "$log"; fi
if [ -f planted-red ]; then
  echo "verify: planted-red is in the merged tree"
  echo "end $$ red $tree" >> "$log"
  exit 43
fi
echo "end $$ green $tree" >> "$log"
exit 0
`

interface Verdict {
  kind?: unknown
  schema?: unknown
  origin?: unknown
  laneId?: unknown
  status?: unknown
  reason?: unknown
  commitSha?: unknown
  laneBranch?: unknown
  stage?: unknown
  paths?: unknown
  next?: unknown
  verification?: { state?: unknown; command?: unknown; exitCode?: unknown; outputTail?: unknown }
  [field: string]: unknown
}
export interface LaneSpec {
  id: string
  path: string
  branch: string
  commits: string[]
  loose: string[]
}
export interface FoldRun {
  verdict: Verdict | null
  verdicts: Verdict[]
  waiting: Array<{ position?: number }>
  missing: string | null
  signal: string | null
  code: number | null
  stderr: string
  ms: number
}
type FoldOptions = { fault?: string; startFile?: string; verifyCmd?: string | null; verifyTimeoutMs?: number; target?: string; leases?: string[]; batchSize?: number; onReady?: () => void; onWaiting?: (waiting: { position?: number }) => void }
type RaceEntry = LaneSpec | { lane: LaneSpec; options?: Omit<FoldOptions, 'startFile' | 'onReady'> }
export interface FoldRace {
  ready: Promise<void>
  go(): void
  runs: Promise<FoldRun[]>
}
type VerifyRun = { pid: string; tree: string; outcome: 'green' | 'red' | 'open' }

export interface FoldRig {
  scratch: string
  root: string
  target: string
  verifyCmd: string
  hookPath: string
  git(cwd: string, ...args: string[]): string
  gitOk(cwd: string, ...args: string[]): boolean
  put(base: string, rel: string, text: string): void
  lane(name: string, committed: Record<string, string>, loose?: Record<string, string>): LaneSpec
  fold(lane: LaneSpec, options?: FoldOptions): Promise<FoldRun>
  race(entries: RaceEntry[]): FoldRace
  recover(): Promise<FoldRun>
  head(): string
  treeOf(rev: string): string
  verifyRuns(): VerifyRun[]
  verifyOverlapped(): boolean
  laneBranches(): string[]
  status(cwd?: string): string
  files(cwd?: string): Map<string, string>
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

type DriverCallbacks = { onReady?: () => void; onWaiting?: (waiting: { position?: number }) => void }

function runDriver(options: Record<string, unknown>, env: Record<string, string>, callbacks: DriverCallbacks = {}): Promise<FoldRun> {
  const started = performance.now()
  return new Promise(resolve => {
    const child = spawn(process.execPath, [DRIVER, JSON.stringify(options)], { env: { ...process.env, ...env }, stdio: ['ignore', 'pipe', 'pipe'] })
    let out = ''
    let pending = ''
    let stderr = ''
    let readySeen = false
    const handleLine = (line: string): void => {
      if (!line.startsWith('fold:')) return
      const parsed = JSON.parse(line.slice('fold:'.length)) as { ready?: boolean; waiting?: { position?: number } }
      if (parsed.ready === true && !readySeen) {
        readySeen = true
        callbacks.onReady?.()
      }
      if (parsed.waiting !== undefined) callbacks.onWaiting?.(parsed.waiting)
    }
    child.stdout.on('data', (chunk: Buffer) => {
      const text = chunk.toString('utf8')
      out += text
      pending += text
      let cut = pending.indexOf('\n')
      while (cut !== -1) {
        handleLine(pending.slice(0, cut))
        pending = pending.slice(cut + 1)
        cut = pending.indexOf('\n')
      }
    })
    child.stderr.on('data', (chunk: Buffer) => { stderr += chunk.toString('utf8') })
    child.on('close', (code, signal) => {
      if (pending.length > 0) handleLine(pending)
      if (!readySeen) callbacks.onReady?.()
      const rows = out.split('\n').filter(line => line.startsWith('fold:')).map(line => JSON.parse(line.slice('fold:'.length)) as { verdict?: Verdict; verdicts?: Verdict[]; waiting?: { position?: number }; missing?: string })
      resolve({
        verdict: rows.find(row => row.verdict !== undefined)?.verdict ?? null,
        verdicts: rows.find(row => row.verdicts !== undefined)?.verdicts ?? [],
        waiting: rows.flatMap(row => (row.waiting !== undefined ? [row.waiting] : [])),
        missing: rows.find(row => row.missing !== undefined)?.missing ?? null,
        signal,
        code,
        stderr,
        ms: performance.now() - started,
      })
    })
  })
}

export const shPath = (path: string): string => `'${path.replaceAll('\\', '/').replaceAll("'", "'\\''")}'`

export function openFoldRig(label: string, target = 'working', at?: string): FoldRig {
  const scratch = realpathSync(mkdtempSync(join(tmpdir(), `${label}-`)))
  const root = at === undefined ? join(scratch, 'repo') : realpathSync(at)
  const verifyLog = join(scratch, 'verify.log')
  const hookPath = join(scratch, 'verify-hook.sh')
  mkdirSync(root, { recursive: true })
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
  git(root, 'init', '--quiet', `--initial-branch=${target}`)
  git(root, 'config', 'core.autocrlf', 'false')
  put(root, 'app.txt', 'base\n')
  put(root, 'verify.sh', VERIFY_SCRIPT)
  git(root, 'add', '--all')
  git(root, 'commit', '--quiet', '-m', 'base')
  writeFileSync(verifyLog, '')
  const verifyCmd = `sh verify.sh ${shPath(verifyLog)} ${shPath(hookPath)}`
  const verifyRuns = (): VerifyRun[] => {
    const runs = new Map<string, VerifyRun>()
    for (const line of readFileSync(verifyLog, 'utf8').split('\n')) {
      const [word, pid, third, fourth] = line.split(' ')
      if (word === 'start' && pid !== undefined && third !== undefined) runs.set(pid, { pid, tree: third, outcome: 'open' })
      if (word === 'end' && pid !== undefined && (third === 'green' || third === 'red') && fourth !== undefined) runs.set(pid, { pid, tree: fourth, outcome: third })
    }
    return [...runs.values()]
  }
  const fold = (lane: LaneSpec, options: FoldOptions = {}): Promise<FoldRun> =>
    runDriver(
      {
        op: 'fold',
        ...(options.startFile !== undefined ? { startFile: options.startFile } : {}),
        request: {
          worktreePath: lane.path,
          target: options.target ?? target,
          ...(options.verifyCmd === null ? {} : { verifyCmd: options.verifyCmd ?? verifyCmd }),
          ...(options.verifyTimeoutMs !== undefined ? { verifyTimeoutMs: options.verifyTimeoutMs } : {}),
          ...(options.leases !== undefined ? { leases: options.leases } : {}),
          ...(options.batchSize !== undefined ? { batchSize: options.batchSize } : {}),
        },
      },
      options.fault !== undefined ? { MERCURY_FAULT_INJECT: options.fault } : {},
      { onReady: options.onReady, onWaiting: options.onWaiting },
    )
  let raceSeq = 0
  const race = (entries: RaceEntry[]): FoldRace => {
    const startFile = join(scratch, `go-${++raceSeq}`)
    const readyPromises: Array<Promise<void>> = []
    const runPromises = entries.map(entry => {
      const { lane, options } = 'lane' in entry ? entry : { lane: entry, options: {} }
      let markReady!: () => void
      readyPromises.push(new Promise<void>(resolve => { markReady = resolve }))
      return fold(lane, { ...options, startFile, onReady: markReady })
    })
    return {
      ready: Promise.all(readyPromises).then(() => {}),
      go: () => writeFileSync(startFile, ''),
      runs: Promise.all(runPromises),
    }
  }
  return {
    scratch,
    root,
    target,
    verifyCmd,
    hookPath,
    git,
    gitOk,
    put,
    lane: (name, committed, loose = {}) => {
      const path = join(scratch, 'lanes', name)
      mkdirSync(dirname(path), { recursive: true })
      git(root, 'worktree', 'add', '--quiet', '-b', `lane-${name}`, path, target)
      const commits: string[] = []
      for (const [rel, text] of Object.entries(committed)) {
        put(path, rel, text)
        git(path, 'add', '--all')
        git(path, 'commit', '--quiet', '-m', `${name}: ${rel}`)
        commits.push(git(path, 'rev-parse', 'HEAD'))
      }
      for (const [rel, text] of Object.entries(loose)) put(path, rel, text)
      return { id: name, path, branch: `lane-${name}`, commits, loose: Object.keys(loose) }
    },
    fold,
    race,
    recover: () => runDriver({ op: 'recover', from: root }, {}),
    head: () => git(root, 'rev-parse', `refs/heads/${target}`),
    treeOf: rev => git(root, 'rev-parse', `${rev}^{tree}`),
    verifyRuns,
    verifyOverlapped: () => {
      let open: string | null = null
      for (const line of readFileSync(verifyLog, 'utf8').split('\n')) {
        const [word, pid] = line.split(' ')
        if (word === 'start') {
          if (open !== null) return true
          open = pid ?? null
        }
        if (word === 'end' && pid === open) open = null
      }
      return false
    },
    laneBranches: () => git(root, 'for-each-ref', '--format=%(refname:short)', 'refs/heads/mercury/lane/').split('\n').filter(Boolean),
    status: (cwd = root) => git(cwd, 'status', '--porcelain').split('\n').filter(line => line !== '' && !line.slice(3).startsWith('.mercury/')).join('\n'),
    files: (cwd = root) => {
      const out = new Map<string, string>()
      if (existsSync(cwd)) walk(cwd, '', out)
      return out
    },
  }
}
