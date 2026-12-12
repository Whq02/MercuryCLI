import { startTimeout } from '../../../platform/async/timers.js'
import { markConsoleLent, markConsoleReturned } from '../../../platform/processes/process.js'
import { drainStdin, returnPressedWhileLent } from '../../renderer/instance/stdin.js'
import { CURSOR_HOME, ERASE_SCREEN } from '../../../platform/terminal/csi.js'
import instances from '../../renderer/instances.js'

type LentStreams = { stdin?: NodeJS.ReadStream; stdout?: NodeJS.WriteStream }

const RETURN_TO_MERCURY_WORDS = 'Press Enter to return to Mercury…'

export async function showSignInAddressLine(address: string, streams: LentStreams = {}): Promise<boolean> {
  const stdin = streams.stdin ?? process.stdin
  const stdout = streams.stdout ?? process.stdout
  const instance = instances.get(stdout)
  if (!stdin.isTTY || !stdout.isTTY || instance === undefined) return false

  await instance.awaitTerminalQueries()
  if (instance.isPaused) return false
  drainStdin(stdin)
  markConsoleLent()
  instance.enterAlternateScreen()
  try {
    const line = `\n${address}\n\n${RETURN_TO_MERCURY_WORDS} `
    stdout.write(line)
    await returnPressedWhileLent.call(instance, () => {
      stdout.write(ERASE_SCREEN + CURSOR_HOME + line)
    })
    return true
  } finally {
    instance.exitAlternateScreen()
    const release = startTimeout(() => {
      markConsoleReturned()
    }, 100)
    release.unref?.()
  }
}
