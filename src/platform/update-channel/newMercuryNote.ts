import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { canonicalHomeSpelling, defaultMercuryHome, getMercuryHome } from '../environment/envUtils.js'
import { passedOver } from '../errors/passedOver.js'
import { publishAtomicSync } from '../substrate/fileStore.js'

export type NewMercuryNote = { answer?: 'no'; seen?: string; ahead?: string; looked?: number; command?: string; version?: string; installed?: string; carries?: string[] }

const OF_A_MOVE = new Set(['command', 'version', 'installed', 'carries'])

export function firstHome(): string {
  return canonicalHomeSpelling(defaultMercuryHome())
}

export function notePath(home: string = getMercuryHome()): string {
  return join(home, 'new-mercury.json')
}

export function readNewMercuryNote(home: string = getMercuryHome()): NewMercuryNote {
  let read: unknown
  try {
    read = JSON.parse(readFileSync(notePath(home), 'utf8'))
  } catch (error) {
    passedOver(error)
    return {}
  }
  if (typeof read !== 'object' || read === null) return {}
  const { answer, seen, ahead, looked, command, version, installed, carries } = read as Record<string, unknown>
  return {
    ...(answer === 'no' ? { answer } : {}),
    ...(typeof seen === 'string' ? { seen } : {}),
    ...(typeof ahead === 'string' ? { ahead } : {}),
    ...(typeof looked === 'number' ? { looked } : {}),
    ...(typeof command === 'string' && typeof version === 'string' ? { command, version } : {}),
    ...(typeof installed === 'string' ? { installed } : {}),
    ...(Array.isArray(carries) ? { carries: carries.filter((entry): entry is string => typeof entry === 'string') } : {}),
  }
}

function write(home: string, note: object): void {
  try {
    publishAtomicSync(notePath(home), `${JSON.stringify(note)}\n`, { mode: 0o600, parent: 'must-stand' })
  } catch (error) {
    passedOver(error)
  }
}

export function noteNewMercury(change: NewMercuryNote, home: string = getMercuryHome()): void {
  write(home, { ...readNewMercuryNote(home), ...change })
}

export function forgetMove(home: string = getMercuryHome()): void {
  const note = Object.entries(readNewMercuryNote(home))
  if (note.some(([name]) => OF_A_MOVE.has(name))) write(home, Object.fromEntries(note.filter(([name]) => !OF_A_MOVE.has(name))))
}

export function notedCommand(home: string = getMercuryHome()): string | null {
  const { command } = readNewMercuryNote(home)
  return command !== undefined && existsSync(command) ? command : null
}
