import type { LocalCommandResult, LocalJSXCommandContext } from '../catalogue/command.js'
import { companionOn, companionShortcut, companionStaysWords, computerCompanionId, keepCompanionShortcut, switchCompanion, type CompanionShortcut } from '../../integrations/desktop/companionData.js'

const WORDS = {
  added: 'Added. The bar appears while Mercury uses your screen. /computerpilot off removes it.',
  on: 'Computer Pilot is on. /computerpilot off removes it.',
  removed: 'Removed. Computer use goes on as before.',
  usage: '/computerpilot adds the bar; /computerpilot off removes it; /computerpilot shortcut chooses how it opens.',
  choose: 'Choose with /computerpilot shortcut option, ctrl or none.',
  optionIsMac: 'Option is a Mac key: choose ctrl or none.',
} as const

const OPENS: Record<CompanionShortcut, string> = {
  option: 'The bar opens when you press Option twice.',
  ctrl: 'The bar opens when you press Left Ctrl twice.',
  none: 'The bar opens by a click only.',
}

const NOW_OPENS: Record<CompanionShortcut, string> = {
  option: 'The bar now opens when you press Option twice.',
  ctrl: 'The bar now opens when you press Left Ctrl twice.',
  none: 'The bar now opens by a click only.',
}

function shortcutWords(id: string, choice: string): string {
  if (choice === '') return `${OPENS[companionShortcut(id) ?? (process.platform === 'win32' ? 'ctrl' : 'option')]} ${WORDS.choose}`
  if (choice !== 'option' && choice !== 'ctrl' && choice !== 'none') return WORDS.choose
  if (choice === 'option' && process.platform === 'win32') return WORDS.optionIsMac
  keepCompanionShortcut(id, choice)
  return NOW_OPENS[choice]
}

export const call = async (rawArg: string, _context: LocalJSXCommandContext): Promise<LocalCommandResult> => {
  const id = computerCompanionId()
  if (id === null) return { type: 'text', value: WORDS.usage }
  const [verb = '', choice = '', ...rest] = rawArg.trim().toLowerCase().split(/\s+/).filter(word => word !== '')
  if (verb === 'shortcut' && rest.length === 0) return { type: 'text', value: shortcutWords(id, choice) }
  if ((verb !== '' && verb !== 'on' && verb !== 'off') || choice !== '') return { type: 'text', value: WORDS.usage }
  const on = verb !== 'off'
  if (on && companionOn(id)) return { type: 'text', value: WORDS.on }
  const switched = await switchCompanion(id, on)
  if (switched.state === 'refused') return { type: 'text', value: switched.reason }
  if (switched.state === 'overridden') return { type: 'text', value: companionStaysWords(switched) }
  return { type: 'text', value: on ? WORDS.added : WORDS.removed }
}
