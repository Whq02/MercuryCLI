import net from 'node:net'
import { passedOver } from '../../platform/errors/passedOver.js'
import { getSettingsFilePathForSource, readSettingsFileUncached } from '../../platform/settings/settings.js'
import { challenge, pairing, PAIRING_PATH } from './wire/pairing.ts'
import { readJson } from './wire/shape.ts'

export const DOOR_HOST = '127.0.0.1'
export const KEPT_BY_THE_VERSION_BEFORE = 'The phone’s door is open on this computer, kept by a Mercury daemon of the version before: it moves to this version when that daemon restarts.'

const PHONE_DOOR_PORT = 4126
const DOOR_ANSWERS_WITHIN_MS = 1500

export function phoneSettings(): { readonly app?: string; readonly port?: number } {
  const path = getSettingsFilePathForSource('userSettings')
  return (path === undefined ? null : readSettingsFileUncached(path).settings)?.phone ?? {}
}

export function doorPortOf(record: { readonly port: number | null } | null): number {
  return record?.port ?? PHONE_DOOR_PORT
}

export function listensAt(port: number): Promise<boolean> {
  return new Promise(resolve => {
    const probe = net.connect(port, DOOR_HOST)
    probe.once('connect', () => {
      probe.destroy()
      resolve(true)
    })
    probe.once('error', () => resolve(false))
  })
}

export async function aMercuryDoorAt(port: number): Promise<boolean> {
  try {
    const answer = await fetch(`http://${DOOR_HOST}:${port}${PAIRING_PATH}`, { signal: AbortSignal.timeout(DOOR_ANSWERS_WITHIN_MS) })
    const text = await answer.text()
    if (answer.status === 200) return readJson(pairing, text, 'pairing').ok
    return answer.status === 401 && readJson(challenge, text, 'pairing').ok
  } catch (error) {
    passedOver(error)
    return false
  }
}
