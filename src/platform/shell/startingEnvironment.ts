import { getSessionEnvVars } from '../environment/sessionEnvVars.js'
import { subprocessEnv, toolShellEnv, withLoginExports } from '../processes/subprocessEnv.js'
import { scrubSessionEnvStamps } from '../substrate/envStamps.js'
import { loginExports } from './bash/shellSnapshot.js'
import { settledSystemShell } from './shellRecord.js'

export function startingEnvironment(overrides: NodeJS.ProcessEnv, loginShell: string | undefined, inheritSessionEnv: boolean): { env: NodeJS.ProcessEnv; scrubbed: string[] } {
  const base = inheritSessionEnv
    ? { env: subprocessEnv(), scrubbed: [] as string[] }
    : scrubSessionEnvStamps(subprocessEnv())
  const env = toolShellEnv(base.env, overrides)
  return { env: loginShell === undefined ? env : withLoginExports(env, loginExports(loginShell), base.scrubbed), scrubbed: base.scrubbed }
}

export function toolShellStartingEnv(): NodeJS.ProcessEnv {
  return startingEnvironment(Object.fromEntries(getSessionEnvVars()), settledSystemShell()?.path ?? '', false).env
}
