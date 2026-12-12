import { daemonControlRpc, daemonDir } from '../../daemon/control/controlSocket.js'
import { subscribeDaemonHandshake } from '../../daemon/control/handshake.js'
import { PHONE_GLANCE_MS, phoneGlance, type PhoneGlance } from '../../daemon/phone-door/glance.js'
import { otherEndIsNamedHere } from '../../daemon/phone-door/otherEnd.js'
import { agreedOn, doorFolderIn, doorRecordPath } from '../../daemon/phone-door/record.js'
import { SESSION_VERBS } from '../../daemon/runner-wire/sessionVerbs.js'
import { startTimeout, stopTimeout } from '../../platform/async/timers.js'
import { passedOver } from '../../platform/errors/passedOver.js'
import { subscribeStorageFile } from '../../sessions/transcripts/fileWatch.js'

async function readGlance(): Promise<PhoneGlance | null> {
  try {
    const answer = await daemonControlRpc({ op: SESSION_VERBS.phoneDoor.daemon.op, do: 'act', name: 'serve-glance' }, { timeoutMs: 3000 })
    if (answer.ok && answer.door.state === 'open') return phoneGlance.safeParse(answer.result).data ?? null
  } catch (error) {
    passedOver(error)
  }
  return null
}

export function followPhoneGlance(visible: boolean, show: (state: PhoneGlance['reach'] | null) => void): (() => void) | undefined {
  if (!otherEndIsNamedHere()) return
  const folder = doorFolderIn(daemonDir())
  let timer: ReturnType<typeof startTimeout> | undefined
  let generation = 0
  const stop = () => {
    generation++
    if (timer) stopTimeout(timer)
  }
  const read = async () => {
    stop()
    const current = generation
    let on = false
    try {
      on = agreedOn(folder)
    } catch (error) {
      passedOver(error)
    }
    if (!on || !visible) return show(on ? 'unreachable' : null)
    const seen = await readGlance()
    if (generation !== current) return
    const age = seen ? Date.now() - seen.at : 0
    const fresh = seen !== null && age >= 0 && age < PHONE_GLANCE_MS
    show(fresh ? seen.reach : 'unreachable')
    timer = startTimeout(() => void read(), PHONE_GLANCE_MS - (fresh ? age : 0))
  }
  const unsubscribe = subscribeStorageFile(doorRecordPath(folder), () => void read())
  const stopHandshake = visible ? subscribeDaemonHandshake(() => void read()) : undefined
  void read()
  return () => {
    stopHandshake?.()
    stop()
    unsubscribe()
  }
}
