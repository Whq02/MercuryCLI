const LOADER_PATH = 'LD_LIBRARY_PATH'
const CARRIED = 'MERCURY_NODE_LIBRARIES'

function withoutEntry(value: string | undefined, entry: string): string | undefined {
  const parts = (value ?? '').split(':')
  const at = parts.lastIndexOf(entry)
  if (at === -1) return value
  parts.splice(at, 1)
  return parts.length === 0 ? undefined : parts.join(':')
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

export function withNodeLibraries(env: NodeJS.ProcessEnv, own: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const carried = own[CARRIED]
  if (!carried) return env
  const theirs = env[LOADER_PATH]
  return { ...env, [LOADER_PATH]: theirs ? `${theirs}:${carried}` : carried, [CARRIED]: carried }
}
