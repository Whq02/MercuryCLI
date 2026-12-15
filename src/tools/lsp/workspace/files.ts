import { readdir, stat, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { relativeKey, standsInside } from '../../../platform/host-os/paths.js'
import { IGNORED_WALK_DIRS } from '../mercury-ops/shared.js'

export type ReadScope = { allow?: (file: string) => boolean; signal?: AbortSignal }

export function inside(root: string, file: string): boolean {
  return root === file || standsInside(root, file)
}

const ignored = new Set([...IGNORED_WALK_DIRS, '.mercury', 'vendor', 'target', 'venv', '.venv', '.tox', '.hg', '.svn', '__pycache__', '.mypy_cache', '.pytest_cache', '.next', '.yarn'])

export async function workspaceFiles(root: string, wanted: (name: string) => boolean, scope: ReadScope, gaps: string[]): Promise<string[]> {
  const files: string[] = []
  const pending = [root]
  while (pending.length) {
    scope.signal?.throwIfAborted()
    const dir = pending.pop()!
    if (scope.allow && !scope.allow(dir)) {
      gaps.push(`directory not readable: ${relativeKey(root, dir) || '.'}`)
      continue
    }
    try {
      for (const entry of await readdir(dir, { withFileTypes: true })) {
        if (entry.isDirectory() && !ignored.has(entry.name)) pending.push(join(dir, entry.name))
        if (entry.isFile() && wanted(entry.name)) files.push(join(dir, entry.name))
      }
    } catch {
      gaps.push(`could not list ${relativeKey(root, dir) || '.'}`)
    }
  }
  return files.sort()
}

export async function readWorkspaceText(file: string, scope: ReadScope): Promise<string> {
  scope.signal?.throwIfAborted()
  if (scope.allow && !scope.allow(file)) throw new Error('read permission required')
  const info = await stat(file)
  if (!info.isFile() || info.size > 2_000_000) throw new Error('not a regular file under 2 MB')
  return readFile(file, { encoding: 'utf8', signal: scope.signal })
}
