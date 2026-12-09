import type { Key } from '../renderer/events/input-event.js'

const NAMED_FLAGS: ReadonlyArray<[keyof Key, string]> = [
  ['escape', 'escape'],
  ['return', 'enter'],
  ['tab', 'tab'],
  ['backspace', 'backspace'],
  ['delete', 'delete'],
  ['upArrow', 'up'],
  ['downArrow', 'down'],
  ['leftArrow', 'left'],
  ['rightArrow', 'right'],
  ['pageUp', 'pageup'],
  ['pageDown', 'pagedown'],
  ['wheelUp', 'wheelup'],
  ['wheelDown', 'wheeldown'],
  ['home', 'home'],
  ['end', 'end'],
]

export function getKeyName(input: string, key: Key): string | null {
  for (const [flag, name] of NAMED_FLAGS) if (key[flag]) return name
  if (input.length <= 1) return input.toLowerCase() || null
  const first = input.charCodeAt(0)
  if (first < 32 || first === 127) return null
  for (let i = 1; i < input.length; i++) if (input.charCodeAt(i) !== first) return null
  return input[0]!.toLowerCase()
}
