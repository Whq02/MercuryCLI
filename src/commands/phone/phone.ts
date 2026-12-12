import { daemonControlRpc } from '../../daemon/control/controlSocket.js'
import type { PhoneDoorStateV1 } from '../../daemon/control/protocol.js'
import { SESSION_VERBS } from '../../daemon/runner-wire/sessionVerbs.js'
import { ensureOwnedDaemon } from '../../daemon/switchboard/ensureDaemon.js'
import { openBrowser } from '../../platform/host-os/browser.js'
import type { LocalCommandCall } from '../catalogue/command.js'

const ANSWER_WITHIN_MS = 20_000

const said = (value: string) => ({ type: 'text' as const, value })

function appAge(door: Extract<PhoneDoorStateV1, { state: 'open' }>): string {
  return door.appTakenAt === null ? '' : ` · serving the app as it was at ${new Date(door.appTakenAt).toLocaleTimeString()}; type /phone again after you rebuild it`
}

export const call: LocalCommandCall = async rawArg => {
  const word = rawArg.trim().toLowerCase()
  if (word !== '' && word !== 'on' && word !== 'off') return said('/phone opens the door for your phone and its set-up page; /phone off closes it.')
  if (word !== 'off' && !(await ensureOwnedDaemon())) return said('The phone’s door needs Mercury’s daemon, and it did not start: /health says why.')
  const reply = await daemonControlRpc({ op: SESSION_VERBS.phoneDoor.daemon.op, do: word === 'off' ? 'close' : 'open' }, { timeoutMs: ANSWER_WITHIN_MS })
  if (!reply.ok) return said(reply.code === 'ENOCONN' && word === 'off' ? 'The phone’s door is closed.' : reply.error)
  if (reply.door.state === 'closed') return said(['The phone’s door is closed.', ...(reply.door.leftBehind ?? [])].join('\n'))
  const shown = reply.door.setUp !== undefined && (await openBrowser(reply.door.setUp))
  return said(`The phone’s door is open at ${reply.door.address}${shown ? ' · the set-up page is open in your browser' : ` · open ${reply.door.address}/install.html to set a phone up`}${appAge(reply.door)}`)
}
