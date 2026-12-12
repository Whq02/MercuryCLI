import { isUtf8 } from 'node:buffer'
import { lstat, mkdir, mkdtemp, readFile, readdir, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { pathToFileURL } from 'node:url'
import { ropeChanges } from '../../../integrations/lsp/ropeLane.js'
import type { LspRangeLike, WorkspaceEditLike } from '../../../integrations/lsp/workspaceEditApply.js'
import { checkReadPermissionForTool } from '../../../permissions/rules/filesystem.js'
import { sha256Hex } from '../../../platform/primitives/hash.js'
import { isENOENT } from '../../../platform/errors/errors.js'
import { toPosixSeparators } from '../../../platform/host-os/paths.js'
import { prepareApply, type PreparedApply } from './prepare.js'
import { displayPathFor, IGNORED_WALK_DIRS, MAX_LSP_FILE_BYTES } from './shared.js'
import type { OpEnv } from './types.js'

function modulePath(cwd: string, absolute: string): string {
  const path = relative(cwd, absolute)
  if (isAbsolute(path) || path.startsWith(`..${sep}`) || !path.endsWith('.py')) throw new Error('choose a .py file inside the workspace')
  return toPosixSeparators(path)
}

async function pythonSources(env: OpEnv, folder: string, source: string, local: boolean) {
  const copies = new Map<string, { sha: string; crlf: boolean }>()
  const context = env.context.getAppState().toolPermissionContext
  const store = async (path: string, text: string) => {
    const name = modulePath(env.cwd, path)
    const copy = join(folder, name)
    await mkdir(dirname(copy), { recursive: true })
    await writeFile(copy, text, { flag: 'wx' })
    copies.set(name, { sha: sha256Hex(text), crlf: text.includes('\r\n') })
  }
  await store(env.absolutePath, source)
  if (local) return copies
  const pending = [env.cwd]
  while (pending.length) {
    const dir = pending.pop()!
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      env.context.abortController?.signal.throwIfAborted()
      const path = join(dir, entry.name)
      if (path === env.absolutePath || path === folder || entry.name.startsWith('.') || IGNORED_WALK_DIRS.has(entry.name) || entry.name === '__pycache__' || entry.name === 'venv') continue
      if (!entry.isDirectory() && !(entry.isFile() && entry.name.endsWith('.py'))) continue
      const decision = checkReadPermissionForTool(env.tool, { filePath: path }, context)
      if (decision.behavior !== 'allow') throw new Error(`cannot check all Python callers without permission to read ${displayPathFor(env.cwd, path)}`)
      if (entry.isDirectory()) {
        pending.push(path)
        continue
      }
      const stats = await lstat(path)
      if (!stats.isFile() || stats.size > MAX_LSP_FILE_BYTES) throw new Error(`cannot analyse ${displayPathFor(env.cwd, path)} as a regular Python source file`)
      const bytes = await readFile(path)
      if (!isUtf8(bytes) || bytes.includes(0)) throw new Error(`Rope requires UTF-8 text: ${displayPathFor(env.cwd, path)}`)
      await store(path, bytes.toString('utf8'))
    }
  }
  return copies
}

export async function preparePython(env: OpEnv, source: string, operation: string, range: LspRangeLike, target?: string): Promise<PreparedApply> {
  const folder = await mkdtemp(join(tmpdir(), 'python-sources-'))
  try {
    if (!(await lstat(env.absolutePath)).isFile() || source.includes('\0')) throw new Error('select a regular Python source file')
    const file = modulePath(env.cwd, env.absolutePath)
    const destination = target ? modulePath(env.cwd, target) : undefined
    const copies = await pythonSources(env, folder, source, operation.startsWith('extract'))
    let create = false
    if (destination && target && !copies.has(destination)) {
      const directory = await realpath(dirname(target))
      modulePath(await realpath(env.cwd), join(directory, 'module.py'))
      if (checkReadPermissionForTool(env.tool, { filePath: target }, env.context.getAppState().toolPermissionContext).behavior !== 'allow') throw new Error('the destination is outside the permitted Python sources')
      try { await lstat(target) }
      catch (error) { if (!isENOENT(error)) throw error; create = true }
      if (!create) throw new Error('the destination exists but is not a regular workspace module; select a different .py file')
      await mkdir(dirname(join(folder, destination)), { recursive: true })
    }
    const changes = await ropeChanges(env.cwd, folder, { operation, file, target: destination, range, name: env.input.newName, value: env.input.value }, env.context.abortController?.signal)
    const edits: NonNullable<WorkspaceEditLike['changes']> = {}
    for (const [path, items] of Object.entries(changes)) {
      const copy = copies.get(path)
      if (!copy && (!create || path !== destination)) throw new Error('Rope edited a path outside the held Python sources')
      const uri = pathToFileURL(resolve(env.cwd, path)).href
      edits[uri] = copy?.crlf ? items.map(edit => ({ ...edit, newText: edit.newText.replace(/\r?\n/g, '\r\n') })) : items
    }
    if (destination && (!changes[destination]?.length || !changes[file]?.length)) throw new Error('Rope did not move a declaration between the requested modules; point at the name of a top-level declaration')
    const edit: WorkspaceEditLike = { changes: edits }
    if (create && target) edit.documentChanges = [{ kind: 'create', uri: pathToFileURL(target).href }]
    return await prepareApply(env, async snapshots => {
      for (const [path, text] of snapshots) {
        const copy = copies.get(modulePath(env.cwd, path))
        if (copy && copy.sha !== sha256Hex(text)) throw new Error(`${displayPathFor(env.cwd, path)} changed while Rope was planning; retry`)
      }
      return edit
    }, { synced: [env.absolutePath, source], allowCreate: create })
  } catch (error) {
    return { ok: false, reason: error instanceof Error ? error.message : String(error) }
  } finally {
    await rm(folder, { recursive: true, force: true })
  }
}
