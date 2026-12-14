# Terminal profile and capability detection

Mercury checks the terminal it runs in and answers one question: does this
host satisfy the complete design, and if not, exactly what is missing and
what to do. The answer is the requirement card at boot, the terminal-profile
row of `/health`, and the trace view; the rows below are what it checks.

## The resolution

Every check row carries its id, a requirement class, the evidence consulted
(env var, latch, or sniff, and what it said), and a direct remediation.
The verdict is one of:

- `full`: every row passes; the complete design renders here.
- `capable`: the floor is met; some recommended capability is absent.
  Nothing is reduced: `required` is only the floor the design cannot render
  without, and a missing recommended row only informs the report card.
- `unsupported`: a required row failed. Interactive boot shows the
  requirement card **before** the main interface: you can exit (with what the
  check found, and the pointer that non-interactive use works anywhere via
  `mercury run`) or continue knowingly, never entering a silently degraded UI. The
  exit guidance is written as plain lines below the card, so a terminal
  without cursor addressing shows it whole.
  Continue anyway is kept in the global config for that kind of window (the
  profile version, how the window names itself and the required rows it
  misses): the next start in a window that reads the same goes straight in,
  a window that reads differently is asked again, and `/health` keeps naming
  what the window lacks.

Consumers: the boot requirement surface, the `/health` terminal-profile
report card, and the trace view.

### Required rows (the floor)

| id | What it checks |
|---|---|
| `interactive-tty` | stdout is a TTY (piped and scripted use goes through `mercury run`) |
| `term-vocabulary` | a cursor-addressable terminal (`TERM=dumb` fails; win32 hosts legitimately run without `TERM` and are judged by their own rows) |
| `win32-conpty-host` (win32) | a ConPTY-era console: an OS-build fact first (Windows 10 build 17763 or newer means every console session is VT-capable), with host fingerprints only rescuing exotic builds |
| `win32-first-class-host` (win32) | the full Windows profile: Windows Terminal (stable) or the VS Code integrated terminal. Env fingerprints (`WT_SESSION`, `TERM_PROGRAM=vscode`) decide first; a fingerprint-less host is judged by the live synchronized-output latch, because Windows Terminal running as the OS default terminal attaches after the process starts and injects no fingerprint (the latch is the env-free witness that separates it from the legacy console). A host that announces a non-first-class identity (mintty/MSYS) never rides the latch through |

### Recommended rows (the complete experience)

| id | What it checks |
|---|---|
| `truecolor` | 24-bit color: `COLORTERM=truecolor|24bit`, a known truecolor terminal (Windows Terminal, VS Code, iTerm2, WezTerm, Ghostty, Kitty), or a terminal that answers the query Mercury sends once at the start of a session (over SSH or in a container the terminal's name does not arrive, so Mercury asks the terminal itself). Mercury paints in 24-bit color where this row is met; everywhere else in 256 colors where `TERM` ends in `-256color` (Apple's Terminal on macOS 15 and older among them) and in the 16 basic colors otherwise, with no flag needed; `MERCURY_TRUECOLOR=1` forces the full depth on a terminal that has it and does not say so, `MERCURY_TRUECOLOR=0` clamps it to 256 colors. The health check's Terminal color row names the depth and why |
| `synchronized-output` | atomic frames (mode 2026) for tear-free rendering under load |
| `extended-keys` | extended key reporting for distinguishable key chords |
| `hyperlinks` | OSC 8 hyperlinks for clickable file and evidence references |
| `progress-reporting` | OSC 9;4 for long-running work mirrored in the tab/taskbar |

Color is not required: `NO_COLOR` and 16-color hosts are supported
capability families with structural equivalents, and a no-color terminal
gets the full interface without a warning card.

## Capability detection

Every "can this terminal do X" answer comes from the environment first
(synchronized output, extended keys, progress, hyperlinks, clear
vocabulary, the win32 cursor-yank quirk), and two answers are upgraded
live:

- **Synchronized output** starts from the environment (known hosts; `tmux`
  answers no) and is upgraded by a boot-time probe of mode 2026, so a
  frame painted after the probe sees the truth even when the boot-time read
  could not. `MERCURY_FORCE_SYNC_OUTPUT` (opt-in) forces it on for paint
  captures; tmux still wins.
- **The terminal's name**, asked of the terminal itself (XTVERSION), which
  survives SSH where `TERM_PROGRAM` does not.

## Input decoding

Keyboard input is read as a stream: a mouse report or escape sequence split
across two reads is finished on the next one instead of being mis-read as
keystrokes, and a genuine lone Escape still interrupts. The terminal's
replies to Mercury's own questions (its name, the background colour, the
mode and key-protocol flags, the device attributes that close each batch)
are never keystrokes: a reply split by the flush timer's window on a slow
link is held whole until its final byte, so it resolves as the reply it is
and no part of it is typed into the composer; a head no tail ever follows
is let go after two flush windows, so a silent terminal cannot deafen the
loop. Under
the kitty keyboard protocol a non-Latin layout reports its own codepoint as
the key (Cyrillic ф arrives as 1092): plain typing inserts it, and a chord
(`ctrl`, `alt`, `super`) resolves its name from the base-layout subfield, the
physical key position, with the shifted subfield as the fallback, so ctrl+ф
is ctrl+a. A shifted key that arrives with its shifted codepoint in that
subfield and no text (WezTerm's encoding under the protocol) types the
shifted glyph (`shift+;` is `:`, `shift+a` is `A`), while a chord keeps the
base code. `CSI P` is the protocol's F1 wherever the kitty push was armed
and st's Delete where it was not; the push is never armed where the
terminal identity says st, so the two readings never meet. F2 and F4 (`CSI
Q`, `CSI S`) are read everywhere. rxvt's alt+arrow arrives as `ESC ESC [ A`
and is read as one alt+arrow, never as an Escape (which would interrupt the
turn) followed by an arrow; a bare `ESC ESC` is still two Escapes.

## Experience controls

The switches for Mercury's visible terminal behaviour are read live, and
every one of them is a row of the in-code registry
(`src/platform/substrate/flagRegistry.ts`):

- `MERCURY_TERMINAL_TITLE` (default-on): OSC 0/2 terminal-title updates,
  set at boot, cleared at shutdown.
- `MERCURY_ACCESSIBILITY` (opt-in): screen-reader-friendly rendering,
  disabling cursor-hide and live paint.
- `MERCURY_VIRTUAL_SCROLL` (default-on): the transcript virtual-scroll
  surface.
- `MERCURY_TERMINAL_QUERY_SETTLE_MS` (a value; unset is 250): how long a
  handover of the screen (the external editor, a job-control stop, the
  exit) waits for the terminal's open question batch to settle, counted
  from the moment the questions were sent. Mercury asks the terminal about
  itself once, at boot; a handover inside that round trip would let the
  reply land at the shell or in the editor, so it waits for the closing
  device-attributes reply up to this bound and drains whatever has arrived
  otherwise. `0` never waits.

Two more switches ride the capability profile: fullscreen and mouse
tracking (`MERCURY_FULLSCREEN`) and the terminal ground (`MERCURY_OASIS_BG`,
the background colour of the resolved appearance, set at interactive boot
and restored on exit, TTY-only: pure black on the True Black default, the
oasis navy when that appearance is chosen in `/appearance`; Black and white
leaves the terminal's own ground alone).

## The ping

When a chat finishes its turn while you are away (when the terminal reports itself unfocused, or has seen no key of yours for a few seconds), Mercury pings the terminal once: an iTerm2 notification there and the terminal bell elsewhere; `view.ping: false` in `settings.json` (the Ping row of `/config`) turns it off.

## Reduced motion

Two inputs, either suffices:

- the `view.reducedMotion` setting (toggled in `/config`);
- `MERCURY_REDUCED_MOTION=1` (registered; reaches the pre-boot splash too).

Reduced motion suppresses authored animation across the product: the launch
sweep, the greeting shimmer, live glyph animation, spinner and tool-use
ticking, and streaming paint effects. The appearance snapshot records the resulting
`motion: reduced | full` beside the color and theme facts, so captures and
diagnostics state the active profile plainly.

## Motion (idle motion under load)

The terminal UI's idle motion (the mascot's blink and breath, the live glyphs,
and the shared clock that paces them) follows the **Motion** setting, one
saved value with two doors: the Motion row of `/config` and the Motion row
of the Boot Menu's Performance section.

- `auto` (the default): full motion on a machine that paints within budget.
  When a run of frames costs more than the frame budget with the event loop
  busy, motion drops to reduced (the clock at a quarter-second floor,
  slower while a frame costs more than its interval, the mascot still, and the
  glyphs turning at that cadence) and comes back only after a longer run of
  cheap frames, so it never flaps. The same drop happens when a run of
  frames takes longer than the budget to reach the terminal (a slow link:
  ssh, a console host, a slow pipe), with the same patience before dropping
  and before coming back. While reduced, the status line says `reduced`,
  and `reduced · slow link` when the link is the reason.
- `full`: never reduces.
- `reduced`: the slow cadence and the still mascot, always.
- `off`: no idle motion at all (the mascot still, the glyphs static, and the
  clock ticking only for work in flight).

The two registered switches read as the same choice, one part each:
`MERCURY_CRITTER_IDLE=0` holds the critter part off and `MERCURY_LIVE_GLYPHS=0`
the glyph part, whatever the saved value; both together read as off.
Reduced motion above still applies on top.

Mercury turns on the terminal's focus reports (DECSET 1004). While the
terminal reports the window unfocused, idle motion stops whatever the Motion
setting says: the mascot holds still, the glyphs are static, and a window
nobody is looking at paints only what changes. A reply, a receipt, a line
from the phone or a status change still paints, and a turn that is running
keeps running. Motion comes back on the terminal's focus report or on any
key. The shared clock keeps the cadence the governor chose, so a window that
dropped to reduced stays at the reduced floor while it is unfocused. A
terminal that never reports focus keeps the motion described above.
