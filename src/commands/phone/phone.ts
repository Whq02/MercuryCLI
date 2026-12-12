import { daemonControlRpc, daemonDir } from '../../daemon/control/controlSocket.js'
import type { PhoneDoorStateV1 } from '../../daemon/control/protocol.js'
import { rememberedPhoneReach } from '../../daemon/phone-door/away/index.ts'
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

export function closedWords(door: Extract<PhoneDoorStateV1, { state: 'closed' }>): string {
  const stopped = door.stopped ?? []
  const unanswered = door.unanswered ?? []
  const named = stopped.map(title => `“${title}”`).join(', ')
  const unknown = unanswered.map(title => `“${title}”`).join(', ')
  return [
    CLOSED,
    ...(stopped.length === 1 ? [`Stopped one chat that still had work running and no window open on its project: ${named}. What it had done is kept; open it to go on.`] : []),
    ...(stopped.length > 1 ? [`Stopped ${stopped.length} chats that still had work running and no window open on their projects: ${named}. What each had done is kept; open one to go on.`] : []),
    ...(unanswered.length === 1 ? [`Stopped one chat without knowing whether work was running in it, because its session did not answer in time: ${unknown}. What it had done is kept; open it to go on.`] : []),
    ...(unanswered.length > 1 ? [`Stopped ${unanswered.length} chats without knowing whether work was running in them, because their sessions did not answer in time: ${unknown}. What each had done is kept; open one to go on.`] : []),
    ...(door.heldElsewhere === undefined
      ? []
      : [`An earlier Mercury daemon of this home holds ${door.heldElsewhere === 1 ? 'one more chat' : `${door.heldElsewhere} more chats`} for the phone and lets ${door.heldElsewhere === 1 ? 'it' : 'them'} go within moments: one with work running is stopped, unless a window is open on its project.`]),
    ...(door.leftBehind ?? []),
  ].join('\n')
}

function reachLeftFor(folder: string): string {
  try {
    const address = rememberedPhoneReach(folder)
    return address === null ? '' : `\nIts Tailscale address ${address} will be checked when Mercury’s daemon next starts.`
  } catch (error) {
    return `\nWhether the door still has a Tailscale address could not be read (${errorMessage(error)}): it will be checked when Mercury’s daemon next starts.`
  }
}

async function offWithoutTheDaemon(why: string): Promise<string> {
  const folder = doorFolderIn(daemonDir())
  try {
    if (readDoorRecord(folder)?.on === true) writeDoorRecord(folder, { on: false })
  } catch (error) {
    return `Mercury’s daemon did not answer (${why}), and the door could not be turned off in its record (${errorMessage(error)}): it may open again when the daemon next starts. Type /phone off again.`
  }
  const port = doorPort()
  const reach = reachLeftFor(folder)
  if (!(await listensAt(port))) return `${CLOSED}${reach}`
  return `The phone’s door is turned off and stays closed when Mercury’s daemon next starts, but that daemon did not answer (${why}) and something still listens on port ${port}: /health says why.${reach}`
}

export const call: LocalCommandCall = async rawArg => {
  const word = rawArg.trim().toLowerCase()
  if (word !== '' && word !== 'on' && word !== 'off') return said('/phone opens the door for your phone and its set-up page; /phone off closes it.')
  if (word !== 'off' && !(await ensureOwnedDaemon())) return said('The phone’s door needs Mercury’s daemon, and it did not start: /health says why.')
  const reply = await daemonControlRpc({ op: SESSION_VERBS.phoneDoor.daemon.op, do: word === 'off' ? 'close' : 'open' }, { timeoutMs: ANSWER_WITHIN_MS })
  if (!reply.ok) return said(word === 'off' && (reply.code === 'ENOCONN' || reply.code === 'ETIMEOUT') ? await offWithoutTheDaemon(reply.error) : reply.error)
  if (reply.door.state === 'closed') return said(closedWords(reply.door))
  const shown = reply.door.setUp !== undefined && (await openBrowser(reply.door.setUp))
  return said(`The phone’s door is open at ${reply.door.address}${shown ? ' · the set-up page is open in your browser' : ` · open ${reply.door.address}/install.html to set a phone up`}${appAge(reply.door)}\n${STAYS_UP}`)
}
