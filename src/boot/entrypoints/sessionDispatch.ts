import type { SplashLeft } from '../../platform/substrate/directSplash.js'
import { readSessionOption, type inspectSessionArgs } from '../sessionArgs.js'
import { configsOn, startDispatch } from './dispatchStart.js'

export async function dispatchSession(args: string[], started: Awaited<ReturnType<typeof startDispatch>>): Promise<void> {
  const { stampFlagEnv, profileCheckpoint, multiplexedWorktree, opensASession, playsBeside, settledSplash } = started
  if (multiplexedWorktree) {
    await configsOn()
    const { execIntoTmuxWorktree } = await import('../../platform/git/worktree/worktree.js')
    const outcome = await execIntoTmuxWorktree(args)
    if (outcome.handled) return
    if (outcome.error) {
      console.error(outcome.error)
      process.exit(1)
    }
  }
  if (readSessionOption(args, '--lean').present) stampFlagEnv('MERCURY_BARE', '1')
  let settleDepth: (() => Promise<void>) | undefined
  if (opensASession) {
    const input = await import('../earlyInput.js')
    if (playsBeside === undefined) settleDepth = input.startCapturingEarlyInput(true, settledSplash?.truecolor, settledSplash?.typed)
    else input.takeTerminalAfter(playsBeside)
  }
  profileCheckpoint('before_main_import')
  const session = await import('../main.js')
  profileCheckpoint('after_main_import')
  await settleDepth?.()
  profileCheckpoint('terminal_depth_settled')
  await session.main()
}

export async function dispatch(
  args: string[],
  invocation: ReturnType<typeof inspectSessionArgs>,
  consoleWantsUtf8: boolean,
  splashLeft: SplashLeft | Promise<SplashLeft> | undefined,
): Promise<void> {
  return dispatchSession(args, await startDispatch(args, invocation, consoleWantsUtf8, splashLeft))
}
