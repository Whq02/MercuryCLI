import { writeSync } from 'node:fs'
import type { SplashLeft } from '../../platform/substrate/directSplash.js'
import { answersInRows, readSessionOption, startsASession, type inspectSessionArgs } from '../sessionArgs.js'

export async function configsOn(): Promise<void> {
  const { enableConfigs } = await import('../../platform/settings/config.js')
  enableConfigs()
  const { applyStartupConfigEnvironment } = await import('../../platform/environment/settingsEnv.js')
  await applyStartupConfigEnvironment()
  const { configureGlobalAgents } = await import('../../platform/network/proxy.js')
  configureGlobalAgents()
}

export async function tellTheBuiltInCommands(): Promise<void> {
  const { builtInCommandNames } = await import('../../commands/catalogue/builtInCommandNames.js')
  const { tellSessionStorageTheBuiltInCommands } = await import('../../sessions/transcripts/builtInCommands.js')
  tellSessionStorageTheBuiltInCommands(builtInCommandNames)
}

export async function startDispatch(
  args: string[],
  invocation: ReturnType<typeof inspectSessionArgs>,
  consoleWantsUtf8: boolean,
  splashLeft: SplashLeft | Promise<SplashLeft> | undefined,
) {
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
  const opensASession = startsASession(invocation)
  const canPlayBeside = takesTheTerminalOver && opensASession && !multiplexedWorktree && !readSessionOption(args, '--draft').present
  const playsBeside = canPlayBeside && splashLeft instanceof Promise ? splashLeft : undefined
  const settledSplash = playsBeside === undefined && splashLeft !== undefined ? await splashLeft : undefined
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
      const signal = code === 130 ? 'SIGINT' : code === 129 ? 'SIGHUP' : code === 149 ? 'SIGBREAK' : 'SIGTERM'
      const outcome = refusedOutcome([`mercury run stopped before the turn (${signal})`], 'interrupt', 'interrupted')
      writeSync(1, `${JSON.stringify(outcome)}\n`)
    })
  }
  const { fluxProbeEnabled } = await import('../../integrations/media-flux/fluxProbe.js')
  fluxProbeEnabled()
  return { stampFlagEnv, profileCheckpoint, multiplexedWorktree, opensASession, playsBeside, settledSplash }
}
