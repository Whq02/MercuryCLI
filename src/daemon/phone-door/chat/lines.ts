import { appendFileSync, mkdirSync, readFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { passedOver } from '../../../platform/errors/passedOver.js'
import type { DeviceId } from '../wire/pairing.ts'
import type { Entry } from '../wire/session.ts'

export type Lines = {
  said(id: string, device: DeviceId): void
  dressed(entry: Entry): Entry
}

function heldIn(file: string): Map<string, DeviceId> {
  const devices = new Map<string, DeviceId>()
  let text = ''
  try {
    text = readFileSync(file, 'utf8')
  } catch (error) {
    passedOver(error)
  }
  for (const line of text.split('\n')) {
    if (line === '') continue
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
      devices.set(id, device)
      mkdirSync(dirname(file), { recursive: true, mode: 0o700 })
      appendFileSync(file, `${JSON.stringify({ id, device })}\n`, { mode: 0o600 })
    },
    dressed(entry) {
      if (entry.is !== 'queued' && entry.is !== 'prompt') return entry
      const device = devices.get(entry.prompt.id)
      return device === undefined ? entry : { ...entry, prompt: { ...entry.prompt, origin: { kind: 'phone', device } } }
    },
  }
}
