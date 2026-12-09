# Mercury design system

This is the design system Mercury uses. Mercury draws its interface in a terminal with Ink, so the design is made of text cells: panels, rows, dividers, gauges, status glyphs and compact tables.

## Where it lives

- `src/screen/theme/mercuryPalette.ts`: the named colours and the two ground families.
- `src/screen/theme/mercuryTokens.ts`: the roles chrome reads (`resolveMercuryTokens`, `useMercuryTokens`), the soft accent (`deriveAccentSoft`) and the spectral ramps (`spectralRamp`).
- `src/screen/theme/theme.ts` and `systemTheme.ts`: the themes and the default one.
- `src/screen/theme/glyphs.ts`: the glyph set (`GLYPH`) and the width helpers (`displayWidth`, `truncateToWidth`, `padTo`).
- `src/screen/widgets/`: the kit, including `assets.tsx` (the crab, the wordmark, the session mark), `InteractiveRow`, `NavigablePanes`, `InteractiveDisclosure`, `RailPanel` and `sessionAccent.ts`.
- `src/screen/frame-chips/MercuryFrame.tsx`: the status bar.
- `src/screen/fullscreen-layout/helmGeometry.ts` and `FullscreenLayout.tsx`: the cockpit layout.
- `src/screen/cockpit/critterData.ts`: the critters.
- `src/screen/cockpit/liveGlyphs.ts`: the motion clock and the animated glyphs.

## Colour

The palette has one identity accent, TERRA (red), with CLAW for its shadow and BELLY for its highlight. Text uses an ink ramp of IVORY, SECOND and FAINT. Status uses TEAL for ok and active, AMBER for warnings and CRIMSON for blocked or denied. OASIS (blue) is the `info` role.

There are three themes: `true-black` (the default), `dark` and `mono`. `true-black` and `dark` share the palette and differ in their ground family: near-black for `true-black`, a teal-navy called the oasis ground for `dark`. On the dark themes Mercury also sets the terminal's background to the ground with OSC 11 (`src/screen/cockpit/oasisBg.ts`).

Chrome reads roles from `mercuryTokens.ts`. The soft accent is derived from the live accent. Spectral ramps step from a ground towards a role colour in five stops, each meeting a contrast floor against its ground; they are computed once and drawn without animation.

## Type and layout

Everything is one monospace face on the terminal's cell grid. Hierarchy comes from weight, colour and case. Column widths are measured with `displayWidth`, which counts wide and CJK characters correctly.

## Surfaces

Panels are round single-line frames. The focused or identity surface takes the accent; resting panels take DUNE, and inner hairlines DUNE_FAINT. Structural shells use the `borderStrong` and `borderSubtle` roles. The composer border is `promptBorderResting` while it is empty and `promptBorder` once it holds text.

The cockpit opens at 100 columns or more (`HELM_HOME_MIN_COLS`). It is built from `RailPanel` cards laid out by `railPlan()`, with a centre of at least 78 columns and a second rail from 150 columns. Narrower terminals use the deck strip and inline layouts.

## Motion

One clock drives the animated glyphs, with ticks of 80, 160 and 320 ms. A rotating ◐ means work is running. A row that waits on you breathes from FAINT to AMBER. A ✶ settles when a change lands. The ready caret breathes, the sigil glints and the cursor nudges when it lands. Frame 0 of every animation is the static glyph. The Motion choice in `/appearance` sets the level, reduced motion is honoured, and `MERCURY_LIVE_GLYPHS=0` keeps every glyph static.

## Interaction

Rows are `InteractiveRow`: select, then activate with Enter or a click; `directActivate` acts on the first press. `NavigablePanes` pairs a list with a detail pane (`sideInfo`) and per-row actions (`rowActions`). `InteractiveDisclosure` folds transcript sections. Esc closes one layer per press. Home and End jump to the first and last rows, and the mouse wheel moves the highlight of the list on top.

## Icons

Icons are the Unicode characters in `GLYPH`, for example ● active, ◌ idle, ○ pending, ◐ running, ▲ warning, ✕ denied, ✓ done, ◆ mission, ❯ prompt and ✶ spark. Gauges use block characters (`█` and `░`) and frames use box-drawing characters.

## Critters and session identity

The mascot is one of four critters drawn in cell art: crab, octopus, jellyfish and clam. The selected critter's hue is the session accent, which colours identity chrome such as the frame border, the caret and accent panels; status colours stay the same. `/critter` chooses the critter and `/appearance accent` sets the accent directly. The statusline and the exit farewell show the critter's one-line mark (`SessionMark`); the crab beside the wordmark (`Crab`) is the product mark. The hero critter's pupils follow the pointer, controlled by `MERCURY_CRITTER_GAZE`.
