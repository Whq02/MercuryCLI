import './noStartFolderLookup.js'
import { existsSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'
import { hostEnv } from '../../platform/environment/hostEnv.js'
import { passedOver } from '../../platform/errors/passedOver.js'
import { cwdIsMissing, evaluateNodeRuntime, nodeRefusalMessage } from '../../platform/node-runtime/nodePolicy.js'

hostEnv().COREPACK_ENABLE_AUTO_PIN = '0'

async function main(): Promise<void> {
  if (hostEnv().MERCURY_CLOUD_RELAY_SOCKET !== undefined) (await import('../../models/agent-host/remote/ownFilesOnly.js')).loadOnlyTheSentBuild()
  if (hostEnv().MERCURY_NODE_LIBRARIES !== undefined) (await import('../../platform/node-runtime/nodeLibraries.js')).adoptNodeLibraries()
  const decision = evaluateNodeRuntime(process.versions.node)
  if (decision.verdict !== 'supported') {
    console.error(nodeRefusalMessage(decision))
    process.exit(1)
  }
  const args = process.argv.slice(2)
  if (args[0] === '--tool-shell-parent') {
    const { runShellParentGuard } = await import('../../platform/shell/parentGuard.js')
    return runShellParentGuard()
  }
  if (args.length === 1 && args[0] === '--prewarm-install-cache') {
    const { warmActiveInstall } = await (await import('./app.js')).loadInstallLayout()
    await warmActiveInstall(process.argv[1]!, MACRO.VERSION)
    return
  }
  const runtimeVersion = args.length === 2 && args[0] === '--version' && args[1] === '--'
  if (!runtimeVersion && hostEnv().MERCURY_ENTRYPOINT === undefined && hostEnv().MERCURY_MOVED_FROM === undefined) {
    if ((await import('../../platform/update-channel/newMercuryNote.js')).notedCommand() !== null) {
      const { handsOverTo, startNewMercury } = await import('../../platform/update-channel/portOver.js')
      const command = handsOverTo()
      if (command !== null) process.exit(startNewMercury(command, args))
    }
  }
  if (runtimeVersion || (args.length === 1 && (args[0] === '--version' || args[0] === '-v' || args[0] === '-V' || args[0] === 'version'))) {
    const entry = process.argv[1]
    if (args.length === 1 && args[0] === '--version' && entry && basename(dirname(entry)) === MACRO.VERSION && existsSync(join(dirname(entry), '..', '.update.lock', 'pid'))) {
      try {
        const { settleActivationSmoke } = await (await import('./app.js')).loadInstallLayout()
        settleActivationSmoke(entry, MACRO.VERSION)
      } catch (error) {
        passedOver(error)
      }
    }
    console.log(`Mercury ${MACRO.VERSION}`)
    return
  }
  if (args[0] === '--local-engine') {
    const { loadLocalEngine } = await import('./app.js')
    const { runLocalEngine } = await loadLocalEngine()
    const code = await runLocalEngine(args.slice(1))
    if (code !== 0) process.exitCode = code
    return
  }
  const help = args[0] === 'help' || (args.length <= 2 && (args.at(-1) === '--help' || args.at(-1) === '-h'))
  if (help && !cwdIsMissing()) {
    const { showCommandHelp } = await import('./commandHelp.js')
    if (await showCommandHelp(args)) return
  }
  const { preflight } = await import('./preflight.js')
  return preflight()
}

async function startupFailed(error: unknown): Promise<void> {
  try {
    const { reportStartupFailure } = await import('./startupFailure.js')
    await reportStartupFailure(error)
  } catch (failure) {
    passedOver(failure)
    process.stderr.write(`MERCURY COULD NOT START\ncause: ${error instanceof Error ? error.stack || error.message : String(error)}\n`)
    process.exit(1)
  }
}

await main().catch(startupFailed)
