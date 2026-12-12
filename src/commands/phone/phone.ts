import { daemonControlRpc, daemonDir } from '../../daemon/control/controlSocket.js'
import type { PhoneDoorStateV1 } from '../../daemon/control/protocol.js'
import { doorPort, listensAt } from '../../daemon/phone-door/place.ts'
import { doorFolderIn, readDoorRecord, writeDoorRecord } from '../../daemon/phone-door/record.ts'
import { SESSION_VERBS } from '../../daemon/runner-wire/sessionVerbs.js'
import { ensureOwnedDaemon } from '../../daemon/switchboard/ensureDaemon.js'
import { errorMessage } from '../../platform/errors/errors.js'
import { openBrowser } from '../../platform/host-os/browser.js'
import type { LocalCommandCall } from '../catalogue/command.js'

const ANSWER_WITHIN_MS = 20_000
const CLOSED = 'The phone’s door is closed.'
const STAYS_UP = 'While the door is open and a phone is paired, Mercury’s daemon stays up after the last window closes.'

const said = (value: string) => ({ type: 'text' as const, value })

function appAge(door: Extract<PhoneDoorStateV1, { state: 'open' }>): string {
  return door.appTakenAt === null ? '' : ` · serving the app as it was at ${new Date(door.appTakenAt).toLocaleTimeString()}; type /phone again after you rebuild it`
}

async function offWithoutTheDaemon(why: string): Promise<string> {
  const folder = doorFolderIn(daemonDir())
  try {
    if (readDoorRecord(folder)?.on === true) writeDoorRecord(folder, { on: false })
  } catch (error) {
    return `Mercury’s daemon did not answer (${why}), and the door could not be turned off in its record (${errorMessage(error)}): it may open again when the daemon next starts. Type /phone off again.`
  }
  const port = doorPort()
  if (!(await listensAt(port))) return CLOSED
  return `The phone’s door is turned off and stays closed when Mercury’s daemon next starts, but that daemon did not answer (${why}) and something still listens on port ${port}: /health says why.`
}

export const call: LocalCommandCall = async rawArg => {
  const word = rawArg.trim().toLowerCase()
  if (word !== '' && word !== 'on' && word !== 'off') return said('/phone opens the door for your phone and its set-up page; /phone off closes it.')
  if (word !== 'off' && !(await ensureOwnedDaemon())) return said('The phone’s door needs Mercury’s daemon, and it did not start: /health says why.')
  const reply = await daemonControlRpc({ op: SESSION_VERBS.phoneDoor.daemon.op, do: word === 'off' ? 'close' : 'open' }, { timeoutMs: ANSWER_WITHIN_MS })
  if (!reply.ok) return said(word === 'off' && (reply.code === 'ENOCONN' || reply.code === 'ETIMEOUT') ? await offWithoutTheDaemon(reply.error) : reply.error)
  if (reply.door.state === 'closed') return said([CLOSED, ...(reply.door.leftBehind ?? [])].join('\n'))
  const shown = reply.door.setUp !== undefined && (await openBrowser(reply.door.setUp))
  return said(`The phone’s door is open at ${reply.door.address}${shown ? ' · the set-up page is open in your browser' : ` · open ${reply.door.address}/install.html to set a phone up`}${appAge(reply.door)}\n${STAYS_UP}`)
}
