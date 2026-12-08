import './noStartFolderLookup.js'
import { hostEnv } from '../../platform/environment/hostEnv.js'
import { passedOver } from '../../platform/errors/passedOver.js'
import { evaluateNodeRuntime, nodeRefusalMessage } from '../../platform/node-runtime/nodePolicy.js'

hostEnv().COREPACK_ENABLE_AUTO_PIN = '0'

async function main(): Promise<void> {
  if (process.versions.bun === undefined) {
    const decision = evaluateNodeRuntime(process.versions.node)
    if (decision.verdict !== 'supported') {
      console.error(nodeRefusalMessage(decision))
      process.exit(1)
    }
  }
  const args = process.argv.slice(2)
  if (args[0] === '--tool-shell-parent') {
    const { runShellParentGuard } = await import('../../platform/shell/parentGuard.js')
    return runShellParentGuard()
  }
  const runtimeVersion = args.length === 2 && args[0] === '--version' && args[1] === '--'
  if (runtimeVersion || (args.length === 1 && (args[0] === '--version' || args[0] === '-v' || args[0] === '-V' || args[0] === 'version'))) {
    const { featureReached } = await import('../../platform/substrate/featureReached.js')
    featureReached('verb', args[0] === 'version' ? 'version' : '--version')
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
  const { preflight } = await import('./preflight.js')
  return preflight()
}

async function startupFailed(error: unknown): Promise<void> {
  try {
    const { releaseLauncherFrame } = await import('../../platform/substrate/launcherFrame.js')
    releaseLauncherFrame()
  } catch (failure) {
    passedOver(failure)
  }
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
