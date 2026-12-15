import { existsSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { RUNTIME_PACK_PATH } from '../update-channel/vendoredRuntime.js'

const LOADER_PATH = 'LD_LIBRARY_PATH'
const CARRIED = 'MERCURY_NODE_LIBRARIES'

function withoutEntry(value: string | undefined, entry: string): string | undefined {
  const parts = (value ?? '').split(':')
  const at = parts.lastIndexOf(entry)
  if (at === -1) return value
  parts.splice(at, 1)
  return parts.length === 0 ? undefined : parts.join(':')
}

export function adoptNodeLibraries(): void {
  const env: NodeJS.ProcessEnv = process.env
  const execPath: string = process.execPath
  const carried = env[CARRIED]
  if (!carried || !execPath.endsWith(`/${RUNTIME_PACK_PATH}/bin/node`)) return
  const own = join(dirname(dirname(execPath)), 'lib')
  if (own === carried || !existsSync(own)) return
  const kept = withoutEntry(env[LOADER_PATH], carried)
  env[LOADER_PATH] = kept === undefined ? own : `${kept}:${own}`
  env[CARRIED] = own
}

export function withoutNodeLibraries(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const carried = env[CARRIED]
  if (carried === undefined) return env
  const child = { ...env }
  delete child[CARRIED]
  const kept = withoutEntry(child[LOADER_PATH], carried)
  if (kept === undefined) delete child[LOADER_PATH]
  else child[LOADER_PATH] = kept
  return child
}

export function withNodeLibraries(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const own: NodeJS.ProcessEnv = process.env
  const carried = own[CARRIED]
  if (!carried) return env
  const theirs = env[LOADER_PATH]
  return { ...env, [LOADER_PATH]: theirs ? `${theirs}:${carried}` : carried, [CARRIED]: carried }
}
