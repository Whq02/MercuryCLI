import { gitExe } from '../git.js'
import { execFileNoThrowWithCwd } from '../../processes/execFileNoThrow.js'
import { subprocessEnv } from '../../processes/subprocessEnv.js'

function noPromptEnv(): NodeJS.ProcessEnv {
  return { ...subprocessEnv(), GIT_TERMINAL_PROMPT: '0', GIT_ASKPASS: '' }
}

export async function runGit(
  args: string[],
  cwd: string,
  options?: { suppressPrompts?: boolean; env?: NodeJS.ProcessEnv },
): Promise<{ code: number; stdout: string; stderr: string }> {
  const result = await execFileNoThrowWithCwd(gitExe(), args, {
    cwd,
    ...(options?.suppressPrompts ? { env: { ...noPromptEnv(), ...options.env }, stdin: 'ignore' as const } : options?.env !== undefined ? { env: options.env } : {}),
  })
  return { code: result.code, stdout: result.stdout, stderr: result.stderr }
}
