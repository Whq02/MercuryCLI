import { mkdirSync, writeSync } from 'node:fs'
import { constants, enableCompileCache } from 'node:module'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { hostEnv } from '../../platform/environment/hostEnv.js'
import { passedOver } from '../../platform/errors/passedOver.js'
import { consoleNeedsUtf8Codepage } from '../../platform/host-os/terminal.js'
import { MISSING_CWD_LINE, cwdIsMissing } from '../../platform/node-runtime/nodePolicy.js'
import type { SplashLeft } from '../../platform/substrate/directSplash.js'

const STARTS_NOTHING = new Set(['auth', 'cloud', 'health', 'help', 'host', 'install', 'models', 'roster', 'sessions', 'trust', 'usage', 'version'])
const OUTLIVES_ITS_CALLER = new Set(['update', 'upgrade'])
const OWN_DOOR_VERBS = new Set(['acp', 'cloud', 'daemon', 'host'])

function sessionJobEntry(): Promise<typeof import('./sessionJobHold.js')> {
  const self = fileURLToPath(import.meta.url)
  return import(pathToFileURL(join(dirname(self), self.endsWith('.mjs') ? 'session-job.mjs' : 'sessionJobHold.ts')).href)
}

async function armCompileCache(home: string): Promise<void> {
  if (hostEnv().NODE_COMPILE_CACHE !== undefined || hostEnv().NODE_DISABLE_COMPILE_CACHE !== undefined) return
  try {
    const { compileCacheDirUsable } = await import('../../platform/node-runtime/compileCachePath.js')
    const dir = join(home, 'compile-cache')
    if (!compileCacheDirUsable(dir)) return
    mkdirSync(dir, { recursive: true })
    const enabled = enableCompileCache(dir)
    if (enabled.status === constants.compileCacheStatus.ENABLED) hostEnv().NODE_COMPILE_CACHE = enabled.directory ?? dir
  } catch (error) {
    passedOver(error)
  }
}

export async function preflight(): Promise<void> {
  let args = process.argv.slice(2)
  if (process.platform === 'win32' && args[0] === '--hold-session-job') return (await sessionJobEntry()).keepSessionJob(args[1])
  const { inspectSessionArgs, isInstallDryRunArgv, processDoorFlag, startsASession } = await import('../sessionArgs.js')
  const invocation = inspectSessionArgs(args)
  const { deleteFlagEnv, flagEnv } = await import('../../platform/substrate/flagRegistry.js')
  const waitedBy = flagEnv('MERCURY_WAITED_BY')
  deleteFlagEnv('MERCURY_WAITED_BY')
  if (process.platform === 'win32' && !invocation.outputRequest && !STARTS_NOTHING.has(invocation.command ?? '')) {
    const sessionJob = await sessionJobEntry()
    const refused = sessionJob.holdSessionJob()
    if (refused !== null) {
      writeSync(2, `Mercury did not start: it could not put itself in a process job of its own (${refused}). On Windows that job is how mercury trust and the cloud's yes tell this session's tool shells from your own terminal.\n`)
      process.exitCode = 1
      return
    }
    if (waitedBy !== undefined && !OUTLIVES_ITS_CALLER.has(invocation.command ?? '') && !(await sessionJob.endWithWaiters(waitedBy))) {
      process.exitCode = 1
      return
    }
  }
  const projectGiven = args[0] === '--project' || args[0]?.startsWith('--project=') === true
  if (projectGiven) {
    try {
      const { applyProjectRoot } = await import('./projectRoot.js')
      applyProjectRoot(process.argv)
    } catch (error) {
      const message = `Project root: ${error instanceof Error ? error.message : String(error)}`
      console.error(message)
      if (invocation.command === 'run' && (invocation.format === 'rows' || invocation.format === 'json')) {
        const { refusedOutcome } = await import('../../daemon/runner/refusalEnvelope.js')
        writeSync(1, `${JSON.stringify(refusedOutcome([message], 'load'))}\n`)
      }
      process.exitCode = 1
      return
    }
    args = process.argv.slice(2)
  }
  const verb = inspectSessionArgs(args)
  if (OWN_DOOR_VERBS.has(verb.command ?? '')) args = args.slice(verb.commandAt)
  if (cwdIsMissing()) {
    const { releaseLauncherFrame } = await import('../../platform/substrate/launcherFrame.js')
    releaseLauncherFrame()
    writeSync(2, `${MISSING_CWD_LINE}\n`)
    process.exitCode = 1
    return
  }
  await import('../../platform/environment/agyLaunchRoots.js')

  const env = hostEnv()
  const userHome = env.HOME || env.USERPROFILE
  const home = flagEnv('MERCURY_CONFIG_DIR', env) || flagEnv('MERCURY_HOME', env) || (userHome ? join(userHome, '.mercury') : null)
  const consoleWantsUtf8 = consoleNeedsUtf8Codepage() && flagEnv('MERCURY_WIN32_UTF8_PRESET', env) !== '1'
  const splashDelegated = flagEnv('MERCURY_SPLASH_DELEGATED', env) === '1'
  const cacheArmed = process.versions.bun === undefined && home !== null && !isInstallDryRunArgv()
  if (cacheArmed) {
    await armCompileCache(home)
  }
  if (splashDelegated) deleteFlagEnv('MERCURY_SPLASH_DELEGATED')
  const sessionEntry = () => (startsASession(invocation) && processDoorFlag(process.argv[2]) === undefined ? import('./window.js') : import('./app.js'))
  let splashLeft: SplashLeft | Promise<SplashLeft> | undefined
  if ((splashDelegated || args.length === 0) && process.stdout.isTTY && !projectGiven) {
    if (consoleWantsUtf8) {
      const { ensureWin32ConsoleUtf8 } = await import('../../platform/node-runtime/win32Console.js')
      ensureWin32ConsoleUtf8()
    }
    const { startDirectSplash } = await import('../../platform/substrate/directSplash.js')
    const splash = startDirectSplash({ delegated: splashDelegated })
    if (splash.verdict === 'started') {
      void sessionEntry()
        .then(async ({ loadDispatch, loadSession, loadSessionDoors }) => {
          await Promise.all([loadDispatch(), loadSessionDoors()]).finally(splash.ready)
          await loadSession()
        })
        .catch(passedOver)
      const [{ adoptLauncherAltHold }, { consumeSplashHandover }] = await Promise.all([import('../../screen/renderer/launcherAltHold.js'), import('../../platform/substrate/splashHandover.js')])
      const left = splash.settled.then(settled => {
        if (settled.verdict === 'cancel') process.exit(settled.code)
        adoptLauncherAltHold()
        return { typed: settled.typed, truecolor: consumeSplashHandover() }
      })
      splashLeft = (await splash.playsAlone) ? left : await left
    }
  }
  if (flagEnv('MERCURY_SPLASH_HANDOFF', env) === '1') splashLeft = { typed: '', truecolor: (await import('../../platform/substrate/splashHandover.js')).consumeSplashHandover() }

  const { applyBankedFlagSpellings } = await import('../../platform/substrate/argvSpellings.js')
  applyBankedFlagSpellings(process.argv)
  const { loadCompileCachePrune, loadDispatch } = args[0] === 'daemon' ? await import('./daemon.js') : args[0] === 'run' || args[0] === 'runner' ? await import('./runner.js') : await sessionEntry()
  if (cacheArmed && env.NODE_DISABLE_COMPILE_CACHE === undefined) {
    void loadCompileCachePrune()
      .then(({ pruneCompileCache }) => pruneCompileCache(home))
      .catch(passedOver)
  }
  const { dispatch } = await loadDispatch()
  return dispatch(args, invocation, consoleWantsUtf8, splashLeft)
}
