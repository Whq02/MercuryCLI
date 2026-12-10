import { writeSync } from 'node:fs'
import { featureReached } from '../../platform/substrate/featureReached.js'
import { passedOver } from '../../platform/errors/passedOver.js'
import type { SplashLeft } from '../../platform/substrate/directSplash.js'
import { readSessionOption, type inspectSessionArgs } from '../sessionArgs.js'
import { configsOn, startDispatch, tellTheBuiltInCommands } from './dispatchStart.js'

function refuseAcpArguments(given: string[]): never {
  const named = given.find(argument => argument !== '--login') ?? '--login'
  const help = named === '-h' || named === '--help'
  try {
    if (help) writeSync(1, 'Usage: mercury acp [--login]\n\nServe an editor over the Agent Client Protocol on stdio.\n  --login   Sign in from this terminal, then exit.\n')
    else writeSync(2, `error: unknown option '${named}'\n`)
  } catch (error) {
    passedOver(error)
  }
  process.exit(help ? 0 : 2)
}

export async function dispatch(
  args: string[],
  invocation: ReturnType<typeof inspectSessionArgs>,
  consoleWantsUtf8: boolean,
  splashLeft: SplashLeft | Promise<SplashLeft> | undefined,
): Promise<void> {
  const { stampFlagEnv, profileCheckpoint, multiplexedWorktree, opensASession, playsBeside, settledSplash } = await startDispatch(args, invocation, consoleWantsUtf8, splashLeft)

  if (process.argv[2] === '--lsp-ts-sidecar') {
    profileCheckpoint('route_lsp_ts_sidecar')
    const { runLspSidecarEntry } = await import('../../integrations/lsp/ts-sidecar/entry.js')
    return runLspSidecarEntry()
  }
  if (process.argv[2] === '--lsp-web-sidecar') {
    profileCheckpoint('route_lsp_web_sidecar')
    const { runWebLspSidecarEntry } = await import('../../integrations/lsp/web-sidecar/entry.js')
    return runWebLspSidecarEntry()
  }
  if (process.argv[2] === '--mercury-host-job') {
    await configsOn()
    await tellTheBuiltInCommands()
    const { runHostJob } = await import('../../models/hosting/worker.js')
    return runHostJob(process.argv[3] ?? '', process.argv[4] ?? '')
  }
  if (process.argv[2] === '--mercury-tcp-bridge') {
    profileCheckpoint('route_tcp_bridge')
    const { runTcpBridgeEntry } = await import('../../daemon/tcp-bridge/entry.js')
    return runTcpBridgeEntry(process.argv.slice(3))
  }
  if (args[0] === 'host') {
    await configsOn()
    await tellTheBuiltInCommands()
    featureReached('verb', 'host')
    const { hostCommand } = await import('../../commands/host/index.js')
    process.exitCode = await hostCommand(args.slice(1))
    return
  }
  if (args[0] === 'cloud') {
    const { takeSettingsFlags } = await import('../settingsFlags.js')
    const cloudArgs = takeSettingsFlags(args.slice(1))
    await configsOn()
    await tellTheBuiltInCommands()
    featureReached('verb', 'cloud')
    const { cloudCommand } = await import('../../commands/cloud/index.js')
    process.exitCode = await cloudCommand(cloudArgs)
    return
  }
  if (args[0] === 'acp') {
    profileCheckpoint('route_acp')
    const given = args.slice(1)
    if (given.length === 0) {
      await configsOn()
      await tellTheBuiltInCommands()
      featureReached('verb', 'acp')
      const { runAcpServer } = await import('../../integrations/acp/acpServer.js')
      return runAcpServer()
    }
    if (given.length === 1 && given[0] === '--login') {
      await configsOn()
      featureReached('verb', 'acp --login')
      const { runAcpLoginScreen } = await import('../../integrations/acp/acpLoginScreen.js')
      return runAcpLoginScreen()
    }
    refuseAcpArguments(given)
  }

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
