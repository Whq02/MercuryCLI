import { DBP, DFE, DISABLE_ALTERNATE_SCROLL, DISABLE_MOUSE_TRACKING, ESU, EXIT_ALT_SCREEN, SHOW_CURSOR } from '../termio/dec.js'
import { BIDI_IMPLICIT, DISABLE_KITTY_KEYBOARD, DISABLE_MODIFY_OTHER_KEYS } from '../termio/csi.js'
import { CLEAR_ITERM2_PROGRESS } from '../termio/oscCodes.js'

type TeardownStep =
  | { kind: 'bytes'; when: 'alt-only' | 'always' | 'tab-status' | 'extended-csi' | 'explicit-bidi'; bytes: string; why: string }
  | { kind: 'pointer-reset'; why: string }
  | { kind: 'drain-stdin'; why: string }

export const TEARDOWN_SUITE: readonly TeardownStep[] = Object.freeze([
  {
    kind: 'bytes',
    when: 'always',
    bytes: ESU,
    why: 'close any open synchronized-update bracket FIRST — a paint killed between BSU and ESU must not leave the terminal frozen; a no-op when no bracket is open',
  },
  {
    kind: 'bytes',
    when: 'alt-only',
    bytes: EXIT_ALT_SCREEN,
    why: "AlternateScreen's unmount effect won't run during signal-exit; exit alt so the rest lands on the main screen",
  },
  {
    kind: 'bytes',
    when: 'always',
    bytes: DISABLE_MOUSE_TRACKING,
    why: 'unconditional — altScreenActive can be stale after a blocked loop + SIGINT; no-op if never enabled',
  },
  { kind: 'pointer-reset', why: "pointer shape back to the terminal's default (self-noops when never emitted)" },
  { kind: 'bytes', when: 'always', bytes: DISABLE_ALTERNATE_SCROLL, why: 'same staleness rule' },
  { kind: 'drain-stdin', why: "drain stdin so in-flight mouse events don't leak to the shell" },
  { kind: 'bytes', when: 'extended-csi', bytes: DISABLE_MODIFY_OTHER_KEYS, why: 'extended key reporting off' },
  { kind: 'bytes', when: 'extended-csi', bytes: DISABLE_KITTY_KEYBOARD, why: 'kitty keyboard pop' },
  { kind: 'bytes', when: 'explicit-bidi', bytes: BIDI_IMPLICIT, why: 'the terminal orders right-to-left text itself again (SM 8)' },
  { kind: 'bytes', when: 'always', bytes: DFE, why: 'focus events off (DECSET 1004)' },
  { kind: 'bytes', when: 'always', bytes: DBP, why: 'bracketed paste off' },
  { kind: 'bytes', when: 'always', bytes: SHOW_CURSOR, why: 'the cursor back' },
  { kind: 'bytes', when: 'always', bytes: CLEAR_ITERM2_PROGRESS, why: 'iTerm2 progress bar clear' },
  {
    kind: 'bytes',
    when: 'tab-status',
    bytes: '',
    why: "tab status (OSC 21337) clear so a stale dot doesn't linger",
  },
])
