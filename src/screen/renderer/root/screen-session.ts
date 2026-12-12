import { isExtendedCsiSafe } from '../terminal-session/capabilities.js'
import { terminalTextCells } from '../terminal-session/terminalTextCells.js'
import {
  BIDI_IMPLICIT,
  CURSOR_HOME,
  DISABLE_KITTY_KEYBOARD,
  DISABLE_MODIFY_OTHER_KEYS,
  ENABLE_KITTY_KEYBOARD,
  ENABLE_MODIFY_OTHER_KEYS,
  ERASE_SCREEN,
  RESET_SCROLL_REGION,
} from '../../../platform/terminal/csi.js'
import {
  armScrollInput,
  DBP,
  DFE,
  DISABLE_ALTERNATE_SCROLL,
  DISABLE_MOUSE_TRACKING,
  EBP,
  EFE,
  ENABLE_MOUSE_TRACKING,
  ENTER_ALT_SCREEN,
  EXIT_ALT_SCREEN,
} from '../../../platform/terminal/dec.js'

const SGR_RESET = '\u001b[0m'
const CURSOR_SHOW = '\u001b[?25h'
const CURSOR_HIDE = '\u001b[?25l'

export function extendedKeysReenable(extendedKeys: boolean): string {
  return extendedKeys && isExtendedCsiSafe() ? DISABLE_KITTY_KEYBOARD + ENABLE_KITTY_KEYBOARD + ENABLE_MODIFY_OTHER_KEYS : ''
}

export function enterEditorBytes(opts: { altActive: boolean; mouseTracking: boolean }): string {
  return (
    (isExtendedCsiSafe() ? DISABLE_KITTY_KEYBOARD + DISABLE_MODIFY_OTHER_KEYS : '') +
    DISABLE_ALTERNATE_SCROLL +
    (opts.mouseTracking ? DISABLE_MOUSE_TRACKING : '') +
    (opts.altActive ? '' : ENTER_ALT_SCREEN) +
    DFE +
    (terminalTextCells().explicitBidi ? BIDI_IMPLICIT : '') +
    SGR_RESET +
    CURSOR_SHOW +
    ERASE_SCREEN +
    CURSOR_HOME
  )
}

export function exitEditorBytes(opts: { altActive: boolean; mouseTracking: boolean }): string {
  return (
    (opts.altActive ? ENTER_ALT_SCREEN : '') +
    (opts.altActive ? '' : ERASE_SCREEN + CURSOR_HOME) +
    (opts.altActive ? armScrollInput(opts.mouseTracking) : opts.mouseTracking ? ENABLE_MOUSE_TRACKING : '') +
    (opts.altActive ? '' : EXIT_ALT_SCREEN) +
    CURSOR_HIDE
  )
}

export function exitEditorRearmBytes(extendedKeys: boolean): string {
  return EFE + extendedKeysReenable(extendedKeys)
}

export function reenterAltBytes(mouseTracking: boolean): string {
  return (
    ENTER_ALT_SCREEN +
    RESET_SCROLL_REGION +
    ERASE_SCREEN +
    CURSOR_HOME +
    armScrollInput(mouseTracking)
  )
}

export function wakeReenterAltBytes(mouseTracking: boolean): string {
  return EXIT_ALT_SCREEN + reenterAltBytes(mouseTracking)
}

export function resizeReassertBytes(mouseTracking: boolean): string {
  return armScrollInput(mouseTracking)
}

export function rawModeArmBytes(extendedKeys: boolean): string {
  return EBP + EFE + (extendedKeys && isExtendedCsiSafe() ? ENABLE_KITTY_KEYBOARD + ENABLE_MODIFY_OTHER_KEYS : '')
}

export function rawModeDisarmBytes(): string {
  return (isExtendedCsiSafe() ? DISABLE_MODIFY_OTHER_KEYS + DISABLE_KITTY_KEYBOARD : '') + DFE + DBP
}

export function reassertModesBytes(opts: {
  extendedKeys: boolean
  altActive: boolean
  mouseTracking: boolean
}): string {
  return (
    extendedKeysReenable(opts.extendedKeys) +
    EBP +
    EFE +
    (opts.altActive ? armScrollInput(opts.mouseTracking) : '')
  )
}
