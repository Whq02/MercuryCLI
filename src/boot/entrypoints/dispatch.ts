import { writeSync } from 'node:fs'
import { featureReached } from '../../platform/substrate/featureReached.js'
import { passedOver } from '../../platform/errors/passedOver.js'
import type { SplashLeft } from '../../platform/substrate/directSplash.js'
import type { SplashTruecolorAnswer } from '../../platform/substrate/splashHandover.js'
import { answersInRows, readSessionOption, type inspectSessionArgs } from '../sessionArgs.js'

async function configsOn(): Promise<void> {
  const { enableConfigs } = await import('../../platform/settings/config.js')
  enableConfigs()
  const { applyStartupConfigEnvironment } = await import('../../platform/environment/settingsEnv.js')
  await applyStartupConfigEnvironment()
  const { configureGlobalAgents } = await import('../../platform/network/proxy.js')
  configureGlobalAgents()
}

async function tellTheBuiltInCommands(): Promise<void> {
  const { builtInCommandNames } = await import('../../commands/catalogue/commands.js')
  const { tellSessionStorageTheBuiltInCommands } = await import('../../sessions/transcripts/builtInCommands.js')
  tellSessionStorageTheBuiltInCommands(builtInCommandNames)
}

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
  splashTruecolor: SplashTruecolorAnswer | undefined,
  splashLeft: Promise<SplashLeft> | undefined,
): Promise<void> {
  const { flagEnv, stampFlagEnv } = await import('../../platform/substrate/flagRegistry.js')
  if (consoleWantsUtf8 && process.stdout.isTTY) {
    const { ensureWin32ConsoleUtf8 } = await import('../../platform/node-runtime/win32Console.js')
    ensureWin32ConsoleUtf8()
  }
  const takesTheTerminalOver =
    process.stdout.isTTY &&
    invocation.command !== 'run' &&
    !args.includes('-h') &&
    !args.includes('--help') &&
    !['daemon', 'acp', 'runner', 'host', 'cloud', 'tune', 'extension-api'].includes(args[0])
  const multiplexedWorktree =
    !invocation.runner &&
    readSessionOption(args, '--multiplex').present &&
    (readSessionOption(args, '-w').present || readSessionOption(args, '--worktree').present)
  const startsASession = (invocation.command === undefined || /\s/.test(invocation.command)) && !invocation.outputRequest
  const playsBeside = takesTheTerminalOver && startsASession && !multiplexedWorktree && !readSessionOption(args, '--draft').present ? splashLeft : undefined
  if (splashLeft !== undefined && playsBeside === undefined) splashTruecolor = (await splashLeft).truecolor
  if (flagEnv('MERCURY_ALT_HELD') === '1' && !takesTheTerminalOver) {
    const { releaseLauncherAltHoldNow } = await import('../../screen/renderer/launcherAltHold.js')
    releaseLauncherAltHoldNow()
  }
  const { profileCheckpoint } = await import('../startupProfiler.js')
  profileCheckpoint('cli_entry')
  const { armImagePack } = await import('../../platform/images/imagePackArm.js')
  armImagePack()
  const { registerBootDoors } = await import('../doors/registerDoors.js')
  registerBootDoors()
  const { setRunPreflightSignalWriter, setupGracefulShutdown } = await import('../../platform/processes/gracefulShutdown.js')
  setupGracefulShutdown()
  if (answersInRows(invocation)) {
    const { refusedOutcome } = await import('../../daemon/runner/refusalEnvelope.js')
    setRunPreflightSignalWriter(code => {
      const signal = code === 130 ? 'SIGINT' : code === 129 ? 'SIGHUP' : 'SIGTERM'
      const outcome = refusedOutcome([`mercury run stopped before the turn (${signal})`], 'interrupt', 'interrupted')
      writeSync(1, `${JSON.stringify(outcome)}\n`)
    })
  }
  const { fluxProbeEnabled } = await import('../../integrations/media-flux/fluxProbe.js')
  fluxProbeEnabled()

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
    const { readSettingsOnceForThisProcess } = await import('../../platform/settings/readOnce.js')
    readSettingsOnceForThisProcess()
    const { cloudCommand } = await import('../../commands/cloud/index.js')
    process.exitCode = await cloudCommand(cloudArgs)
    return
  }
  if (args[0] === 'daemon') {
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
  if (startsASession) {
    const input = await import('../earlyInput.js')
    if (playsBeside === undefined) settleDepth = input.startCapturingEarlyInput(true, splashTruecolor)
    else input.takeTerminalAfter(playsBeside)
  }
  profileCheckpoint('before_main_import')
  const session = await import('../main.js')
  profileCheckpoint('after_main_import')
  await settleDepth?.()
  profileCheckpoint('terminal_depth_settled')
  await session.main()
}
