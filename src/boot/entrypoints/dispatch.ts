import { writeSync } from 'node:fs'
import { featureReached } from '../../platform/substrate/featureReached.js'
import { passedOver } from '../../platform/errors/passedOver.js'
import type { SplashLeft } from '../../platform/substrate/directSplash.js'
import { processDoorFlag, type inspectSessionArgs, type ProcessDoorFlag } from '../sessionArgs.js'
import { configsOn, startDispatch, tellTheBuiltInCommands } from './dispatchStart.js'
import { dispatchSession } from './sessionDispatch.js'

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

const PROCESS_DOORS = {
  '--lsp-ts-sidecar': async ({ profileCheckpoint }) => {
    profileCheckpoint('route_lsp_ts_sidecar')
    const { runLspSidecarEntry } = await import('../../integrations/lsp/ts-sidecar/entry.js')
    return runLspSidecarEntry()
  },
  '--lsp-web-sidecar': async ({ profileCheckpoint }) => {
    profileCheckpoint('route_lsp_web_sidecar')
    const { runWebLspSidecarEntry } = await import('../../integrations/lsp/web-sidecar/entry.js')
    return runWebLspSidecarEntry()
  },
  '--mercury-host-job': async () => {
    await configsOn()
    await tellTheBuiltInCommands()
    const { runHostJob } = await import('../../models/hosting/worker.js')
    return runHostJob(process.argv[3] ?? '', process.argv[4] ?? '')
  },
  '--mercury-tcp-bridge': async ({ profileCheckpoint }) => {
    profileCheckpoint('route_tcp_bridge')
    const { runTcpBridgeEntry } = await import('../../daemon/tcp-bridge/entry.js')
    return runTcpBridgeEntry(process.argv.slice(3))
  },
} satisfies Record<ProcessDoorFlag, (started: Awaited<ReturnType<typeof startDispatch>>) => Promise<void>>

export async function dispatch(
  args: string[],
  invocation: ReturnType<typeof inspectSessionArgs>,
  consoleWantsUtf8: boolean,
  splashLeft: SplashLeft | Promise<SplashLeft> | undefined,
): Promise<void> {
  const started = await startDispatch(args, invocation, consoleWantsUtf8, splashLeft)
  const { profileCheckpoint } = started
  const door = processDoorFlag(process.argv[2])
  if (door !== undefined) return PROCESS_DOORS[door](started)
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
  return dispatchSession(args, started)
}
