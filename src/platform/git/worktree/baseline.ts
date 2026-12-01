import { randomUUID } from 'node:crypto'
import { copyFile, readFile, rm, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { logForDebugging } from '../../logs/debugLog.js'
import { passedOver } from '../../errors/passedOver.js'
import { runGit } from './git.js'

const BASELINE_FILENAME = 'WORKTREE_BASE'
const TARGET_FILENAME = 'WORKTREE_TARGET'
const SPAWN_TREE_FILENAME = 'WORKTREE_SPAWN_TREE'
const OBJECT_ID = /^[0-9a-fA-F]{7,64}$/

export async function resolveWorktreeAdminDir(
  worktreePath: string,
  options?: { throwOnReadError?: boolean },
): Promise<string | null> {
  try {
    const content = (await readFile(join(worktreePath, '.git'), 'utf8')).trim()
    if (!content.startsWith('gitdir:')) return null
    return resolve(worktreePath, content.slice('gitdir:'.length).trim())
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code
    if (code === 'ENOENT' || code === 'ENOTDIR' || code === 'EISDIR') return null
    if (options?.throwOnReadError) throw error
    passedOver(error)
    return null
  }
}

async function readAdminFact(worktreePath: string, name: string): Promise<string | null> {
  const adminDir = await resolveWorktreeAdminDir(worktreePath, { throwOnReadError: true })
  if (adminDir === null) return null
  try {
    return (await readFile(join(adminDir, name), 'utf8')).trim()
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code
    if (code === 'ENOENT' || code === 'ENOTDIR') return null
    throw error
  }
}

export async function writeWorktreeBaseline(worktreePath: string, sha: string): Promise<void> {
  const adminDir = await resolveWorktreeAdminDir(worktreePath, { throwOnReadError: true })
  if (adminDir === null) {
    logForDebugging(`worktree baseline not written: no admin dir for ${worktreePath}`)
    return
  }
  await writeFile(join(adminDir, BASELINE_FILENAME), sha)
}

export async function readWorktreeBaseline(worktreePath: string): Promise<string | null> {
  const recorded = await readAdminFact(worktreePath, BASELINE_FILENAME)
  return recorded !== null && OBJECT_ID.test(recorded) ? recorded : null
}

export async function writeWorktreeTarget(worktreePath: string, branch: string): Promise<void> {
  const adminDir = await resolveWorktreeAdminDir(worktreePath, { throwOnReadError: true })
  if (adminDir === null) return
  await writeFile(join(adminDir, TARGET_FILENAME), `${branch}\n`)
}

export async function readWorktreeTarget(worktreePath: string): Promise<string | null> {
  const recorded = await readAdminFact(worktreePath, TARGET_FILENAME)
  return recorded === null || recorded === '' ? null : recorded
}

export async function writeWorktreeSpawnTree(worktreePath: string): Promise<void> {
  const adminDir = await resolveWorktreeAdminDir(worktreePath)
  if (adminDir === null) return
  const asSpawned = join(adminDir, `index.spawn-${randomUUID()}`)
  try {
    await copyFile(join(adminDir, 'index'), asSpawned)
    const env = { GIT_INDEX_FILE: asSpawned }
    const staged = await runGit(['add', '--all'], worktreePath, { env })
    const tree = staged.code === 0 ? await runGit(['write-tree'], worktreePath, { env }) : staged
    if (tree.code !== 0 || !OBJECT_ID.test(tree.stdout.trim())) {
      logForDebugging(`worktree spawn tree not written for ${worktreePath}: ${tree.stderr.trim()}`)
      return
    }
    await writeFile(join(adminDir, SPAWN_TREE_FILENAME), `${tree.stdout.trim()}\n`)
  } catch (error) {
    logForDebugging(`worktree spawn tree not written for ${worktreePath}: ${String(error)}`)
  } finally {
    await rm(asSpawned, { force: true }).catch(passedOver)
  }
}

export async function readWorktreeSpawnTree(worktreePath: string): Promise<string | null> {
  const recorded = await readAdminFact(worktreePath, SPAWN_TREE_FILENAME)
  return recorded !== null && OBJECT_ID.test(recorded) ? recorded : null
}
