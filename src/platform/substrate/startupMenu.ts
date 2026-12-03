
import { getMercuryHome } from '../environment/envUtils.js'
import { mkdirSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { dirname, join } from 'node:path'
import { flagEnabled, flagSpellings, stampFlagOnEnv } from './flagRegistry.js'
import { addBootNote } from './bootNotes.js'
import { logForDebugging } from '../logs/debugLog.js'
import { passedOver } from '../errors/passedOver.js'
import { hostEnv } from '../environment/hostEnv.js'
import { isOneOf } from '../primitives/isOneOf.js'

export interface MenuRow {
  env: string
  label: string
  group: string
  kind: 'toggle' | 'enum' | 'string'
  options: readonly string[]
  defaultLabel: string
  applicationClass?: 'new-session' | 'live'
  defaultFollows?: { env: string; value: string; label: string }
  warnWhenOn?: string
  summary: string
  detail?: {
    controls: string
    on: readonly string[]
    off: readonly string[]
  }
}

export interface MenuChoice {
  value: string | null
  label: string
}

export const COMPUTER_ACCESS_VALUES = ['asks', 'permissive', 'full'] as const
export type ComputerAccess = (typeof COMPUTER_ACCESS_VALUES)[number]
export type ComputerAccessSource = 'saved' | 'default' | 'sovereign mode'
export interface ComputerAccessResolution {
  value: ComputerAccess
  source: ComputerAccessSource
}

export function resolveComputerAccess(saved: string | null | undefined, sovereignOn: boolean): ComputerAccessResolution {
  if (sovereignOn) return { value: 'full', source: 'sovereign mode' }
  const pinned = (saved ?? '').trim().toLowerCase()
  if (isOneOf(COMPUTER_ACCESS_VALUES, pinned)) return { value: pinned, source: 'saved' }
  return { value: 'asks', source: 'default' }
}

export function computerAccessDefaultLabel(sovereignOn: boolean): string {
  const access = resolveComputerAccess(null, sovereignOn)
  return `default (${access.value}${access.source === 'sovereign mode' ? ' · sovereign mode' : ''})`
}

export const STARTUP_MENU: readonly MenuRow[] = [
  {
    env: 'MERCURY_WARDS',
    label: 'Content-rule wards',
    group: 'trust combo',
    kind: 'toggle',
    options: ['0'],
    defaultLabel: 'on',
    summary: 'denies edits/commands that break the mechanical house rules (stray hex colors · emoji in TUI code · force-push to main) and teaches the fix',
    detail: {
      controls: 'Deterministic rules over pending tool calls: a violating edit or command is denied with a short teaching note (which rule, what to do instead). Project rules extend via .mercury/wards.json; rules cost nothing until violated. Pairs with the self-check gate + Debug tool — the trust combo.',
      on: ['new hex outside the theme tokens, emoji in TUI sources, and force-pushes to main are denied at the moment of the call', 'denials name the rule and the compliant alternative'],
      off: ['no content rules — the gate-time ratchets remain the only backstop'],
    },
  },
  {
    env: 'MERCURY_DAP',
    label: 'Debug tool',
    group: 'trust combo',
    kind: 'toggle',
    options: ['0'],
    defaultLabel: 'on',
    applicationClass: 'live',
    summary: 'a debugger the agent can drive (breakpoints, stepping, variables, evaluate) instead of print statements',
    detail: {
      controls: 'The Debug tool speaks the Debug Adapter Protocol to debuggers (Python via debugpy, native code via lldb-dap). Launching a program under the debugger always asks permission first.',
      on: ['the Debug tool joins the catalog', 'launch asks permission like any command execution', 'inspection (stacks, variables) rides the permitted session'],
      off: ['the tool is absent — identical to a build without it'],
    },
  },
  {
    env: 'MERCURY_LSP_CPP',
    label: 'C/C++ IDE lane (clangd)',
    group: 'trust combo',
    kind: 'toggle',
    options: ['0'],
    defaultLabel: 'on',
    summary: 'C/C++ diagnostics with clang-tidy, rename, and source ⇄ header navigation through clangd',
    detail: {
      controls: 'The C/C++ language lane of the IDE bridge: finds clangd (PATH · Xcode · Homebrew llvm), starts it on the first C/C++ file touched, and answers through LspRead and LspRename. A compile database sharpens it when present (shown in /health).',
      on: ['C/C++ files get diagnostics · rename · code actions · source ⇄ header jumps', 'clang-tidy findings ride the diagnostics', 'no clangd installed ⇒ the lane is inactive'],
      off: ['C/C++ files fall back to plain-text editing — no language server'],
    },
  },
  {
    env: 'MERCURY_SKIP_PERMISSIONS',
    label: 'Sovereign mode',
    group: 'trust combo',
    kind: 'toggle',
    options: ['1'],
    defaultLabel: 'off',
    warnWhenOn: 'nothing asks or stops you — every action runs as you',
    summary: 'no permission question is asked — not for files, commands, or computer use; you take the wheel',
    detail: {
      controls: 'Standing consent for interactive boots: skips file, command, and computer use prompts. Launch confirmation, root notice, deny rules, and computer-use guards still apply; `mercury run` and daemon workers ignore it.',
      on: ['crimson banner; computer use included'],
      off: ['prompts asked; --sovereign still works'],
    },
  },
  {
    env: 'MERCURY_COMPUTER_USE',
    label: 'Computer use',
    group: 'computer use',
    kind: 'toggle',
    options: ['0'],
    defaultLabel: 'on',
    summary: 'the model sees the screen and drives the mouse and keyboard in the application in front, on a machine that has the desktop driver — off removes the Computer tool from new sessions',
    detail: {
      controls: "Whether new sessions carry the Computer tool: screenshots, clicks, typed text, key chords, scrolls and drags in the application in front, on every model route that receives images. On is the default wherever the desktop driver resolves; a machine without the driver never sees the tool. How consent works is the Access type row below: asks, permissive or full, its default following Sovereign mode. Off removes the tool before any driver is touched — the rest of Mercury does not depend on it.",
      on: ['the Computer tool is in the catalog when the desktop driver resolves', 'consent follows the Access type row below: the first act of the session asks by the application\'s name, or the application in front when the turn began never asks, or nothing asks; under Sovereign mode nothing asks', 'esc or ctrl+c ends the act in flight and the turn; one session drives at a time'],
      off: ['the Computer tool is absent from new sessions — identical to a build without it', 'no desktop driver is loaded'],
    },
  },
  {
    env: 'MERCURY_COMPUTER_ACCESS',
    label: 'Access type',
    group: 'computer use',
    kind: 'enum',
    options: COMPUTER_ACCESS_VALUES,
    defaultLabel: 'asks',
    defaultFollows: { env: 'MERCURY_SKIP_PERMISSIONS', value: '1', label: computerAccessDefaultLabel(true) },
    summary: 'asks: the first act of the session asks · permissive: the application in front when the turn began never asks, any other asks once · full: nothing asks',
    detail: {
      controls: "How the Computer tool gets your consent. asks (the default): the first act of the session shows the card, which names the application in front and the act; a Yes covers every application for the session, and the timed grants cover every application for their span. permissive: the application in front at the turn's first Computer call — a screenshot counts — is the turn's home application, and acts in it never ask; an act that lands in any other application asks once, the same card, a Yes covering every application for the session; a new turn records a new home application. full: nothing asks. With Sovereign mode on nothing asks whatever is saved here; the saved value applies when Sovereign mode is off. Whatever the value, a deny rule in a settings file refuses its application, the terminal running Mercury is never typed into, an application that moved in front between the check and the act is refused, and one session drives at a time.",
      on: ['asks: the first act of the session asks by the application\'s name (never under Sovereign mode, where nothing asks)', 'permissive: acts in the application in front when the turn began never ask; any other application asks once (never under Sovereign mode)', 'full: no act asks, in any application'],
      off: ['the default follows Sovereign mode: asks with it off, full with it on', 'a deny rule in a settings file still refuses; the terminal running Mercury and an application that moved in front are still refused'],
    },
  },
  {
    env: 'MERCURY_SAMPLES',
    label: 'Samples',
    group: 'samples',
    kind: 'toggle',
    options: ['1'],
    defaultLabel: 'off',
    summary: 'a page the model draws when you ask to see something; your marks come back',
    detail: {
      controls: "Whether new sessions can keep samples. Off is the default: no sample can be made and nothing listens. On, the model draws a page in an Eval cell only when you ask to see something — a design, a mockup, a report to look at — keeps it under the session, and opens it in your browser; you click a spot and write a comment, add a note, approve or ask for changes, and the marks come back into the session as one message. Every version is kept per session; the same name is the next version.",
      on: ['Eval cells gain sample(), and the tool is told to use it only when you ask to see something', 'each sample is a row under the composer and in /samples; Enter opens it in your browser', 'a loopback listener serves the page while the session runs, and your marks come back as one message'],
      off: ['no sample can be made: the bridge call, the listener, the rows and /samples are absent', 'identical to a build without samples, but for one note to the model, when a message says "sample", that Samples is off and how it turns on'],
    },
  },
  {
    env: 'MERCURY_SESSION_SUBAGENTS',
    label: 'Crewmates',
    group: 'agents',
    kind: 'toggle',
    options: ['0'],
    defaultLabel: 'on',
    applicationClass: 'live',
    summary: 'whether a session may spawn crewmates — off removes the Crewmate tool from its roster and closes every spawn road; the Session Manager itself keeps launching sessions',
    detail: {
      controls: "The crewmates switch of the sessions born after this choice. On (the default): the Crewmate tool is in the roster and the model delegates as it does today. Off: the Crewmate tool is absent from the roster — the model never sees it — and every road that would spawn a crewmate from inside the session (the tool, a skill fork, the fleet tools) answers one receipt naming /crewmates and this menu. Inside a session, /crewmates on|off (or this row, opened there) flips it at the next turn boundary — the tool leaves or rejoins the roster, reasoning restarts on the next turn, and a spawn already running finishes.",
      on: ['the Crewmate tool is in the roster; skills and the fleet tools may spawn', 'a running session flips it any time with /crewmates off'],
      off: ['no Crewmate tool in the roster; every spawn road answers "crewmates are off for this session"', 'the Session Manager still launches sessions and crew seats', 'flip it back inside a session with /crewmates on'],
    },
  },
  {
    env: 'MERCURY_LIGHT_PROMPT',
    label: 'Light prompt',
    group: 'system prompt',
    kind: 'toggle',
    options: ['1'],
    defaultLabel: 'off',
    summary: 'every model gets the short system prompt — weaker models can do worse with it',
    detail: {
      controls: 'The system prompt of the sessions started after this choice. Off (the default): Opus, Astra, Carbon, Fable and Mythos models released on or after 2 September 2026 get the short prompt, and every other model gets the full one. Local models have their own row.',
      on: ['every model gets the short prompt', 'weaker models can do worse with it'],
      off: ['Opus, Astra, Carbon, Fable and Mythos models released on or after 2 September 2026 get the short prompt; every other model gets the full one'],
    },
  },
  {
    env: 'MERCURY_LIGHT_LOCAL_PROMPT',
    label: 'Light local prompt',
    group: 'system prompt',
    kind: 'toggle',
    options: ['1'],
    defaultLabel: 'off',
    summary: 'a local model gets a light system prompt in place of the local rules — a small model can do worse without them',
    detail: {
      controls: 'The system prompt a local model gets in the sessions started after this choice, its crewmates included. Off (the default): the local rules. On: a light prompt of 813 characters in their place.',
      on: ['a local model gets the light prompt in place of the local rules', 'a small model can do worse without them'],
      off: ['a local model gets the local rules'],
    },
  },
  {
    env: 'MERCURY_LAUNCH_RIPPLE',
    label: 'Launch animation',
    group: 'miscellaneous',
    kind: 'toggle',
    options: ['0'],
    defaultLabel: 'on',
    summary: 'the splash ripple on launch — turn off for the fastest boot handoff',
    detail: {
      controls: 'The circuit-trace ripple the splash plays while handing the session over. Off is the fast-boot lever: the splash paints once and hands over immediately. Reduced-motion (MERCURY_REDUCED_MOTION=1) also suppresses it; MERCURY_SPLASH=off skips the splash entirely.',
      on: ['the authored launch ripple on truecolor terminals'],
      off: ['no animation — the fastest handoff to the session'],
    },
  },
  {
    env: 'MERCURY_GODOT',
    label: 'Godot language lanes',
    group: 'miscellaneous',
    kind: 'toggle',
    options: ['1'],
    defaultLabel: 'off',
    summary: 'GDScript IDE + debugger through your running Godot editor — outline, member search, navigation, breakpoints',
    detail: {
      controls: 'Arms both Godot lanes: the GDScript language server (outline · member search · navigation inside the Godot editor over loopback :6005) and the godot debug adapter (:6006) for the Debug tool. Activates in projects with project.godot when the editor is open; if the editor is closed, calls return a setup note immediately. Pairs with the Godot control surface (VULCAN) below.',
      on: ['.gd files get the GDScript IDE ops through LspRead and LspRename', "the Debug tool gains the 'godot' adapter (breakpoints in the running editor)", 'no project.godot or no running editor ⇒ an honest teaching note'],
      off: ['no Godot servers are ever dialed — identical to a build without it'],
    },
  },
  {
    env: 'MERCURY_GODOT_TOOLS',
    label: 'Godot control surface (VULCAN)',
    group: 'miscellaneous',
    kind: 'toggle',
    options: ['1'],
    defaultLabel: 'off',
    applicationClass: 'live',
    summary: 'full editor control for Godot projects — scenes, nodes, resources, play-testing, runtime inspection, input simulation',
    detail: {
      controls: "The agent drives your running Godot editor directly: scene and node editing (every change is one Ctrl+Z undo step), scripts, resources, animation, physics, audio, tilemaps, shaders — plus play-testing with live game inspection and input simulation. Arming it also shifts agent behavior: sessions and spawned crewmates learn to prefer editor state over hand-editing scene files. Needs the bundled mercury_vulcan addon installed in the project (the tool installs it on ask) and the editor open. Local and sandboxed: a token-authed loopback connection only; running code or simulating input always asks permission first. Pairs with the Godot language lanes above (symbols + breakpoints stay with LspRead and Debug).",
      on: ['the Godot tool joins the catalog for the session; outside a Godot project it answers with a teaching note, and a project created mid-session is found at once', 'reads are free; edits ask like file edits and are undoable in the editor; play/input/execute always ask', 'agents shift behavior: editor-first workflow, play-test natively, memory keeps project facts'],
      off: ['no Godot tool, no connection, no addon writes — identical to an unarmed build'],
    },
  },
  {
    env: 'MERCURY_UNITY',
    label: 'Unity dev lanes',
    group: 'miscellaneous',
    kind: 'toggle',
    options: ['1'],
    defaultLabel: 'off',
    applicationClass: 'live',
    summary: 'C# IDE + attach-to-editor debugging + editor bridge (play/scenes/tests) + headless test/build profiles for Unity projects — nothing is ever installed or run for you without asking',
    detail: {
      controls: "Arms the Unity lanes in a project with Assets/ + ProjectSettings/: the C# language server lane (your own csharp-ls or OmniSharp from PATH — never auto-installed; /health teaches the install line when absent), the Debug tool's `unity` adapter (attaches to your RUNNING editor via the official Unity VS Code extension's adapter — the editor hosts the debuggee, so every gesture is an attach), the `Unity` tool driving your running editor over a token-authed loopback bridge (play mode, scenes, hierarchy, console, Test Runner — needs the bundled bridge package installed in the project, which the tool does on ask; play/test gestures always ask permission), and headless -batchmode test/build launch profiles the tool hands you to run yourself. Unity's own licensing applies to headless editor runs; if a run fails with Unity's licensing error, activating a license is yours to do (Unity Hub or -serial) — Mercury never checks or manages licenses, and never launches or installs the editor.",
      on: ['.cs files in Unity projects get IDE ops through LspRead and LspRename (csharp-ls/OmniSharp from PATH)', "the Debug tool gains the 'unity' adapter — breakpoints in your running editor (port from Library/EditorInstance.json)", "the `Unity` tool joins the catalog in Unity projects — play/scenes/hierarchy/console/test runs through your running editor (bridge package installed on ask; reads are free, everything else asks)", 'headless test/build profiles appear; running them stays your act (the exact command is printed, license disclaimer included)'],
      off: ['no Unity surface exists — identical to a build without it'],
    },
  },
  {
    env: 'MERCURY_BLENDER',
    label: 'Blender dev lanes',
    group: 'miscellaneous',
    kind: 'toggle',
    options: ['1'],
    defaultLabel: 'off',
    applicationClass: 'live',
    summary: '.blend awareness + Blender bridge (scene/render/python) + headless render/python profiles + the debugpy attach recipe — Blender located (app bundle counts); never installed or enabled for you, started only with no window by the Blender tool',
    detail: {
      controls: 'Arms the Blender lanes: .blend discovery (bounded), the app located your way — a PATH blender, /Applications/Blender.app (the normal Mac install), Program Files, or a MERCURY_BLENDER_BIN pin — with its version probed, headless --background render/python launch profiles the tool hands you to run yourself (arguments in documented order — output before frame), the debugpy attach recipe: one line starts a listener inside Blender, then the Debug tool attaches over the landed debugpy road (the bundled debugpy serves when this build carries it), and the `Blender` tool driving your running Blender over a token-authed loopback bridge (scene/objects truth, blend opens, still renders, report tail, python_run — needs the bundled add-on installed to the user addon home, which the tool does on ask, and ENABLED in Blender\'s Preferences, which stays your act; python_run and renders always ask permission). Mercury never installs or enables Blender, and starts it only with no window, when the Blender tool is called.',
      on: ['/health gains the Blender lane row (path + version, or the honest install line)', 'headless render/python profiles appear; running them stays your act (the exact command is printed)', 'the debug recipe row teaches listen-then-attach (breakpoints in your addon/script files)', 'the `Blender` tool joins the catalog beside .blend files, or anywhere Blender is located — scene/objects/render truth, blend opens, still renders, report tail, python_run through your running Blender (add-on installed on ask, enabled by you; reads are free, everything else asks)'],
      off: ['no Blender surface exists — identical to a build without it'],
    },
  },
  {
    env: 'MERCURY_ASEPRITE',
    label: 'Aseprite dev lanes',
    group: 'miscellaneous',
    kind: 'toggle',
    options: ['1'],
    defaultLabel: 'off',
    applicationClass: 'live',
    summary: 'sprite awareness + the Aseprite batch door (sprite census, PNG/GIF/sprite-sheet exports, new sprites, Lua scripts) — Aseprite located (Steam and itch installs count), never installed or launched as a GUI for you',
    detail: {
      controls: 'Arms the Aseprite lanes: .aseprite/.ase discovery (bounded), the app located your way — a PATH aseprite, /Applications/Aseprite.app (the direct download), the Steam library, the win32 installer/itch homes, or a MERCURY_ASEPRITE_BIN pin (the road for source builds) — with its version probed, and the `Aseprite` tool driving the app\'s own batch mode: sprite census (layers, tags, frames, size), exports with the CLI options (scaling, layer/tag selection, split files, sprite-sheet layouts with JSON metadata), new sprites, and Lua scripts. Every operation is a bounded background run of `aseprite -b` — the GUI is never started. Exports and new sprites ask permission naming the destination; running a script always asks (it is code). Mercury never installs or launches Aseprite for you.',
      on: ['the `Aseprite` tool joins the catalog beside sprite files, or anywhere the app is located (creating from nothing works)', 'sprite census reads are free; exports and new sprites ask naming their files; Lua scripts always ask', 'no Aseprite on the box ⇒ honest teaching notes naming every install road'],
      off: ['no Aseprite surface exists — identical to a build without it'],
    },
  },
  {
    env: 'MERCURY_CAP_FAILOVER',
    label: 'Cap failover posture',
    group: 'miscellaneous',
    kind: 'enum',
    options: ['off', 'auto'],
    defaultLabel: 'offer',
    summary:
      'when the usage window of the family you run on caps out: the SLOT rung always asks first (a one-key switch to the same family\'s other signed-in slot with headroom; auto switches it unattended) · offer (default) adds the one-keypress cross-family handoff card to another signed-in family — nothing moves without your confirm · off waits for reset instead · auto hands off unattended and returns on the observed reset',
    detail: {
      controls:
        "What happens when the usage window of the family the session runs on runs out mid-work — the same for every signed-in family, no favourite. TWO rungs. The SLOT rung (within the family — Anthropic's sign-in ⇄ managed key, OpenAI's subscription ⇄ API key): whenever the walled family's OTHER slot is signed in with headroom, the wall presents a one-key slot-switch card at EVERY posture — off included (the wall is never a dead end); at auto the slot switches unattended, receipted on the wall row and in the slot state. Nothing signs out; the next turn rides the other slot. The CROSS-FAMILY rung: offer (the default) — a reached window on the home family presents a one-keypress card (family · window · reset time · spend posture) that opens the model-transition preview; confirming hands the session to the readiest usable lane of the OTHER signed-in families — the most recent sign-in first — at a safe boundary; no usable second lane, no card. off — never leaves the family, never offers; work waits for the reset. auto: a reached window hands off unattended (daemon/overnight runs) — 80% and 90% warnings are words only. Return is symmetric: once the home family's window is OBSERVED to reset (a fresh reply says so, or the provider's own stated reset moment passes) and its credential is still signed in, the same posture offers or executes the way home. Signing the home family out ends the handoff — there is no home to return to. A slot switch back is the same one key (or s on the family's row in /logins) once the walled window resets.",
      on: [
        'offer (the default): reached windows on the family you run on present the one-keypress handoff card to another signed-in family — nothing moves without your confirm, and no card appears without a usable second lane',
        'auto: a walled slot switches to its family sibling unattended, and a capped family hands off cross-family at a safe boundary — receipted both ways',
        'on the home window\'s observed reset, the same posture brings work home to the family it left',
      ],
      off: [
        'the slot rung still asks: a walled slot with a signed-in sibling shows the one-key switch card',
        'cross-family: never switches, never offers — a capped family waits for its reset (the pre-change default, selectable exactly)',
      ],
    },
  },
  {
    env: 'MERCURY_CONCOURSE',
    label: 'Session Manager at boot',
    group: 'miscellaneous',
    kind: 'enum',
    options: ['auto', 'always'],
    defaultLabel: 'off',
    summary:
      'where a plain boot LANDS — the Session Manager itself stays on either way: Off lands the Boot face · Auto lands the Session Manager when sessions are live or waiting · Always makes the board the boot home',
    detail: {
      controls:
        'Sets where a boot lands (`--concourse-off` controls whether the Session Manager is enabled). Off (default): a plain `mercury` launch lands on the Boot face, with the Session Manager at shift+← and a face row away; a prompt argument or `--continue`/`--resume` goes straight to the chat, leaving existing background sessions untouched. Auto: lands on the Session Manager when more than one session is live or one is waiting on you, otherwise the Boot face. Always: the Session Manager is the boot home. Resolution reads one bounded records summary before the chat mounts, with no daemon call or fleet discovery.',
      on: [
        'auto: >1 live session or a waiting question boots into the Session Manager',
        'always: every boot lands on the Session Manager (the chat one shift+→ away)',
        'existing sessions are never cancelled, hidden or mutated by any choice',
      ],
      off: ['plain launches land the Boot face; the Session Manager stays on — shift+← from the chat (or its face row) opens the board'],
    },
  },
] as const

export const COMMAND_SETTINGS_ROWS: readonly MenuRow[] = [
  {
    env: 'MERCURY_CACHE_TTL',
    label: 'Anthropic prompt-cache TTL pin',
    group: 'command:/caching',
    kind: 'enum',
    options: ['5m', '1h'],
    defaultLabel: 'adaptive',
    summary:
      'how long Anthropic keeps your conversation cached between prompts — Anthropic calls only; adaptive picks for you; set from /caching',
  },
] as const

export function allSettingRows(): readonly MenuRow[] {
  return [...STARTUP_MENU, ...COMMAND_SETTINGS_ROWS]
}

const RETIRED_MENU_ENV: ReadonlySet<string> = new Set(
  'MERCURY_ENGINES MERCURY_HELM_HOME MERCURY_HELM_CONSOLE MERCURY_DECK_COMPANION MERCURY_CURSUS MERCURY_PARTY MERCURY_ROOM_REMOTE MERCURY_TABULA_MINERVA MERCURY_TABULA MERCURY_TABULA_DIR MERCURY_SESSION_WORKFLOWS'.split(' '),
)

export function menuRowChoices(row: MenuRow): MenuChoice[] {
  const rest: MenuChoice[] = row.options.map(v => ({
    value: v,
    label: row.kind === 'toggle' ? (v === '0' ? 'off' : 'on') : v,
  }))
  return [{ value: null, label: `default (${row.defaultLabel})` }, ...rest]
}

export function menuRowWarning(row: MenuRow, value: string | null): string | null {
  if (row.warnWhenOn === undefined || value === null) return null
  return menuRowChoices(row).some(c => c.value === value && c.label === 'on') ? row.warnWhenOn : null
}

export function menuRowValueLabel(row: MenuRow, saved: string | null, effectiveOf: (env: string) => string | null): string {
  const choices = menuRowChoices(row)
  if (saved !== null) return choices.find(c => c.value === saved)?.label ?? JSON.stringify(saved)
  const follows = row.defaultFollows
  if (follows !== undefined && effectiveOf(follows.env) === follows.value) return follows.label
  return choices[0]!.label
}


export const BOOT_ENV_VERSION = 1

export function bootEnvPath(home: string = getMercuryHome()): string {
  return join(home, 'boot-env.json')
}

export interface BootEnvApplyResult {
  applied: Array<{ env: string; value: string }>
  envWins: string[]
  refused: Array<{ key: string; reason: string }>
  retired: string[]
}

let lastApplyResult: BootEnvApplyResult | null = null

export function bootEnvAppliedKeys(): ReadonlySet<string> {
  return new Set((lastApplyResult?.applied ?? []).map(a => a.env))
}

const BOOT_ENV_APPLIED_MARKER = 'MERCURY_BOOT_ENV_APPLIED'

export function bootEnvSelfApplied(env: NodeJS.ProcessEnv = hostEnv()): ReadonlyMap<string, string> {
  const out = new Map<string, string>()
  const raw = flagSpellings(BOOT_ENV_APPLIED_MARKER)
    .map(sp => env[sp])
    .find(v => v !== undefined)
  if (raw === undefined) return out
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    return out
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return out
  for (const [spelling, value] of Object.entries(parsed as Record<string, unknown>)) {
    if (typeof value === 'string') out.set(spelling, value)
  }
  return out
}

export function realEnvPin(
  rowEnv: string,
  env: NodeJS.ProcessEnv = hostEnv(),
): { spelling: string; value: string } | null {
  const stamped = bootEnvSelfApplied(env)
  for (const spelling of flagSpellings(rowEnv)) {
    const value = env[spelling]
    if (value === undefined) continue
    if (stamped.get(spelling) === value) continue
    return { spelling, value }
  }
  return null
}

export interface LiveBootEnvApplyResult extends BootEnvApplyResult {
  skippedNewSession: string[]
}

const SPAWN_SWITCH_MENU_ENV: ReadonlySet<string> = new Set([
  'MERCURY_SESSION_SUBAGENTS',
])

export function isLiveEnvRow(row: Pick<MenuRow, 'env' | 'applicationClass'>): boolean {
  return row.applicationClass === 'live' && !SPAWN_SWITCH_MENU_ENV.has(row.env)
}

const liveStatCache = new WeakMap<object, Map<string, string>>()
let liveFileReads = 0

export function __liveBootEnvFileReadsForTests(): number {
  return liveFileReads
}

export function statFingerprint(path: string): string | null {
  try {
    const st = statSync(path, { bigint: true })
    return `${st.dev}:${st.ino}:${st.size}:${st.mtimeNs}:${st.ctimeNs}`
  } catch (err) {
    if ((err as NodeJS.ErrnoException)?.code === 'ENOENT') return 'absent'
    return null
  }
}

function rememberedStat(env: NodeJS.ProcessEnv, path: string): string | undefined {
  return liveStatCache.get(env)?.get(path)
}

function rememberStat(env: NodeJS.ProcessEnv, path: string, fp: string): void {
  let perPath = liveStatCache.get(env)
  if (!perPath) {
    perPath = new Map<string, string>()
    liveStatCache.set(env, perPath)
  }
  perPath.set(path, fp)
}

function clearSelfAppliedLiveRows(
  env: NodeJS.ProcessEnv,
  prevSelf: ReadonlyMap<string, string>,
  nextSelf: Map<string, string>,
): void {
  for (const r of STARTUP_MENU) {
    if (!isLiveEnvRow(r)) continue
    for (const sp of flagSpellings(r.env)) {
      const stamped = prevSelf.get(sp)
      if (stamped !== undefined) {
        if (env[sp] === stamped) delete env[sp]
        nextSelf.delete(sp)
      }
    }
  }
}

function syncSelfAppliedMarker(env: NodeJS.ProcessEnv, nextSelf: ReadonlyMap<string, string>): void {
  if (nextSelf.size > 0) {
    stampFlagOnEnv(env, BOOT_ENV_APPLIED_MARKER, JSON.stringify(Object.fromEntries(nextSelf)))
  } else {
    for (const spelling of flagSpellings(BOOT_ENV_APPLIED_MARKER)) delete env[spelling]
  }
}

export function applyBootMenuEnv(
  path: string = bootEnvPath(),
  env: NodeJS.ProcessEnv = hostEnv(),
): BootEnvApplyResult | null {
  if (!flagEnabled('MERCURY_ENTER_MENU')) return null
  const fp = statFingerprint(path)
  if (fp !== null) rememberStat(env, path, fp)
  let raw: string
  try {
    raw = readFileSync(path, 'utf8')
  } catch (error) {
    if ((error as NodeJS.ErrnoException)?.code === 'ENOENT') return null
    const msg = error instanceof Error ? error.message : String(error)
    return surfaced(
      { applied: [], envWins: [], refused: [{ key: '(file)', reason: `could not be read (${msg})` }], retired: [] },
      path,
    )
  }
  const result: BootEnvApplyResult = { applied: [], envWins: [], refused: [], retired: [] }
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    result.refused.push({ key: '(file)', reason: 'not valid JSON' })
    return surfaced(result, path)
  }
  const o = parsed as { version?: unknown; env?: unknown }
  if (!o || typeof o !== 'object' || o.version !== BOOT_ENV_VERSION || o.env === null || typeof o.env !== 'object' || Array.isArray(o.env)) {
    result.refused.push({ key: '(file)', reason: `expected {version:${BOOT_ENV_VERSION}, env:{…}}` })
    return surfaced(result, path)
  }
  const byEnv = new Map<string, MenuRow>()
  for (const r of allSettingRows()) {
    for (const spelling of flagSpellings(r.env)) byEnv.set(spelling, r)
  }
  for (const [spelling, value] of bootEnvSelfApplied(env)) {
    if (env[spelling] === value) delete env[spelling]
  }
  for (const spelling of flagSpellings(BOOT_ENV_APPLIED_MARKER)) delete env[spelling]
  const appliedRows = new Set<string>()
  for (const [key, value] of Object.entries(o.env as Record<string, unknown>)) {
    const row = byEnv.get(key)
    if (!row) {
      if (RETIRED_MENU_ENV.has(key)) {
        result.retired.push(key)
        continue
      }
      result.refused.push({ key, reason: 'not a startup-menu row (anti-smuggling: unregistered keys are never applied)' })
      continue
    }
    if (appliedRows.has(row.env)) continue
    appliedRows.add(row.env)
    if (typeof value !== 'string' || !menuRowChoices(row).some(c => c.value === value)) {
      result.refused.push({ key, reason: `value ${JSON.stringify(value)} not among the row's declared choices` })
      continue
    }
    if (flagSpellings(row.env).some(sp => env[sp] !== undefined)) {
      result.envWins.push(row.env)
      continue
    }
    stampFlagOnEnv(env, row.env, value)
    result.applied.push({ env: row.env, value })
  }
  if (result.applied.length > 0) {
    const receipt: Record<string, string> = {}
    for (const a of result.applied) {
      for (const spelling of flagSpellings(a.env)) receipt[spelling] = a.value
    }
    stampFlagOnEnv(env, BOOT_ENV_APPLIED_MARKER, JSON.stringify(receipt))
  }
  return surfaced(result, path)
}

export function applyLiveBootMenuEnv(
  path: string = bootEnvPath(),
  env: NodeJS.ProcessEnv = hostEnv(),
): LiveBootEnvApplyResult | null {
  if (!flagEnabled('MERCURY_ENTER_MENU')) return null
  const fp = statFingerprint(path)
  if (fp !== null && rememberedStat(env, path) === fp) return null
  const prevSelf = bootEnvSelfApplied(env)
  const nextSelf = new Map<string, string>(prevSelf)
  const result: LiveBootEnvApplyResult = { applied: [], envWins: [], refused: [], retired: [], skippedNewSession: [] }
  if (fp === 'absent') {
    rememberStat(env, path, 'absent')
    clearSelfAppliedLiveRows(env, prevSelf, nextSelf)
    syncSelfAppliedMarker(env, nextSelf)
    return result
  }
  let raw: string
  try {
    liveFileReads += 1
    raw = readFileSync(path, 'utf8')
  } catch (err) {
    if ((err as NodeJS.ErrnoException)?.code === 'ENOENT') {
      rememberStat(env, path, 'absent')
      clearSelfAppliedLiveRows(env, prevSelf, nextSelf)
      syncSelfAppliedMarker(env, nextSelf)
      return result
    }
    if (fp !== null) rememberStat(env, path, fp)
    const msg = err instanceof Error ? err.message : String(err)
    result.refused.push({ key: '(file)', reason: `could not be read (${msg})` })
    surfaced(result, path)
    return result
  }
  if (fp !== null) rememberStat(env, path, fp)
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    result.refused.push({ key: '(file)', reason: 'not valid JSON' })
    surfaced(result, path)
    return result
  }
  const o = parsed as { version?: unknown; env?: unknown }
  if (!o || typeof o !== 'object' || o.version !== BOOT_ENV_VERSION || o.env === null || typeof o.env !== 'object' || Array.isArray(o.env)) {
    result.refused.push({ key: '(file)', reason: `expected {version:${BOOT_ENV_VERSION}, env:{…}}` })
    surfaced(result, path)
    return result
  }
  const byEnv = new Map<string, MenuRow>()
  for (const r of allSettingRows()) {
    for (const spelling of flagSpellings(r.env)) byEnv.set(spelling, r)
  }
  clearSelfAppliedLiveRows(env, prevSelf, nextSelf)
  const appliedRows = new Set<string>()
  for (const [key, value] of Object.entries(o.env as Record<string, unknown>)) {
    const row = byEnv.get(key)
    if (!row) {
      if (RETIRED_MENU_ENV.has(key)) {
        result.retired.push(key)
        continue
      }
      result.refused.push({ key, reason: 'not a startup-menu row (anti-smuggling: unregistered keys are never applied)' })
      continue
    }
    if (appliedRows.has(row.env)) continue
    appliedRows.add(row.env)
    if (typeof value !== 'string' || !menuRowChoices(row).some(c => c.value === value)) {
      result.refused.push({ key, reason: `value ${JSON.stringify(value)} not among the row's declared choices` })
      continue
    }
    if (!isLiveEnvRow(row)) {
      result.skippedNewSession.push(row.env)
      continue
    }
    if (flagSpellings(row.env).some(sp => env[sp] !== undefined)) {
      result.envWins.push(row.env)
      continue
    }
    stampFlagOnEnv(env, row.env, value)
    result.applied.push({ env: row.env, value })
    for (const spelling of flagSpellings(row.env)) nextSelf.set(spelling, value)
  }
  syncSelfAppliedMarker(env, nextSelf)
  surfaced(result, path)
  return result
}

function surfaced(result: BootEnvApplyResult, path: string): BootEnvApplyResult {
  lastApplyResult = result
  if (result.refused.length > 0) {
    for (const r of result.refused) {
      addBootNote('warn', `boot-env refused ${r.key} — ${r.reason} · ${path}`)
    }
  }
  return result
}


export function readBootEnvChoices(
  path: string = bootEnvPath(),
): Record<string, string> | null {
  try {
    const o = JSON.parse(readFileSync(path, 'utf8')) as {
      version?: unknown
      env?: unknown
    }
    if (!o || typeof o !== 'object' || o.version !== BOOT_ENV_VERSION) return null
    if (o.env === null || typeof o.env !== 'object' || Array.isArray(o.env)) return null
    const out: Record<string, string> = {}
    for (const [k, v] of Object.entries(o.env as Record<string, unknown>)) {
      if (typeof v === 'string') out[k] = v
    }
    return out
  } catch (err) {
    if ((err as NodeJS.ErrnoException)?.code !== 'ENOENT') {
      const why = err instanceof SyntaxError ? 'it is not valid JSON' : String(err)
      logForDebugging(`[boot-env] the saved boot settings at ${path} could not be read (${why})`, { level: 'warn' })
    }
    passedOver(err)
    return null
  }
}

export function readBootEnvChoicesStrict(
  path: string = bootEnvPath(),
): { ok: true; env: Record<string, string> } | { ok: false; reason: string } {
  let raw: string
  try {
    raw = readFileSync(path, 'utf8')
  } catch (err) {
    if ((err as NodeJS.ErrnoException)?.code === 'ENOENT') return { ok: true, env: {} }
    return { ok: false, reason: err instanceof Error ? err.message : String(err) }
  }
  let o: { version?: unknown; env?: unknown }
  try {
    o = JSON.parse(raw) as { version?: unknown; env?: unknown }
  } catch (err) {
    return { ok: false, reason: err instanceof Error ? err.message : String(err) }
  }
  if (!o || typeof o !== 'object' || o.version !== BOOT_ENV_VERSION || o.env === null || typeof o.env !== 'object' || Array.isArray(o.env)) {
    return { ok: false, reason: `expected {version:${BOOT_ENV_VERSION}, env:{…}}` }
  }
  const out: Record<string, string> = {}
  for (const [k, v] of Object.entries(o.env as Record<string, unknown>)) {
    if (typeof v === 'string') out[k] = v
  }
  return { ok: true, env: out }
}

export function writeBootEnvChoice(
  envKey: string,
  value: string | null,
  path: string = bootEnvPath(),
): { ok: true } | { ok: false; reason: string } {
  const row = allSettingRows().find(r => r.env === envKey)
  if (!row) return { ok: false, reason: `${envKey} is not a registered setting row` }
  if (value !== null && !menuRowChoices(row).some(c => c.value === value)) {
    return {
      ok: false,
      reason: `value ${JSON.stringify(value)} not among the row's declared choices`,
    }
  }
  const prior = readBootEnvChoicesStrict(path)
  if (!prior.ok) return { ok: false, reason: `could not be read (${prior.reason})` }
  const saved = prior.env
  const env: Record<string, string> = {}
  for (const r of allSettingRows()) {
    const sp = flagSpellings(r.env).find(s => saved[s] !== undefined)
    if (sp !== undefined && menuRowChoices(r).some(c => c.value === saved[sp])) env[r.env] = saved[sp]!
  }
  if (value === null) delete env[row.env]
  else env[row.env] = value
  const committed = saveBootDefaultsProfile(env, path)
  return committed.ok ? { ok: true } : { ok: false, reason: committed.reason }
}


export interface BootDefaultsProfileV1 {
  version: typeof BOOT_ENV_VERSION
  savedAt: string
  env: Record<string, string>
  revision: number
  digest: string
  receipt: string
}

export function profileDigestOf(env: Record<string, string>): string {
  const canonical = Object.keys(env)
    .sort()
    .map(k => `${k}=${env[k]}`)
    .join('\n')
  return createHash('sha256').update(canonical, 'utf8').digest('hex')
}

function parseBootDefaultsProfile(raw: string): { ok: true; profile: BootDefaultsProfileV1 } | { ok: false; reason: string } {
  let parsed: Partial<BootDefaultsProfileV1> & { env?: unknown }
  try {
    parsed = JSON.parse(raw) as Partial<BootDefaultsProfileV1> & { env?: unknown }
  } catch (error) {
    return { ok: false, reason: error instanceof Error ? error.message : String(error) }
  }
  if (!parsed || typeof parsed !== 'object' || parsed.version !== BOOT_ENV_VERSION || typeof parsed.env !== 'object' || parsed.env === null || Array.isArray(parsed.env)) {
    return { ok: false, reason: `expected {version:${BOOT_ENV_VERSION}, env:{…}}` }
  }
  const env = Object.fromEntries(
    Object.entries(parsed.env as Record<string, unknown>).filter(
      (e): e is [string, string] => typeof e[1] === 'string',
    ),
  )
  return {
    ok: true,
    profile: {
      version: BOOT_ENV_VERSION,
      savedAt: typeof parsed.savedAt === 'string' ? parsed.savedAt : '',
      env,
      revision: typeof parsed.revision === 'number' && Number.isFinite(parsed.revision) ? parsed.revision : 0,
      digest: typeof parsed.digest === 'string' && parsed.digest.length > 0 ? parsed.digest : profileDigestOf(env),
      receipt: typeof parsed.receipt === 'string' ? parsed.receipt : '',
    },
  }
}

export function readBootDefaultsProfileStrict(
  path: string = bootEnvPath(),
): { ok: true; profile: BootDefaultsProfileV1 | null } | { ok: false; reason: string } {
  let raw: string
  try {
    raw = readFileSync(path, 'utf8')
  } catch (error) {
    if ((error as NodeJS.ErrnoException)?.code === 'ENOENT') return { ok: true, profile: null }
    return { ok: false, reason: error instanceof Error ? error.message : String(error) }
  }
  return parseBootDefaultsProfile(raw)
}

export function readBootDefaultsProfile(path: string = bootEnvPath()): BootDefaultsProfileV1 | null {
  let raw: string
  try {
    raw = readFileSync(path, 'utf8')
  } catch (error) {
    if ((error as NodeJS.ErrnoException)?.code !== 'ENOENT') {
      logForDebugging(`[boot-env] ${path} could not be read: ${error}`, { level: 'warn' })
    }
    passedOver(error)
    return null
  }
  const parsed = parseBootDefaultsProfile(raw)
  if (!parsed.ok) {
    logForDebugging(`[boot-env] ${path} could not be parsed (${parsed.reason})`, { level: 'warn' })
    passedOver(parsed.reason)
    return null
  }
  return parsed.profile
}

export function saveBootDefaultsProfile(
  env: Record<string, string>,
  path: string = bootEnvPath(),
  opts?: {
    existingSessionsUnchanged?: number
  },
): { ok: true; revision: number; digest: string; receipt: string } | { ok: false; reason: string } {
  for (const [key, value] of Object.entries(env)) {
    const row = allSettingRows().find(r => flagSpellings(r.env).includes(key))
    if (!row) return { ok: false, reason: `${key} is not a registered setting row` }
    if (!menuRowChoices(row).some(c => c.value === value)) {
      return { ok: false, reason: `value ${JSON.stringify(value)} not among ${row.env}'s declared choices` }
    }
  }
  const paired: Record<string, string> = {}
  for (const [key, value] of Object.entries(env)) {
    const row = allSettingRows().find(r => flagSpellings(r.env).includes(key))!
    for (const sp of flagSpellings(row.env)) paired[sp] = value
  }
  const priorProfile = readBootDefaultsProfileStrict(path)
  if (!priorProfile.ok) return { ok: false, reason: `could not be read (${priorProfile.reason})` }
  const previous = priorProfile.profile
  const revision = (previous?.revision ?? 0) + 1
  const digest = profileDigestOf(paired)
  const previousChoices = previous?.env ?? {}
  const changedRows = allSettingRows().filter(row => {
    const prevSp = flagSpellings(row.env).find(sp => previousChoices[sp] !== undefined)
    const prevVal =
      prevSp !== undefined && menuRowChoices(row).some(c => c.value === previousChoices[prevSp])
        ? previousChoices[prevSp]!
        : null
    const nextVal = paired[row.env] ?? null
    return prevVal !== nextVal
  })
  const liveRows = changedRows.filter(isLiveEnvRow)
  const liveChanged = liveRows.length > 0
  const newSessionChanged = changedRows.length === 0 || changedRows.some(r => !isLiveEnvRow(r))
  const liveNames = liveRows.length <= 2 ? liveRows.map(r => r.label).join(', ') : `${liveRows.length} rows`
  const unchanged =
    opts?.existingSessionsUnchanged !== undefined && opts.existingSessionsUnchanged >= 0
      ? `${opts.existingSessionsUnchanged} existing session${opts.existingSessionsUnchanged === 1 ? '' : 's'} unchanged`
      : 'existing sessions unchanged'
  const runningCount =
    opts?.existingSessionsUnchanged !== undefined && opts.existingSessionsUnchanged >= 0
      ? ` · ${opts.existingSessionsUnchanged} running session${opts.existingSessionsUnchanged === 1 ? '' : 's'}`
      : ''
  const receipt = !liveChanged
    ? `Saved as future defaults · applies to sessions created after revision ${revision} · ${unchanged}`
    : !newSessionChanged
      ? `Saved defaults · reaches running sessions at their next turn${runningCount}`
      : `Saved defaults · ${liveNames}: running sessions at their next turn · the rest: sessions created after revision ${revision} (${unchanged})`
  const profile: BootDefaultsProfileV1 = {
    version: BOOT_ENV_VERSION,
    savedAt: new Date().toISOString(),
    env: paired,
    revision,
    digest,
    receipt,
  }
  let tmp: string | null = null
  try {
    mkdirSync(dirname(path), { recursive: true })
    tmp = `${path}.tmp-${process.pid}-${Math.random().toString(16).slice(2, 10)}`
    writeFileSync(tmp, `${JSON.stringify(profile, null, 2)}\n`, 'utf8')
    renameSync(tmp, path)
    return { ok: true, revision, digest, receipt }
  } catch (e) {
    if (tmp !== null) {
      try {
        unlinkSync(tmp)
      } catch (error) {
        passedOver(error)
      }
    }
    return { ok: false, reason: e instanceof Error ? e.message : String(e) }
  }
}


export interface EffectiveSettingRow {
  env: string
  value: string | null
  source: 'process-env' | 'profile' | 'default'
  applicationClass: 'new-session' | 'live'
}

export interface SessionEffectiveSettingsSnapshotV1 {
  schema: 1
  snapshotId: string
  sessionId: string
  profileRevision: number
  profileDigest: string
  resolvedAt: number
  rows: EffectiveSettingRow[]
}

export function resolveEffectiveSettingsSnapshot(args: {
  sessionId: string
  path?: string
  env?: NodeJS.ProcessEnv
}): SessionEffectiveSettingsSnapshotV1 {
  const processEnv = args.env ?? hostEnv()
  const profile = readBootDefaultsProfile(args.path ?? bootEnvPath())
  const rows: EffectiveSettingRow[] = STARTUP_MENU.map(row => {
    const pin = realEnvPin(row.env, processEnv)
    if (pin !== null) {
      return { env: row.env, value: pin.value, source: 'process-env', applicationClass: row.applicationClass ?? 'new-session' }
    }
    const spellings = flagSpellings(row.env)
    const profSpelling = profile ? spellings.find(sp => profile.env[sp] !== undefined) : undefined
    const profValue = profile && profSpelling !== undefined ? (profile.env[profSpelling] ?? null) : null
    if (profValue !== null && menuRowChoices(row).some(c => c.value === profValue)) {
      return { env: row.env, value: profValue, source: 'profile', applicationClass: row.applicationClass ?? 'new-session' }
    }
    return { env: row.env, value: null, source: 'default', applicationClass: row.applicationClass ?? 'new-session' }
  })
  const revision = profile?.revision ?? 0
  const digest = profile?.digest ?? profileDigestOf({})
  const rowsDigest = profileDigestOf(
    Object.fromEntries(rows.map(r => [r.env, `${r.source}:${r.value ?? ''}`])),
  )
  return {
    schema: 1,
    snapshotId: `snap-r${revision}-${rowsDigest.slice(0, 12)}`,
    sessionId: args.sessionId,
    profileRevision: revision,
    profileDigest: digest,
    resolvedAt: Date.now(),
    rows,
  }
}

let admissionSnapshot: SessionEffectiveSettingsSnapshotV1 | null = null
export function recordBootAdmissionSnapshot(snapshot: SessionEffectiveSettingsSnapshotV1): void {
  admissionSnapshot = snapshot
}
export function bootAdmissionSnapshot(): SessionEffectiveSettingsSnapshotV1 | null {
  return admissionSnapshot
}
export function __resetBootAdmissionSnapshotForTests(): void {
  admissionSnapshot = null
}


export type ExplicitApplyOutcome = 'applied' | 'queued' | 'refused' | 'no-change'

export interface ExplicitApplyReceipt {
  env: string
  outcome: ExplicitApplyOutcome
  target: string | null
  reason: string
}

export function evaluateExplicitApply(
  snapshot: SessionEffectiveSettingsSnapshotV1,
  profile: BootDefaultsProfileV1 | null,
  liveValues?: Readonly<Record<string, string | null>>,
): ExplicitApplyReceipt[] {
  return snapshot.rows.map(row => {
    const spellings = flagSpellings(row.env)
    const profSpelling = profile ? spellings.find(sp => profile.env[sp] !== undefined) : undefined
    const target = profile && profSpelling !== undefined ? (profile.env[profSpelling] ?? null) : null
    if (row.source === 'process-env') {
      return {
        env: row.env,
        outcome: 'refused',
        target,
        reason: 'pinned by the environment — explicit env always wins (the :634 law); unset it and restart to follow the saved value',
      } satisfies ExplicitApplyReceipt
    }
    const current =
      row.applicationClass === 'live' && liveValues !== undefined && row.env in liveValues
        ? (liveValues[row.env] ?? null)
        : (row.value ?? null)
    if (current === target) {
      return {
        env: row.env,
        outcome: 'no-change',
        target,
        reason: 'already at the saved value — nothing to apply',
      } satisfies ExplicitApplyReceipt
    }
    if (row.applicationClass === 'live') {
      return {
        env: row.env,
        outcome: 'queued',
        target,
        reason: SPAWN_SWITCH_MENU_ENV.has(row.env)
          ? "a session's own switch (application class: live) — lands at the session's next turn boundary through its switch; the tool leaves or rejoins the roster, reasoning restarts on the next turn, a spawn already running finishes"
          : `reaches running sessions at their next turn (application class: live) — read from boot-env.json at the next turn boundary while the session keeps its captured snapshot r${snapshot.profileRevision} for new-session rows`,
      } satisfies ExplicitApplyReceipt
    }
    return {
      env: row.env,
      outcome: 'refused',
      target,
      reason: `applies at session creation (application class: ${row.applicationClass}) — the session keeps its captured snapshot r${snapshot.profileRevision}; recreate or resume-fresh to receive the newer saved values`,
    } satisfies ExplicitApplyReceipt
  })
}
