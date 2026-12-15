
import { getPlatform } from '../../platform/environment/platform.js'

export function keyHintLabel(hint: string): string {
  if (getPlatform() === 'macos') return hint
  return hint
    .replaceAll('⌃', 'ctrl+')
    .replaceAll('⇧', 'shift+')
    .replaceAll('⌥', 'alt+')
    .replaceAll('⌘', 'super+')
}
