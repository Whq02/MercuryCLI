import { startTimeout } from '../../../platform/async/timers.js'
import { markConsoleLent, markConsoleReturned } from '../../../platform/processes/process.js'
import { drainStdin, returnPressedWhileLent } from '../../renderer/instance/stdin.js'
import { CURSOR_HOME, ERASE_SCREEN } from '../../renderer/termio/csi.js'
import instances from '../../renderer/instances.js'

type LentStreams = { stdin?: NodeJS.ReadStream; stdout?: NodeJS.WriteStream }
type LentInstance = NonNullable<ReturnType<typeof instances.get>>

const RETURN_TO_MERCURY_WORDS = 'Press Enter to return to Mercury…'

export async function lendTerminal<T>(
  during: (stdout: NodeJS.WriteStream, instance: LentInstance) => T | Promise<T>,
  options: LentStreams = {},
): Promise<{ value: T } | null> {
  const stdin = options.stdin ?? process.stdin
  const stdout = options.stdout ?? process.stdout
  const instance = instances.get(stdout)
  if (!stdin.isTTY || !stdout.isTTY || instance === undefined) return null

  await instance.awaitTerminalQueries()
  if (instance.isPaused) return null
  drainStdin(stdin)
  markConsoleLent()
  instance.enterAlternateScreen()
  try {
    const value = during(stdout, instance)
    return { value: value instanceof Promise ? await value : value }
  } finally {
    instance.exitAlternateScreen()
    const release = startTimeout(() => {
      markConsoleReturned()
    }, 100)
    release.unref?.()
  }
}

export async function showSignInAddressLine(address: string, streams: LentStreams = {}): Promise<boolean> {
  const shown = await lendTerminal(async (stdout, instance) => {
    const line = `\n${address}\n\n${RETURN_TO_MERCURY_WORDS} `
    stdout.write(line)
    await returnPressedWhileLent.call(instance, () => {
      stdout.write(ERASE_SCREEN + CURSOR_HOME + line)
    })
  }, streams)
  return shown !== null
}
