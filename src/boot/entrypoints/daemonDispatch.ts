import { featureReached } from '../../platform/substrate/featureReached.js'
import type { SplashLeft } from '../../platform/substrate/directSplash.js'
import type { inspectSessionArgs } from '../sessionArgs.js'
import { configsOn, startDispatch, tellTheBuiltInCommands } from './dispatchStart.js'

export async function dispatch(
  args: string[],
  invocation: ReturnType<typeof inspectSessionArgs>,
  consoleWantsUtf8: boolean,
  splashLeft: SplashLeft | Promise<SplashLeft> | undefined,
): Promise<void> {
  const { profileCheckpoint } = await startDispatch(args, invocation, consoleWantsUtf8, splashLeft)
  profileCheckpoint('route_daemon')
  const { daemonControlEnabled, parseDaemonVerb } = await import('../../daemon/control/verbs.js')
  if (parseDaemonVerb(args.slice(1)).kind === 'run' && daemonControlEnabled()) {
    const { getProcessStartInstantAsync, getProcessStartTokenAsync } = await import('../../daemon/control/ownerWatch.js')
    void getProcessStartTokenAsync(process.pid)
    void getProcessStartInstantAsync(process.pid)
  }
  await configsOn()
  await tellTheBuiltInCommands()
  featureReached('verb', 'daemon')
  const { daemonMain } = await import('../../daemon/control/main.js')
  return daemonMain(args.slice(1))
}
