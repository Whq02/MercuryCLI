import { join } from 'node:path'
import { passedOver } from '../../../platform/errors/passedOver.js'
import { readDoorRecord } from '../record.ts'
import type { ChatId } from '../wire/directory.ts'
import type { DeviceId } from '../wire/pairing.ts'
import type { Entry } from '../wire/session.ts'
import { addWholeLine, beginJournal, journalFileOf, wholeLinesOf } from './journal.js'

export type ReadTo = { readonly chat: ChatId; readonly readTo: number }

type Sent = { readonly device: DeviceId; readonly proved: ReadTo | null }

type Born = { readonly born: string; readonly file: string; readonly at: string }

export type SwitchedAt = 'now' | 'turn_end'

type Switch = { readonly chat: ChatId; readonly model: string; readonly at: SwitchedAt }

type Held = { readonly sent: Map<string, Sent>; readonly switches: Map<string, Switch>; readonly whole: boolean; readonly asOldAsItsDoor: boolean }

export type Lines = {
  said(id: string, device: DeviceId, proved?: ReadTo): void
  notSentBefore(id: string, chat: ChatId, place: number): boolean
  switched(op: string, chat: ChatId, model: string, at: SwitchedAt): void
  switchedBefore(op: string, chat: ChatId, model: string): SwitchedAt | null
  dressed(entry: Entry): Entry
}

const linesFileIn = (folder: string): string => join(folder, 'chat', 'lines.jsonl')

function readToOf(row: { chat?: unknown; readTo?: unknown }): ReadTo | null {
  return typeof row.chat === 'string' && Number.isSafeInteger(row.readTo) && (row.readTo as number) >= 0 ? { chat: row.chat as ChatId, readTo: row.readTo as number } : null
}

function switchOf(row: { chat?: unknown; model?: unknown; switched?: unknown }): Switch | null {
  return typeof row.chat === 'string' && typeof row.model === 'string' && (row.switched === 'now' || row.switched === 'turn_end') ? { chat: row.chat as ChatId, model: row.model, at: row.switched } : null
}

function heldIn(file: string, door: string | null): Held {
  const sent = new Map<string, Sent>()
  const switches = new Map<string, Switch>()
  let lines: string[]
  try {
    lines = wholeLinesOf(file)
  } catch (error) {
    passedOver(error)
    return { sent, switches, whole: false, asOldAsItsDoor: false }
  }
  let whole = true
  let born: Born | null = null
  lines.forEach((line, at) => {
    try {
      const row = JSON.parse(line) as { born?: unknown; file?: unknown; at?: unknown; id?: unknown; device?: unknown; chat?: unknown; readTo?: unknown; op?: unknown; model?: unknown; switched?: unknown } | null
      if (at === 0 && row !== null && typeof row.born === 'string' && typeof row.file === 'string' && typeof row.at === 'string') {
        born = { born: row.born, file: row.file, at: row.at }
        return
      }
      const made = row === null || typeof row.op !== 'string' ? null : switchOf(row)
      if (row !== null && typeof row.op === 'string' && made !== null) {
        switches.set(row.op, made)
        return
      }
      if (row === null || typeof row.id !== 'string' || typeof row.device !== 'string' || row.device === '') {
        whole = false
        return
      }
      const before = sent.get(row.id)
      sent.set(row.id, { device: row.device as DeviceId, proved: before === undefined ? readToOf(row) : before.proved })
    } catch (error) {
      passedOver(error)
      whole = false
    }
  })
  const now = journalFileOf(file)
  const began = born as Born | null
  return { sent, switches, whole, asOldAsItsDoor: whole && door !== null && began !== null && now !== null && began.born === door && began.file === now.id && began.at === now.at }
}

export function linesBornWith(folder: string, door: string): void {
  try {
    beginJournal(linesFileIn(folder), made => JSON.stringify({ born: door, file: made.id, at: made.at } satisfies Born))
  } catch (error) {
    passedOver(error)
  }
}

export function linesOf(folder: string): Lines {
  let door: string | null = null
  try {
    door = readDoorRecord(folder)?.id ?? null
  } catch (error) {
    passedOver(error)
  }
  return openLines(linesFileIn(folder), door)
}

export function openLines(file: string, door: string | null = null): Lines {
  const { sent, switches, whole, asOldAsItsDoor } = heldIn(file, door)
  return {
    said(id, device, proved) {
      const before = sent.get(id)
      if (before?.device === device) return
      const kept = before === undefined ? (proved ?? null) : before.proved
      addWholeLine(file, JSON.stringify({ id, device, ...kept }))
      sent.set(id, { device, proved: kept })
    },
    notSentBefore(id, chat, place) {
      const before = sent.get(id)
      if (before === undefined) return asOldAsItsDoor
      return whole && before.proved !== null && before.proved.chat === chat && before.proved.readTo >= place
    },
    switched(op, chat, model, at) {
      addWholeLine(file, JSON.stringify({ op, chat, model, switched: at }))
      switches.set(op, { chat, model, at })
    },
    switchedBefore(op, chat, model) {
      const before = switches.get(op)
      return before !== undefined && before.chat === chat && before.model === model ? before.at : null
    },
    dressed(entry) {
      if (entry.is !== 'queued' && entry.is !== 'prompt') return entry
      const device = sent.get(entry.prompt.id)?.device
      return device === undefined ? entry : { ...entry, prompt: { ...entry.prompt, origin: { kind: 'phone', device } } }
    },
  }
}
