import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { z } from 'zod/v4'
import { languageServerEnv } from '../../platform/processes/subprocessEnv.js'
import { passedOver } from '../../platform/errors/passedOver.js'
import { toPosixSeparators } from '../../platform/host-os/paths.js'
import { escapeForPowershellSingleQuotes } from '../../platform/shell/powershellLiteral.js'
import { bundledPythonInterpreter } from '../debugger/debugpyResolver.js'
import { selectPythonInterpreterAsync, type PythonEnvKind } from '../ide/pythonProject.js'
import type { LspRangeLike, LspTextEditLike } from './workspaceEditApply.js'
import ropeRequest from './ropeRequest.py' with { type: 'text' }

const root = join(dirname(fileURLToPath(import.meta.url)), 'vendor', 'rope')
const wheelList = join(root, 'wheels.json')
const point = z.object({ line: z.number().int().nonnegative(), character: z.number().int().nonnegative() })
const edit = z.object({ range: z.object({ start: point, end: point }), newText: z.string() })
const reply = z.union([z.object({ error: z.string() }), z.object({ missing: z.string(), pip: z.boolean() }), z.object({ changes: z.record(z.string(), z.array(edit)) })])

type RopeRequest = { operation: string; file: string; target?: string; range: LspRangeLike; name?: string; value?: string }

function ropeMissing(requirement: string, pip: boolean, command: string, kind: PythonEnvKind | 'pack'): string {
  if (kind === 'pack') return 'Rope did not load from the optional Rope pack; rebuild it or use an installed Rope'
  if (kind === 'bundled') return `Rope is not available to the Python Mercury ships, which cannot install packages. Install Python 3, then install ${requirement} into it`
  const program = toPosixSeparators(command)
  if (!pip) return `Rope is not available to ${program}, the Python Mercury ran for this project, which has no pip. Install pip into it, then install ${requirement} there`
  const runnable = /^[\w./:+=@~-]+$/.test(program) ? program : process.platform === 'win32' ? `& '${escapeForPowershellSingleQuotes(program)}'` : `'${program.replaceAll("'", "'\\''")}'`
  return `Rope is not available to ${program}, the Python Mercury ran for this project. Install it there: ${runnable} -m pip install ${requirement}`
}

export async function ropeChanges(cwd: string, folder: string, request: RopeRequest, signal?: AbortSignal): Promise<Record<string, LspTextEditLike[]>> {
  const bundled = existsSync(wheelList) ? bundledPythonInterpreter() : null
  let command: string
  let kind: PythonEnvKind | 'pack'
  const wheels: string[] = []
  if (bundled) {
    command = bundled
    kind = 'pack'
    const files = z.array(z.string()).nonempty().parse(JSON.parse(await readFile(wheelList, 'utf8')))
    for (const file of files) {
      if (basename(file) !== file || !file.endsWith('.whl')) throw new Error('invalid optional Rope pack; rebuild it or use an installed Rope')
      wheels.push(join(root, file))
    }
  } else {
    const interpreter = await selectPythonInterpreterAsync(cwd, signal)
    if (interpreter.state !== 'ok') throw new Error(`${interpreter.detail}. ${interpreter.remedy}`)
    command = interpreter.command
    kind = interpreter.envKind
  }
  const args = ['-I', '-B', '-X', 'utf8', ...(bundled ? ['-S'] : []), '-c', ropeRequest, ...wheels]
  const stdout = await new Promise<string>((resolve, reject) => {
    const child = execFile(command, args, {
      cwd: folder, env: languageServerEnv(), signal, windowsHide: true, timeout: 30_000, maxBuffer: 10_000_000, encoding: 'utf8',
    }, (error, output) => {
      if (error) reject(new Error(`the Python refactoring process did not finish (${error.code ?? error.signal ?? error.name}); check the Python environment and retry`))
      else resolve(output)
    })
    child.stdin?.on('error', passedOver)
    child.stdin?.end(JSON.stringify(request))
  })
  const result = reply.parse(JSON.parse(stdout))
  if ('missing' in result) throw new Error(ropeMissing(result.missing, result.pip, command, kind))
  if ('error' in result) throw new Error(result.error.replaceAll(folder, '.'))
  return result.changes
}
