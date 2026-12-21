import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { getMercuryHome } from '../environment/envUtils.js'
import { passedOver } from '../errors/passedOver.js'

export type NewMercuryNote = { answer?: 'no'; seen?: string; command?: string; version?: string }

function notePath(): string {
  return join(getMercuryHome(), 'new-mercury.json')
}

export function readNewMercuryNote(): NewMercuryNote {
  let read: unknown
  try {
    read = JSON.parse(readFileSync(notePath(), 'utf8'))
  } catch (error) {
    passedOver(error)
    return {}
  }
  if (typeof read !== 'object' || read === null) return {}
  const { answer, seen, command, version } = read as Record<string, unknown>
  return {
    ...(answer === 'no' ? { answer } : {}),
    ...(typeof seen === 'string' ? { seen } : {}),
    ...(typeof command === 'string' && typeof version === 'string' ? { command, version } : {}),
  }
}

export function noteNewMercury(change: NewMercuryNote): void {
  try {
    writeFileSync(notePath(), `${JSON.stringify({ ...readNewMercuryNote(), ...change })}\n`, { mode: 0o600 })
  } catch (error) {
    passedOver(error)
  }
}

export function notedCommand(): string | null {
  const { command } = readNewMercuryNote()
  return command !== undefined && existsSync(command) ? command : null
}
