
import { readdir, readFile, rm, rmdir, stat, unlink, writeFile } from 'fs/promises'
import { join, resolve, sep } from 'path'
import { MERCURY_VERSION } from '../product/product.js'
import { getMercuryHome } from '../environment/envUtils.js'
import { logForDebugging } from '../logs/debugLog.js'
import { getErrnoCode } from '../errors/errors.js'
import { safeParseJSON } from '../storage/json.js'
import { passedOver } from '../errors/passedOver.js'

interface LifecycleBudget {
  deadlineMs: number
  removalsLeft: number
  now: () => number
}

interface LifecycleClassReceipt {
  id: string
  visited: number
  removed: number
  retained: number
  failures: Array<{ path: string; code?: string }>
  done: boolean
}

interface LifecyclePassReceipt {
  receipts: LifecycleClassReceipt[]
  cycleComplete: boolean
  cycleFailures: number
  removed: number
  budgetExhausted: boolean
}

interface LifecycleClassDecl {
  id: string
  root: string
  collect: (budget: LifecycleBudget) => Promise<LifecycleClassReceipt>
}


const DAY_MS = 24 * 60 * 60 * 1000
const SEMANTIC_RETENTION_MS = 30 * DAY_MS
const SKELETON_RETENTION_MS = 7 * DAY_MS

const SIDECAR_RE = /\.(claim|restamp|reap)-(\d+)-[0-9a-f]{8}$/

function pidAlive(pid: number): boolean {
  if (!Number.isFinite(pid) || pid <= 1) return false
  try {
    process.kill(pid, 0)
    return true
  } catch (e) {
    return (e as NodeJS.ErrnoException).code !== 'ESRCH'
  }
}

function contained(root: string, p: string): boolean {
  const r = resolve(root)
  const t = resolve(p)
  return t === r || t.startsWith(r.endsWith(sep) ? r : r + sep)
}

function overBudget(budget: LifecycleBudget): boolean {
  return budget.now() >= budget.deadlineMs || budget.removalsLeft <= 0
}

async function listDir(dir: string, unlisted: 'empty' | 'throw' = 'empty'): Promise<Array<{ name: string; isDir: boolean }>> {
  try {
    const entries = await readdir(dir, { withFileTypes: true })
    return entries.map(e => ({ name: e.name, isDir: e.isDirectory() }))
  } catch (e) {
    const code = getErrnoCode(e)
    if (code === 'ENOENT' || code === 'ENOTDIR') return []
    if (unlisted === 'throw') throw e
    logForDebugging(`[lifecycle] ${dir} could not be listed (${code ?? String(e)}), so nothing in it is judged this pass`)
    return []
  }
}

async function newestMtimeMs(dir: string, depthLeft: number): Promise<number> {
  let newest = 0
  try {
    newest = (await stat(dir)).mtimeMs
  } catch {
    return Number.MAX_SAFE_INTEGER
  }
  if (depthLeft <= 0) return newest
  for (const entry of await listDir(dir)) {
    const p = join(dir, entry.name)
    if (entry.isDir) {
      newest = Math.max(newest, await newestMtimeMs(p, depthLeft - 1))
    } else {
      try {
        newest = Math.max(newest, (await stat(p)).mtimeMs)
      } catch {
        newest = Number.MAX_SAFE_INTEGER
      }
    }
  }
  return newest
}

async function removePath(
  guardRoot: string,
  p: string,
  kind: 'file' | 'dir',
  receipt: LifecycleClassReceipt,
  budget: LifecycleBudget,
): Promise<void> {
  if (!contained(guardRoot, p)) {
    receipt.failures.push({ path: p, code: 'EGUARD' })
    return
  }
  try {
    if (kind === 'dir') await rm(p, { recursive: true, force: true })
    else await unlink(p)
    receipt.removed++
    budget.removalsLeft--
  } catch (e) {
    const code = getErrnoCode(e)
    if (code === 'ENOENT') return
    receipt.failures.push({ path: p, ...(code ? { code } : {}) })
  }
}

const emptyReceipt = (id: string): LifecycleClassReceipt => ({
  id,
  visited: 0,
  removed: 0,
  retained: 0,
  failures: [],
  done: false,
})


async function collectLockSidecars(budget: LifecycleBudget): Promise<LifecycleClassReceipt> {
  const receipt = emptyReceipt('lock-sidecar-temps')
  const roots: string[] = []
  try {
    const { daemonDir } = await import('../../daemon/control/controlSocket.js')
    roots.push(daemonDir())
  } catch (error) {
    passedOver(error)
  }
  for (const root of roots) {
    if (overBudget(budget)) return receipt
    for (const entry of await listDir(root)) {
      if (overBudget(budget)) return receipt
      if (entry.isDir) continue
      const m = SIDECAR_RE.exec(entry.name)
      if (!m) continue
      receipt.visited++
      const ownerPid = Number(m[2])
      if (pidAlive(ownerPid)) {
        receipt.retained++
        continue
      }
      await removePath(root, join(root, entry.name), 'file', receipt, budget)
    }
  }
  receipt.done = true
  return receipt
}

async function collectTaskLists(budget: LifecycleBudget): Promise<LifecycleClassReceipt> {
  const receipt = emptyReceipt('task-lists')
  const root = join(getMercuryHome(), 'tasks')
  for (const list of await listDir(root)) {
    if (overBudget(budget)) return receipt
    if (!list.isDir) continue
    receipt.visited++
    const dir = join(root, list.name)
    const newest = await newestMtimeMs(dir, 1)
    if (budget.now() - newest <= SEMANTIC_RETENTION_MS) {
      receipt.retained++
      continue
    }
    await removePath(root, dir, 'dir', receipt, budget)
  }
  receipt.done = true
  return receipt
}

async function collectCrewSkeletons(budget: LifecycleBudget): Promise<LifecycleClassReceipt> {
  const receipt = emptyReceipt('crew-skeletons')
  let root: string
  try {
    const { crewStoreRoot } = await import('../../crew/crewmates/identity.js')
    root = crewStoreRoot()
  } catch {
    receipt.done = true
    return receipt
  }
  const sweep = async (dir: string, depthLeft: number): Promise<void> => {
    if (overBudget(budget)) return
    for (const entry of await listDir(dir)) {
      if (overBudget(budget)) return
      if (!entry.isDir) continue
      const p = join(dir, entry.name)
      if (depthLeft > 0) await sweep(p, depthLeft - 1)
      receipt.visited++
      let mtime = Number.MAX_SAFE_INTEGER
      try {
        mtime = (await stat(p)).mtimeMs
      } catch (error) {
        passedOver(error)
        continue
      }
      if (budget.now() - mtime <= SKELETON_RETENTION_MS) {
        receipt.retained++
        continue
      }
      if (!contained(root, p)) {
        receipt.failures.push({ path: p, code: 'EGUARD' })
        continue
      }
      try {
        await rmdir(p)
        receipt.removed++
        budget.removalsLeft--
      } catch {
        receipt.retained++
      }
    }
  }
  await sweep(root, 2)
  receipt.done = true
  return receipt
}

async function collectShellSnapshots(budget: LifecycleBudget): Promise<LifecycleClassReceipt> {
  const receipt = emptyReceipt('shell-snapshots')
  const root = join(getMercuryHome(), 'shell-snapshots')
  for (const entry of await listDir(root)) {
    if (overBudget(budget)) return receipt
    if (entry.isDir || !entry.name.startsWith('snapshot-')) continue
    receipt.visited++
    const p = join(root, entry.name)
    let mtime: number
    try {
      mtime = (await stat(p)).mtimeMs
    } catch (error) {
      passedOver(error)
      continue
    }
    if (budget.now() - mtime <= SEMANTIC_RETENTION_MS) {
      receipt.retained++
      continue
    }
    await removePath(root, p, 'file', receipt, budget)
  }
  receipt.done = true
  return receipt
}

interface InstalledBuildFacts {
  versions: Set<string>
  nodeVersions: Set<string>
}

async function readBuildManifest(dir: string, facts: InstalledBuildFacts): Promise<void> {
  let raw: string
  try {
    raw = await readFile(join(dir, 'manifest.json'), 'utf8')
  } catch (e) {
    if (getErrnoCode(e) === 'ENOENT') return
    throw e
  }
  const manifest = JSON.parse(raw) as { version?: unknown; runtime?: { version?: unknown } | null }
  if (!manifest || typeof manifest !== 'object' || Array.isArray(manifest)) {
    throw new Error(`Invalid build manifest at ${join(dir, 'manifest.json')}`)
  }
  if (typeof manifest.version === 'string') facts.versions.add(manifest.version)
  const node = manifest.runtime?.version
  if (typeof node === 'string') facts.nodeVersions.add(node.startsWith('v') ? node : `v${node}`)
}

export async function installedBuildFacts(): Promise<InstalledBuildFacts> {
  const home: string = getMercuryHome()
  const facts: InstalledBuildFacts = { versions: new Set([MERCURY_VERSION]), nodeVersions: new Set([process.version]) }
  const { resolveLayoutRoots } = await import('../update-channel/installLayout.js')
  const versionsDir = resolveLayoutRoots().versionsDir
  for (const root of [versionsDir, join(home, 'runtime', 'builds')]) {
    for (const entry of await listDir(root, 'throw')) {
      if (!entry.isDir || entry.name.startsWith('.')) continue
      await readBuildManifest(join(root, entry.name), facts)
    }
  }
  return facts
}

const COMPILE_CACHE_FOLDER = /^(v\d+\.\d+\.\d+)-[A-Za-z0-9_]+-[0-9a-f]{8}(?:-\d+)?$/

async function collectRetiredCompileCaches(budget: LifecycleBudget): Promise<LifecycleClassReceipt> {
  const receipt = emptyReceipt('compile-cache-retired-nodes')
  const root = join(getMercuryHome(), 'compile-cache')
  const entries = await listDir(root)
  if (entries.length === 0) {
    receipt.done = true
    return receipt
  }
  const { nodeVersions } = await installedBuildFacts()
  for (const entry of entries) {
    if (overBudget(budget)) return receipt
    if (!entry.isDir) continue
    const match = COMPILE_CACHE_FOLDER.exec(entry.name)
    if (!match) continue
    receipt.visited++
    if (nodeVersions.has(match[1]!)) {
      receipt.retained++
      continue
    }
    await removePath(root, join(root, entry.name), 'dir', receipt, budget)
  }
  receipt.done = true
  return receipt
}

const BUNDLED_EXTENSION_FOLDER = /^(.+)-[0-9a-f]{16}$/
const BUNDLED_STAGE_FOLDER = /\.stage-[0-9a-f-]{36}$/

async function collectBundledExtensionFolders(budget: LifecycleBudget): Promise<LifecycleClassReceipt> {
  const receipt = emptyReceipt('bundled-extension-folders')
  let root: string
  try {
    const { getBundledDir } = await import('../../integrations/extensions/paths.js')
    root = getBundledDir()
  } catch {
    receipt.done = true
    return receipt
  }
  const names = (await listDir(root)).filter(entry => entry.isDir)
  if (names.length === 0) {
    receipt.done = true
    return receipt
  }
  const { versions } = await installedBuildFacts()
  for (const name of names) {
    const dir = join(root, name.name)
    for (const entry of await listDir(dir)) {
      if (overBudget(budget)) return receipt
      if (!entry.isDir) continue
      const p = join(dir, entry.name)
      if (BUNDLED_STAGE_FOLDER.test(entry.name)) {
        receipt.visited++
        let mtime = Number.MAX_SAFE_INTEGER
        try {
          mtime = (await stat(p)).mtimeMs
        } catch (error) {
          passedOver(error)
          continue
        }
        if (budget.now() - mtime <= DAY_MS) {
          receipt.retained++
          continue
        }
        await removePath(root, p, 'dir', receipt, budget)
        continue
      }
      const match = BUNDLED_EXTENSION_FOLDER.exec(entry.name)
      if (!match) continue
      receipt.visited++
      if (versions.has(match[1]!)) {
        receipt.retained++
        continue
      }
      await removePath(root, p, 'dir', receipt, budget)
    }
  }
  receipt.done = true
  return receipt
}

async function collectIdleScratchpads(budget: LifecycleBudget): Promise<LifecycleClassReceipt> {
  const receipt = emptyReceipt('session-scratchpads')
  const { readScratchpadCensus, forgetStaleOwnerRecords, scratchpadFootprint, SCRATCHPAD_WALK_ENTRIES } = await import('../../daemon/control/scratchpadRetention.js')
  const { forgetSweptScratchpad, isSessionScratchpad } = await import('../files/scratchpad.js')
  const { retentionCutoffMs } = await import('../../sessions/transcripts/retentionSweep.js')
  const { getMercuryTempDir } = await import('../files/mercuryTempDir.js')
  const cutoff = retentionCutoffMs()
  if (cutoff === null) {
    receipt.done = true
    return receipt
  }
  const census = await readScratchpadCensus()
  await forgetStaleOwnerRecords(census.staleOwnerRecords)
  for (const dir of census.idle) {
    if (overBudget(budget)) {
      receipt.done = receipt.removed === 0
      return receipt
    }
    receipt.visited++
    const seen = await scratchpadFootprint(dir, SCRATCHPAD_WALK_ENTRIES, read => read.newestMs > cutoff || budget.now() >= budget.deadlineMs)
    if (!seen.whole || seen.newestMs > cutoff || !isSessionScratchpad(dir)) {
      receipt.retained++
      continue
    }
    const removedBefore = receipt.removed
    await removePath(getMercuryTempDir(), dir, 'dir', receipt, budget)
    if (receipt.removed > removedBefore) forgetSweptScratchpad(dir)
  }
  receipt.done = true
  return receipt
}

const PRIVATE_COPY_FOLDERS: ReadonlyArray<[string, RegExp]> = [
  ['json-queries', /^read-(\d+)-[A-Za-z0-9]{6}$/],
  ['remote-files', /^copy-(\d+)-[A-Za-z0-9]{6}$/],
]

async function collectPrivateCopies(budget: LifecycleBudget): Promise<LifecycleClassReceipt> {
  const receipt = emptyReceipt('private-copies')
  const { getMercuryTempDir } = await import('../files/mercuryTempDir.js')
  for (const [folder, named] of PRIVATE_COPY_FOLDERS) {
    const root = join(getMercuryTempDir(), folder)
    for (const entry of await listDir(root)) {
      if (overBudget(budget)) return receipt
      const owner = entry.isDir ? named.exec(entry.name) : null
      if (owner === null) continue
      receipt.visited++
      if (pidAlive(Number(owner[1]))) {
        receipt.retained++
        continue
      }
      await removePath(root, join(root, entry.name), 'dir', receipt, budget)
    }
  }
  receipt.done = true
  return receipt
}


const LIFECYCLE_MANIFEST: readonly LifecycleClassDecl[] = [
  { id: 'lock-sidecar-temps', root: '<lock homes>/*.{claim,restamp,reap}-<pid>-<hex8>', collect: collectLockSidecars },
  { id: 'shell-snapshots', root: '<config>/shell-snapshots/snapshot-<shell>-<ts>-<id>.sh', collect: collectShellSnapshots },
  { id: 'compile-cache-retired-nodes', root: '<config>/compile-cache/v<node>-<arch>-<hash>-<uid>/ (no -<uid> on Windows)', collect: collectRetiredCompileCaches },
  { id: 'bundled-extension-folders', root: '<config>/extensions/bundled/<name>/<version>-<digest>/', collect: collectBundledExtensionFolders },
  { id: 'task-lists', root: '<config>/tasks/<listId>/', collect: collectTaskLists },
  { id: 'crew-skeletons', root: '<config>/crew/**/ (empty dirs only)', collect: collectCrewSkeletons },
  { id: 'session-scratchpads', root: '<temp root>/<project>/<session>/scratchpad/ · <temp root>/scratchpad-owners/<digest>.json', collect: collectIdleScratchpads },
  { id: 'private-copies', root: '<temp root>/json-queries/read-<pid>-<id>/ · <temp root>/remote-files/copy-<pid>-<id>/', collect: collectPrivateCopies },
]


interface LifecycleCursor {
  v: 1
  classIndex: number
  cycleFailures: number
  updatedAtMs: number
}

function cursorPath(): string {
  return join(getMercuryHome(), '.lifecycle-cursor.json')
}

async function readCursor(): Promise<LifecycleCursor> {
  try {
    const raw = safeParseJSON(await readFile(cursorPath(), 'utf8'), false) as Partial<LifecycleCursor> | null
    if (raw && raw.v === 1 && typeof raw.classIndex === 'number' && raw.classIndex >= 0) {
      return {
        v: 1,
        classIndex: raw.classIndex,
        cycleFailures: typeof raw.cycleFailures === 'number' ? raw.cycleFailures : 0,
        updatedAtMs: typeof raw.updatedAtMs === 'number' ? raw.updatedAtMs : 0,
      }
    }
  } catch (error) {
    passedOver(error)
  }
  return { v: 1, classIndex: 0, cycleFailures: 0, updatedAtMs: 0 }
}

async function writeCursor(c: LifecycleCursor): Promise<void> {
  try {
    await writeFile(cursorPath(), JSON.stringify(c))
  } catch (error) {
    passedOver(error)
  }
}

let lastPass: (LifecyclePassReceipt & { atMs: number }) | null = null
export function getLifecycleHealth(): (LifecyclePassReceipt & { atMs: number }) | null {
  return lastPass ? { ...lastPass, receipts: lastPass.receipts.map(r => ({ ...r })) } : null
}

const DEFAULT_PASS_BUDGET_MS = 750
const DEFAULT_MAX_REMOVALS = 200

export async function runLifecyclePass(opts?: { budgetMs?: number }): Promise<LifecyclePassReceipt> {
  const budget: LifecycleBudget = {
    deadlineMs: Date.now() + (opts?.budgetMs ?? DEFAULT_PASS_BUDGET_MS),
    removalsLeft: DEFAULT_MAX_REMOVALS,
    now: Date.now,
  }
  const collectible = LIFECYCLE_MANIFEST
  const cursor = await readCursor()
  if (cursor.classIndex >= collectible.length) {
    cursor.classIndex = 0
    cursor.cycleFailures = 0
  }
  const receipts: LifecycleClassReceipt[] = []
  let removed = 0
  let cycleComplete = false
  let budgetExhausted = false
  let i = cursor.classIndex
  while (i < collectible.length) {
    const decl = collectible[i]!
    let receipt: LifecycleClassReceipt
    try {
      receipt = await decl.collect(budget)
    } catch (e) {
      receipt = emptyReceipt(decl.id)
      receipt.failures.push({ path: decl.root, code: getErrnoCode(e) ?? 'EUNCAUGHT' })
      receipt.done = true
    }
    receipts.push(receipt)
    removed += receipt.removed
    cursor.cycleFailures += receipt.failures.length
    if (!receipt.done) {
      budgetExhausted = true
      break
    }
    i++
    if (i >= collectible.length) {
      cycleComplete = true
      break
    }
    if (overBudget(budget)) {
      budgetExhausted = true
      break
    }
  }
  const cycleFailures = cursor.cycleFailures
  if (cycleComplete) {
    await writeCursor({ v: 1, classIndex: 0, cycleFailures: 0, updatedAtMs: Date.now() })
  } else {
    await writeCursor({ v: 1, classIndex: i, cycleFailures: cursor.cycleFailures, updatedAtMs: Date.now() })
  }
  const pass: LifecyclePassReceipt = { receipts, cycleComplete, cycleFailures, removed, budgetExhausted }
  lastPass = { ...pass, atMs: Date.now() }
  if (cycleFailures > 0 && cycleComplete) {
    logForDebugging(
      `[lifecycle] cycle completed with ${cycleFailures} failure(s) — sentinel withheld (${receipts
        .flatMap(r => r.failures.slice(0, 2).map(f => `${r.id}:${f.path}${f.code ? ` (${f.code})` : ''}`))
        .join(' · ')})`,
    )
  }
  return pass
}

