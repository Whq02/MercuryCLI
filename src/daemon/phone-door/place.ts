import net from 'node:net'
import { join } from 'node:path'
import { familyHomes } from '../../platform/profiles/profiles.js'
import { getSettingsFilePathForSource, readSettingsFileUncached } from '../../platform/settings/settings.js'

export const DOOR_HOST = '127.0.0.1'

const PHONE_DOOR_PORT = 4126
const HELD_UNANSWERED_MS = 1000

export function phoneSettings(): { readonly app?: string; readonly port?: number } {
  const path = getSettingsFilePathForSource('userSettings')
  return (path === undefined ? null : readSettingsFileUncached(path).settings)?.phone ?? {}
}

export function selectedPhoneApp(requested: string | undefined, current: string | undefined, previous: string | null | undefined): string | null {
  if (requested !== undefined) return requested.trim() || null
  const local = current?.trim() || null
  if (!previous || previous === local) return local
  for (const member of familyHomes()) {
    if (member.offTheList) continue
    const file = join(member.home, 'settings.json')
    if (readSettingsFileUncached(file).settings?.phone?.app?.trim() === previous) return previous
  }
  return local
}

export function doorPortOf(record: { readonly port: number | null } | null): number {
  return record?.port ?? PHONE_DOOR_PORT
}

export function listensAt(port: number): Promise<boolean> {
  return new Promise(resolve => {
    const probe = net.connect(port, DOOR_HOST)
    probe.setTimeout(HELD_UNANSWERED_MS, () => {
      probe.destroy()
      resolve(true)
    })
    probe.once('connect', () => {
      probe.destroy()
      resolve(true)
    })
    probe.once('error', () => resolve(false))
  })
}
