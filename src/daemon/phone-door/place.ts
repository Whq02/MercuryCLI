import net from 'node:net'
import { getSettingsFilePathForSource, readSettingsFileUncached } from '../../platform/settings/settings.js'

export const DOOR_HOST = '127.0.0.1'

const PHONE_DOOR_PORT = 4126

export function phoneSettings(): { readonly app?: string; readonly port?: number } {
  const path = getSettingsFilePathForSource('userSettings')
  return (path === undefined ? null : readSettingsFileUncached(path).settings)?.phone ?? {}
}

export function doorPort(): number {
  return phoneSettings().port ?? PHONE_DOOR_PORT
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
