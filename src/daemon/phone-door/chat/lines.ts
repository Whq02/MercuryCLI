import { passedOver } from '../../../platform/errors/passedOver.js'
import type { DeviceId } from '../wire/pairing.ts'
import type { Entry } from '../wire/session.ts'
import { addWholeLine, wholeLinesOf } from './journal.js'

export type Lines = {
  said(id: string, device: DeviceId): void
  dressed(entry: Entry): Entry
}

function heldIn(file: string): Map<string, DeviceId> {
  const devices = new Map<string, DeviceId>()
  let lines: string[] = []
  try {
    lines = wholeLinesOf(file)
  } catch (error) {
    passedOver(error)
  }
  for (const line of lines) {
    try {
      const row = JSON.parse(line) as { id?: unknown; device?: unknown }
      if (typeof row.id === 'string' && typeof row.device === 'string' && row.device !== '') devices.set(row.id, row.device as DeviceId)
    } catch (error) {
      passedOver(error)
    }
  }
  return devices
}

export function openLines(file: string): Lines {
  const devices = heldIn(file)
  return {
    said(id, device) {
      if (devices.get(id) === device) return
      addWholeLine(file, JSON.stringify({ id, device }))
      devices.set(id, device)
    },
    dressed(entry) {
      if (entry.is !== 'queued' && entry.is !== 'prompt') return entry
      const device = devices.get(entry.prompt.id)
      return device === undefined ? entry : { ...entry, prompt: { ...entry.prompt, origin: { kind: 'phone', device } } }
    },
  }
}
