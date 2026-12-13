import { passedOver } from '../../../platform/errors/passedOver.js'
import type { ChatId } from '../wire/directory.ts'
import type { DeviceId } from '../wire/pairing.ts'
import type { Entry } from '../wire/session.ts'
import { addWholeLine, wholeLinesOf } from './journal.js'

export type ReadTo = { readonly chat: ChatId; readonly readTo: number }

type Sent = { readonly device: DeviceId; readonly first: ReadTo | null }

type Held = { readonly sent: Map<string, Sent>; readonly whole: boolean }

export type Lines = {
  said(id: string, device: DeviceId, first?: ReadTo): void
  notSentBefore(id: string, chat: ChatId, place: number): boolean
  dressed(entry: Entry): Entry
}

function readToOf(row: { chat?: unknown; readTo?: unknown }): ReadTo | null {
  return typeof row.chat === 'string' && Number.isSafeInteger(row.readTo) && (row.readTo as number) >= 0 ? { chat: row.chat as ChatId, readTo: row.readTo as number } : null
}

function heldIn(file: string): Held {
  const sent = new Map<string, Sent>()
  let lines: string[]
  try {
    lines = wholeLinesOf(file)
  } catch (error) {
    passedOver(error)
    return { sent, whole: false }
  }
  let whole = true
  for (const line of lines) {
    try {
      const row = JSON.parse(line) as { id?: unknown; device?: unknown; chat?: unknown; readTo?: unknown } | null
      if (row === null || typeof row.id !== 'string' || typeof row.device !== 'string' || row.device === '') {
        whole = false
        continue
      }
      const before = sent.get(row.id)
      sent.set(row.id, { device: row.device as DeviceId, first: before === undefined ? readToOf(row) : before.first })
    } catch (error) {
      passedOver(error)
      whole = false
    }
  }
  return { sent, whole }
}

export function openLines(file: string): Lines {
  const { sent, whole } = heldIn(file)
  return {
    said(id, device, first) {
      const before = sent.get(id)
      if (before?.device === device) return
      const kept = before === undefined ? (first ?? null) : before.first
      addWholeLine(file, JSON.stringify({ id, device, ...kept }))
      sent.set(id, { device, first: kept })
    },
    notSentBefore(id, chat, place) {
      const before = sent.get(id)
      return whole && (before === undefined || (before.first !== null && before.first.chat === chat && before.first.readTo >= place))
    },
    dressed(entry) {
      if (entry.is !== 'queued' && entry.is !== 'prompt') return entry
      const device = sent.get(entry.prompt.id)?.device
      return device === undefined ? entry : { ...entry, prompt: { ...entry.prompt, origin: { kind: 'phone', device } } }
    },
  }
}
