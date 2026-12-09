import { AsyncLocalStorage } from 'node:async_hooks'

const frozenEnv = new AsyncLocalStorage<NodeJS.ProcessEnv>()

export function hostEnv(): NodeJS.ProcessEnv {
  return frozenEnv.getStore() ?? process.env
}

export function withFrozenEnv<T>(env: NodeJS.ProcessEnv, fn: () => T): T {
  return frozenEnv.run(env, fn)
}
