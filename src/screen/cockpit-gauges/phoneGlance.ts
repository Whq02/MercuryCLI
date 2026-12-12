import { subscribeDaemonHandshake } from '../../daemon/control/handshake.js'
import { PHONE_GLANCE_MS, phoneGlance, type PhoneGlance } from '../../daemon/phone-door/glance.js'
import { otherEndIsNamedHere } from '../../daemon/phone-door/otherEnd.js'
import { askTheDoorKeeper } from '../../daemon/phone-door/keeper.js'
import { agreedOn, doorRecordPath, familyDoorFolder } from '../../daemon/phone-door/record.js'
import { startTimeout, stopTimeout } from '../../platform/async/timers.js'
import { passedOver } from '../../platform/errors/passedOver.js'
import { subscribeStorageFile } from '../../sessions/transcripts/fileWatch.js'

type Paint = (state: PhoneGlance['reach'] | null) => void

export async function readPhoneGlance(paint: Paint): Promise<number> {
  try {
    const answer = await askTheDoorKeeper({ do: 'act', name: 'serve-glance' }, 3000)
    if (!answer.ok) {
      if (answer.code === 'EUNKNOWN' || answer.code === 'ENOTSUP' || answer.code === 'EREFUSED') paint(null)
    } else {
      const seen = phoneGlance.safeParse(answer.result)
      if (answer.door.state === 'closed' || !seen.success) paint(null)
      else {
        const age = Date.now() - seen.data.at
        if (age >= 0 && age < PHONE_GLANCE_MS) {
          paint(seen.data.reach)
          return PHONE_GLANCE_MS - age
        }
      }
    }
  } catch (error) {
    passedOver(error)
  }
  return PHONE_GLANCE_MS
}

export function followPhoneGlance(visible: boolean, show: Paint): (() => void) | undefined {
  if (!otherEndIsNamedHere()) return
  const folder = familyDoorFolder()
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
    if (!on) return show(null)
    if (!visible) return
    const delay = await readPhoneGlance(state => {
      if (generation === current) show(state)
    })
    if (generation === current) timer = startTimeout(() => void read(), delay)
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
