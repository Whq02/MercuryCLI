import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { renameWithWin32RetrySync } from '../../platform/substrate/durablePublish.js'
import { logForDebugging } from '../../platform/logs/debugLog.js'
import { isOneOf } from '../../platform/primitives/isOneOf.js'
import { bundledCompanion } from '../extensions/bundled/index.js'
import { readSwitch, setSwitch } from '../extensions/install.js'
import { getSettingsFilePathForSource } from '../../platform/settings/settings.js'
import { extensionId } from '../extensions/manifest.js'
import { getExtensionDataDir } from '../extensions/paths.js'
import { COMPANION_REST_DEFAULT, restOf, type CompanionRest } from './companionWire.js'

export type CompanionAnswer = 'added' | 'not-now'
export type CompanionSwitched = { state: 'switched' } | { state: 'refused'; reason: string } | { state: 'overridden'; on: boolean; where: string }
export const COMPANION_SHORTCUTS = ['option', 'ctrl', 'none'] as const
export type CompanionShortcut = (typeof COMPANION_SHORTCUTS)[number]

const ANSWER_FILE = 'answer.json'
const REST_FILE = 'rest.json'
const SHORTCUT_FILE = 'shortcut.json'
const shortcutListeners = new Set<() => void>()
const switchListeners = new Set<() => Promise<void>>()

export function computerCompanionId(): string | null {
  const name = bundledCompanion('computer')
  return name === null ? null : extensionId(name, 'mercury')
}

function readRecord(id: string, file: string): Record<string, unknown> | null {
  try {
    const parsed: unknown = JSON.parse(readFileSync(join(getExtensionDataDir(id), file), 'utf8'))
    return parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : null
  } catch {
    return null
  }
}

function writeRecord(id: string, file: string, record: Record<string, unknown>): void {
  const dir = getExtensionDataDir(id)
  try {
    mkdirSync(dir, { recursive: true })
    const temporary = join(dir, `${file}.${process.pid}.tmp`)
    writeFileSync(temporary, `${JSON.stringify(record)}\n`, { mode: 0o600 })
    renameWithWin32RetrySync(temporary, join(dir, file))
  } catch (error) {
    logForDebugging(`computer companion: ${file} could not be written (${error instanceof Error ? error.message : String(error)})`, { level: 'warn' })
  }
}

export function companionAnswer(id: string): CompanionAnswer | null {
  const answer = readRecord(id, ANSWER_FILE)?.answer
  return answer === 'added' || answer === 'not-now' ? answer : null
}

export function keepCompanionAnswer(id: string, answer: CompanionAnswer): void {
  writeRecord(id, ANSWER_FILE, { version: 1, answer, at: Date.now() })
}

export function companionRest(id: string): CompanionRest {
  return restOf(readRecord(id, REST_FILE)) ?? COMPANION_REST_DEFAULT
}

export function keepCompanionRest(id: string, rest: CompanionRest): void {
  writeRecord(id, REST_FILE, { edge: rest.edge, fraction: rest.fraction })
}

export function companionShortcut(id: string): CompanionShortcut | null {
  const shortcut = readRecord(id, SHORTCUT_FILE)?.shortcut
  return typeof shortcut === 'string' && isOneOf(COMPANION_SHORTCUTS, shortcut) ? shortcut : null
}

export function keepCompanionShortcut(id: string, shortcut: CompanionShortcut): void {
  writeRecord(id, SHORTCUT_FILE, { shortcut })
  for (const listener of [...shortcutListeners]) listener()
}

export function subscribeCompanionShortcut(listener: () => void): () => void {
  shortcutListeners.add(listener)
  return () => {
    shortcutListeners.delete(listener)
  }
}

export function companionOn(id: string): boolean {
  return readSwitch(id).on
}

export function subscribeCompanionSwitch(listener: () => Promise<void>): () => void {
  switchListeners.add(listener)
  return () => {
    switchListeners.delete(listener)
  }
}

export function companionStaysWords(switched: { on: boolean; where: string }): string {
  const state = switched.on ? 'on' : 'off'
  return `Computer Pilot stays ${state} in this project: ${switched.where} turns it ${state} here.`
}

export async function switchCompanion(id: string, on: boolean): Promise<CompanionSwitched> {
  const outcome = setSwitch(id, on)
  if (!outcome.ok) return { state: 'refused', reason: outcome.reason }
  if (companionAnswer(id) === null) keepCompanionAnswer(id, on ? 'added' : 'not-now')
  await Promise.all([...switchListeners].map(listener => listener()))
  const now = readSwitch(id)
  if (now.on === on) return { state: 'switched' }
  return { state: 'overridden', on: now.on, where: getSettingsFilePathForSource('localSettings') ?? 'this project\'s local settings' }
}
