import { createHash, randomUUID } from 'node:crypto'
import { copyFile, link, lstat, open, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { join, posix } from 'node:path'
import { sleep } from '../../platform/async/sleep.js'
import { getErrnoCode } from '../../platform/errors/errors.js'
import { passedOver, passedOverAs } from '../../platform/errors/passedOver.js'
import { renameWithWin32Retry } from '../../platform/substrate/fileStore.js'
import type { FoldReason, FoldStep } from './contracts.js'
import { GITLINK_MODE, branchHead, changesBetween, checkoutOfBranch, checkoutSyncs, differingFrom, dirtyPaths, indexOfCommit, moveRef, removeEntry, restoreFromIndex, worktreeFacts, type TreeChange } from './git.js'
import { publishPathsOf } from './ownRecord.js'
import type { PublishFacts } from './store.js'

const LOCK_PATIENCE_MS = 3000
const LOCK_STEP_MS = 100
const LOCK_WORD = 'mercury-fold'
const OPERATIONS: ReadonlyArray<[string, string]> = [
  ['MERGE_HEAD', 'a merge'],
  ['CHERRY_PICK_HEAD', 'a cherry-pick'],
  ['REVERT_HEAD', 'a revert'],
  ['rebase-merge', 'a rebase'],
  ['rebase-apply', 'a rebase'],
  ['BISECT_LOG', 'a bisect'],
]

type PublishOutcome = { landed: true } | { moved: true } | { refused: FoldReason; paths: string[]; words: string }

type PublishRun = {
  repository: string
  commonDir: string
  laneId: string
  target: string
  targetHead: string
  candidate: string
  journal: (step: FoldStep, publish?: PublishFacts) => void
}

async function present(path: string): Promise<boolean> {
  try {
    await lstat(path)
    return true
  } catch (error) {
    if (getErrnoCode(error) !== 'ENOENT' && getErrnoCode(error) !== 'ENOTDIR') throw error
    return false
  }
}

async function textOf(path: string): Promise<string> {
  try {
    return await readFile(path, 'utf8')
  } catch (error) {
    if (getErrnoCode(error) !== 'ENOENT' && getErrnoCode(error) !== 'ENOTDIR') throw error
    return ''
  }
}

async function namesIn(folder: string): Promise<string[]> {
  try {
    return await readdir(folder)
  } catch (error) {
    if (getErrnoCode(error) !== 'ENOENT' && getErrnoCode(error) !== 'ENOTDIR') throw error
    return []
  }
}

async function digestOf(path: string): Promise<string> {
  return createHash('sha256').update(await readFile(path)).digest('hex')
}

async function operationUnderWay(gitDir: string): Promise<string | null> {
  for (const [name, words] of OPERATIONS) if (await present(join(gitDir, name))) return words
  return null
}

async function rebasedElsewhere(commonDir: string, target: string): Promise<boolean> {
  const linked = await namesIn(join(commonDir, 'worktrees'))
  for (const gitDir of [commonDir, ...linked.map(name => join(commonDir, 'worktrees', name))]) {
    for (const folder of ['rebase-merge', 'rebase-apply']) {
      if ((await textOf(join(gitDir, folder, 'head-name'))).trim() === `refs/heads/${target}`) return true
    }
  }
  return false
}

async function ownsLock(publish: PublishFacts): Promise<boolean> {
  return (await textOf(publish.lockPath)).startsWith(`${LOCK_WORD} ${publish.token}`)
}

const NO_HARD_LINKS: readonly string[] = ['EPERM', 'ENOTSUP', 'EOPNOTSUPP', 'ENOSYS']
const lockDraft = (publish: PublishFacts): string => `${publish.lockPath}.${LOCK_WORD}-${publish.token}`

async function lockByOpen(publish: PublishFacts, words: string): Promise<void> {
  const handle = await open(publish.lockPath, 'wx', 0o600)
  try {
    await handle.writeFile(words)
  } finally {
    await handle.close()
  }
}

async function takeLock(publish: PublishFacts): Promise<boolean> {
  const words = `${LOCK_WORD} ${publish.token} pid ${process.pid}\n`
  const draft = lockDraft(publish)
  let linked = true
  await writeFile(draft, words, { mode: 0o600 })
  try {
    for (let waited = 0; ; ) {
      try {
        if (linked) await link(draft, publish.lockPath)
        else await lockByOpen(publish, words)
        return true
      } catch (error) {
        const code = getErrnoCode(error) ?? ''
        if (linked && NO_HARD_LINKS.includes(code)) {
          linked = false
          continue
        }
        if (code !== 'EEXIST') throw error
        if (waited >= LOCK_PATIENCE_MS) return false
        await sleep(LOCK_STEP_MS)
        waited += LOCK_STEP_MS
      }
    }
  } finally {
    await rm(draft, { force: true }).catch(passedOver)
  }
}

export async function releasePublish(publish: PublishFacts): Promise<void> {
  await rm(lockDraft(publish), { force: true })
  await rm(publish.nextIndex, { force: true })
  await rm(publish.keptIndex, { force: true })
  if (await ownsLock(publish)) await rm(publish.lockPath, { force: true })
}

async function kindAt(path: string): Promise<'absent' | 'folder' | 'other'> {
  try {
    return (await lstat(path)).isDirectory() ? 'folder' : 'other'
  } catch (error) {
    if (getErrnoCode(error) !== 'ENOENT' && getErrnoCode(error) !== 'ENOTDIR') throw error
    return 'absent'
  }
}

async function spelledOnDisk(checkout: string, path: string): Promise<string> {
  const parts: string[] = []
  for (const part of path.split(posix.sep)) {
    const folder = join(checkout, ...parts)
    const names = await readdir(folder).catch(passedOverAs<string[]>([]))
    let spelled = part
    if (!names.includes(part)) {
      const asked = await lstat(join(folder, part)).catch(passedOverAs(null))
      for (const name of names.filter(name => name.toLowerCase() === part.toLowerCase())) {
        const seen = await lstat(join(folder, name)).catch(passedOverAs(null))
        if (asked !== null && seen !== null && seen.ino === asked.ino && seen.dev === asked.dev) spelled = name
      }
    }
    parts.push(spelled)
  }
  return parts.join('/')
}

async function standingIn(checkout: string, path: string, leaving: ReadonlySet<string>): Promise<string | null> {
  const here = await kindAt(join(checkout, path))
  if (here !== 'absent') {
    const spelled = await spelledOnDisk(checkout, path)
    if (here === 'folder') return [...leaving].some(gone => gone.startsWith(`${spelled}/`)) ? null : spelled
    return leaving.has(spelled) ? null : spelled
  }
  for (let parent = posix.dirname(path); parent !== '.' && parent !== '/'; parent = posix.dirname(parent)) {
    const kind = await kindAt(join(checkout, parent))
    if (kind === 'folder') return null
    if (kind !== 'absent') {
      const spelled = await spelledOnDisk(checkout, parent)
      return leaving.has(spelled) ? null : spelled
    }
  }
  return null
}

async function overlapping(checkout: string, changes: readonly TreeChange[]): Promise<string[]> {
  const folded = new Set(changes.map(change => change.path))
  const overlap = new Set<string>()
  for (const dirty of await dirtyPaths(checkout)) {
    if (folded.has(dirty.path)) overlap.add(dirty.path)
    else if (changes.some(change => change.path.startsWith(`${dirty.path}/`) || dirty.path.startsWith(`${change.path}/`))) overlap.add(dirty.path)
  }
  const leaving = new Set(changes.filter(change => change.status === 'D').map(change => change.path))
  for (const change of changes) {
    if (change.status !== 'A' || overlap.has(change.path)) continue
    const standing = await standingIn(checkout, change.path, leaving)
    if (standing !== null) overlap.add(standing)
  }
  return [...overlap].sort()
}

export async function undoPublish(repository: string, publish: PublishFacts, targetHead: string, candidate: string): Promise<void> {
  if (!(await present(publish.keptIndex))) return
  if (publish.installed !== undefined && (await present(publish.indexPath)) && (await digestOf(publish.indexPath)) === publish.installed) {
    const back = `${publish.keptIndex}.back`
    await copyFile(publish.keptIndex, back)
    await renameWithWin32Retry(back, publish.indexPath)
  }
  const probe = `${publish.indexPath}.mercury-fold-probe-${randomUUID()}`
  try {
    await indexOfCommit(publish.checkout, probe, candidate)
    const offCandidate = await differingFrom(publish.checkout, probe)
    const written = (await changesBetween(repository, targetHead, candidate)).filter(change => !offCandidate.has(change.path))
    for (const change of written) if (change.status === 'A') await removeEntry(publish.checkout, change.path, change.newMode === GITLINK_MODE)
    const restored: string[] = []
    for (const change of written) {
      if (change.status !== 'A' && (change.status !== 'D' || !(await present(join(publish.checkout, change.path))))) restored.push(change.path)
    }
    await restoreFromIndex(publish.checkout, publish.keptIndex, restored)
  } finally {
    await rm(probe, { force: true }).catch(passedOver)
  }
}

async function refuse(publish: PublishFacts, reason: FoldReason, paths: string[], words: string): Promise<PublishOutcome> {
  await releasePublish(publish)
  return { refused: reason, paths, words }
}

function namedEntries(stderr: string): string[] {
  return [...stderr.matchAll(/(?:Entry|file) '([^']+)'/g)].map(match => match[1]!)
}

async function syncCheckout(run: PublishRun, publish: PublishFacts, gitDir: string): Promise<PublishOutcome> {
  const underWay = await operationUnderWay(gitDir)
  if (underWay !== null) return { refused: 'target_busy', paths: [], words: `${publish.checkout} is in the middle of ${underWay}` }
  run.journal('fold-sync', publish)
  if (!(await takeLock(publish))) return { refused: 'target_busy', paths: [], words: `${publish.lockPath} is held by another git process` }
  if ((await branchHead(run.repository, run.target)) !== run.targetHead) {
    await releasePublish(publish)
    return { moved: true }
  }
  const overlap = await overlapping(publish.checkout, await changesBetween(run.repository, run.targetHead, run.candidate))
  if (overlap.length > 0) return refuse(publish, 'target_overlap', overlap, `Uncommitted work in ${publish.checkout} overlaps the fold`)
  await copyFile(publish.indexPath, publish.keptIndex)
  await copyFile(publish.indexPath, publish.nextIndex)
  const rehearsal = await checkoutSyncs(publish.checkout, publish.nextIndex, run.targetHead, run.candidate, true)
  if (rehearsal.code !== 0) return refuse(publish, 'target_overlap', namedEntries(rehearsal.stderr), rehearsal.stderr.trim().split('\n')[0] ?? `git would not update ${publish.checkout}`)
  const synced = await checkoutSyncs(publish.checkout, publish.nextIndex, run.targetHead, run.candidate, false)
  if (synced.code !== 0) {
    await undoPublish(run.repository, publish, run.targetHead, run.candidate)
    return refuse(publish, 'target_overlap', namedEntries(synced.stderr), synced.stderr.trim().split('\n')[0] ?? `git could not update ${publish.checkout}`)
  }
  publish.installed = await digestOf(publish.nextIndex)
  run.journal('fold-index', publish)
  await renameWithWin32Retry(publish.nextIndex, publish.indexPath)
  run.journal('fold-cas', publish)
  if (!(await moveRef(run.repository, `refs/heads/${run.target}`, run.candidate, run.targetHead, `mercury fold: land lane ${run.laneId}`))) {
    await undoPublish(run.repository, publish, run.targetHead, run.candidate)
    await releasePublish(publish)
    return { moved: true }
  }
  run.journal('fold-unlock', publish)
  await releasePublish(publish)
  return { landed: true }
}

export async function publishCandidate(run: PublishRun): Promise<PublishOutcome> {
  if (await rebasedElsewhere(run.commonDir, run.target)) return { refused: 'target_busy', paths: [], words: `The branch ${run.target} is being rebased in one of its worktrees` }
  const checkout = await checkoutOfBranch(run.repository, run.target)
  const facts = checkout === null ? null : await worktreeFacts(checkout)
  if (checkout === null || facts === null) {
    run.journal('fold-cas')
    const moved = await moveRef(run.repository, `refs/heads/${run.target}`, run.candidate, run.targetHead, `mercury fold: land lane ${run.laneId}`)
    return moved ? { landed: true } : { moved: true }
  }
  return syncCheckout(run, publishPathsOf(facts.root, facts.indexPath, randomUUID()), facts.gitDir)
}
