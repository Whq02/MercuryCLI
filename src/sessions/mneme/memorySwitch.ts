import { flagEnv } from '../../platform/substrate/flagRegistry.js'
import { isEnvTruthy } from '../../platform/environment/envUtils.js'
import { getRelativeSettingsFilePathForSource, getSettingsForSource, updateSettingsForSource } from '../../platform/settings/settings.js'
import { getEnabledSettingSources, type SettingSource } from '../../platform/settings/settingSources.js'
import { resetSettingsCache } from '../../platform/settings/settingsCache.js'
import { isMnemeEnabled } from './paths.js'

type MemoryInForce = { on: boolean; decidedBy: string } & ({ yours: true } | { yours: false; decider: string })

type MemorySwitchOutcome =
  | { kind: 'switched'; on: boolean }
  | { kind: 'already'; on: boolean }
  | { kind: 'overruled'; inForce: MemoryInForce }
  | { kind: 'failed'; error: Error }

const MEMORY_OFF_RECEIPT = 'Memory is off. From your next message nothing is recalled or saved and the memory tools are not offered.\nWhat this chat already holds stays. /memory on turns it back on.'
const MEMORY_ON_RECEIPT = 'Memory is on. From your next message the memory page, your pinned rules and the memory tools are back.\n/memory off turns it off again.'
const MEMORY_ON_STEP = '/memory on turns it on'

const word = (on: boolean): string => (on ? 'on' : 'off')

function sourceWords(source: SettingSource): { who: string; where: string } {
  switch (source) {
    case 'userSettings':
      return { who: 'your settings', where: '' }
    case 'projectSettings':
      return { who: "the project's settings", where: ` (${getRelativeSettingsFilePathForSource('projectSettings')})` }
    case 'localSettings':
      return { who: "the project's local settings", where: ` (${getRelativeSettingsFilePathForSource('localSettings')})` }
    case 'flagSettings':
      return { who: "this session's --config settings", where: '' }
    case 'policySettings':
      return { who: 'the managed settings', where: '' }
  }
}

export function memoryInForce(): MemoryInForce {
  const on = isMnemeEnabled()
  if (isEnvTruthy(flagEnv('MERCURY_BARE'))) {
    return { on, yours: false, decider: 'this session was started with --lean', decidedBy: 'this session was started with --lean, which runs without memory' }
  }
  const sources = getEnabledSettingSources()
  const source = sources.findLast(candidate => getSettingsForSource(candidate)?.memory?.enabled !== undefined)
  if (source === undefined) {
    return sources.includes('userSettings')
      ? { on, yours: true, decidedBy: 'no settings file sets memory.enabled, and memory is on unless one sets it to false' }
      : { on, yours: false, decider: '--config-layers leaves your settings out', decidedBy: 'this session was started with --config-layers and does not read your settings' }
  }
  const { who, where } = sourceWords(source)
  const sets = `${who}${where} set memory.enabled to ${on}`
  return source === 'userSettings' ? { on, yours: true, decidedBy: sets } : { on, yours: false, decider: `${who} decide`, decidedBy: `${sets}, and they outrank yours` }
}

export function memoryOffStep(): string {
  const inForce = memoryInForce()
  return inForce.yours ? MEMORY_ON_STEP : inForce.decider
}

export function memoryOffRefusal(): string | null {
  resetSettingsCache()
  const inForce = memoryInForce()
  return inForce.on ? null : `Memory is off: ${inForce.yours ? MEMORY_ON_STEP : inForce.decidedBy}.`
}

export function memorySwitchLanded(on: boolean): MemorySwitchOutcome {
  const inForce = memoryInForce()
  return inForce.on === on ? { kind: 'switched', on } : { kind: 'overruled', inForce }
}

export function setMemory(on: boolean): MemorySwitchOutcome {
  resetSettingsCache()
  if (isMnemeEnabled() === on) return { kind: 'already', on }
  const { error } = updateSettingsForSource('userSettings', { memory: { enabled: on } })
  return error === null ? memorySwitchLanded(on) : { kind: 'failed', error }
}

export function memorySwitchReceipt(outcome: MemorySwitchOutcome): string {
  switch (outcome.kind) {
    case 'switched':
      return outcome.on ? MEMORY_ON_RECEIPT : MEMORY_OFF_RECEIPT
    case 'already':
      return `Memory is already ${word(outcome.on)}.`
    case 'overruled':
      return `Memory stays ${word(outcome.inForce.on)}.\n${outcome.inForce.decidedBy.charAt(0).toUpperCase()}${outcome.inForce.decidedBy.slice(1)}.\nYour own setting now reads ${word(!outcome.inForce.on)} and holds where nothing outranks it.`
    case 'failed':
      return outcome.error.message
  }
}
