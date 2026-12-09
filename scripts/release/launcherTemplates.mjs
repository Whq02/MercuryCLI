import { readFileSync } from 'node:fs'

export function parseEnginesNode(enginesNode) {
  const m = /^>=(\d+)\.(\d+)\.(\d+) <(\d+)$/.exec(enginesNode ?? '')
  if (!m) {
    throw new Error(
      `engines.node "${enginesNode}" does not match the ">=A.B.C <D" shape the launcher templates project from — update parseEnginesNode alongside any deliberate policy-shape change`,
    )
  }
  const major = Number(m[1])
  const minorFloor = Number(m[2])
  const patchFloor = Number(m[3])
  const ceiling = Number(m[4])
  if (ceiling !== major + 1) {
    throw new Error(`engines.node "${enginesNode}" ceiling <${ceiling} is not major+1 — one qualified major line is the contract`)
  }
  return { major, minorFloor, patchFloor, range: enginesNode, label: `Node ${major} LTS` }
}

export function verbSurfaceFromSource(mainSource, cliSource) {
  const firstWord = spec => spec.trim().split(/[\s<[]/)[0]
  const commands = []
  const sites = [...mainSource.matchAll(/\bprogram\s*\.command\('([^']+)'/g)]
  for (let i = 0; i < sites.length; i++) {
    const site = sites[i]
    const end = i + 1 < sites.length ? sites[i + 1].index : mainSource.length
    const segment = mainSource.slice(site.index + site[0].length, end)
    const nested = segment.indexOf('.command(')
    const own = nested === -1 ? segment : segment.slice(0, nested)
    const aliases = [...own.matchAll(/\.alias\('([^']+)'\)/g)].map(m => m[1])
    commands.push({ name: firstWord(site[1]), aliases })
  }
  const loop = /for \(const \[name, (?:description, )?usage\] of \[([\s\S]*?)\] as const\)/.exec(mainSource)
  if (loop) {
    for (const row of loop[1].matchAll(/\[\s*'([^']+)'/g)) {
      commands.push({ name: firstWord(row[1]), aliases: [] })
    }
  }
  const fastPath = [...cliSource.matchAll(/args\[0\] === '([^']+)'/g)].map(m => m[1]).filter(v => !v.startsWith('-'))
  if (commands.length === 0 || fastPath.length === 0) {
    throw new Error(
      `the launcher templates could not read the product's verb surface from ${VERB_SOURCES.join(', ')} + ${FAST_PATH_SOURCES.join(', ')} — update verbSurfaceFromSource alongside any deliberate registration-shape change (a stale skip list lets a verb be cancelled into never running)`,
    )
  }
  return { commands, fastPath }
}

const VERB_SOURCES = ['src/boot/main.tsx', 'src/boot/main/sessionDoors.ts', 'src/boot/main/subcommands.ts']
const FAST_PATH_SOURCES = ['src/boot/entrypoints/cli.tsx', 'src/boot/entrypoints/dispatch.ts']
export const POLICY_SOURCES = [...VERB_SOURCES, ...FAST_PATH_SOURCES]

export function splashSkipVerbsFrom(surface) {
  const verbs = new Set()
  for (const command of surface.commands) {
    verbs.add(command.name)
    for (const alias of command.aliases) verbs.add(alias)
  }
  for (const verb of surface.fastPath) verbs.add(verb)
  return [...verbs].sort()
}

export const SPLASH_SKIP_VERBS = splashSkipVerbsFrom(
  verbSurfaceFromSource(
    VERB_SOURCES.map(path => readFileSync(new URL(`../../${path}`, import.meta.url), 'utf8')).join('\n'),
    FAST_PATH_SOURCES.map(path => readFileSync(new URL(`../../${path}`, import.meta.url), 'utf8')).join('\n'),
  ),
)

export const SPLASH_SKIP_FLAGS = ['-h', '--help', '-v', '-V', '--version']


export const SPLASH_VERSION_TTY_PROBE_JS =
  `const a=process.argv.slice(1);const f=[${SPLASH_SKIP_FLAGS.map(f => `'${f}'`).join(',')}];` +
  "const d=a.length>0&&a[0].charAt(0)==='-';const e=a.indexOf('--');" +
  "process.stdout.write(process.versions.node+' '+(process.stdin.isTTY&&!d&&!a.some(x=>f.includes(x))?'1':'0')+' '+(a[0]==='install'&&(e<0?a:a.slice(0,e)).includes('--dry-run')?'1':'0'))"

export const UI_HEAP_ARG = '--max-semi-space-size=32'
export const VENDORED_RUNTIME_POSIX = 'vendor/node/bin/node'
export const VENDORED_RUNTIME_WIN32 = 'vendor\\node\\node.exe'

export function posixRefusals(p) {
  return {
    nodeMissing: [
      'mercury: no usable Node runtime — none of the three rungs answered:',
      `         1. MERCURY_NODE is unset, or names no executable file (point it at a Node ${p.major}.x binary to choose one explicitly)`,
      `         2. no vendored runtime at {dir}/${VENDORED_RUNTIME_POSIX} (re-extract the release archive intact — it carries one)`,
      `         3. no 'node' on PATH (install ${p.label}, ${p.range}, from https://nodejs.org)`,
    ],
    nodeUnsupported: [
      `mercury: ${p.label} (${p.range}) is required (found {found} at {node})`,
      `         install a current Node ${p.major}.x from https://nodejs.org, point MERCURY_NODE at one, or re-extract the release archive for its vendored runtime`,
    ],
    bundleMissing: [
      'mercury: mercury.mjs is missing beside this launcher ({dir})',
      '         re-extract the release archive intact',
    ],
  }
}

export const STATIC_BANNER_TONES = {
  3: { red: '1;38;2;221;68;68', muted: '38;2;140;133;118' },
  2: { red: '1;38;5;167', muted: '38;5;245' },
  1: { red: '1;31', muted: '37' },
}

const shEcho = (lines, indent, words) =>
  lines.map(line => `${indent}echo "${line.replace(/\{(\w+)\}/g, (_, name) => words[name])}" >&2`).join('\n')

export function staticWordmark() {
  return `  _mercury_banner_depth=1
  if [ "\${FORCE_COLOR+x}" = x ]; then
    case "$FORCE_COLOR" in
      ''|1|true) _mercury_banner_depth=1 ;;
      2|3) _mercury_banner_depth="$FORCE_COLOR" ;;
      *) _mercury_banner_depth=0 ;;
    esac
  elif [ -n "\${NO_COLOR:-}" ]; then
    _mercury_banner_depth=0
  else
    case "\${TERM:-}" in
      ''|dumb) _mercury_banner_depth=0 ;;
      linux) _mercury_banner_depth=1 ;;
      *)
        case "\${COLORTERM:-}:\${TERM_PROGRAM:-}:\${TERM:-}" in
          truecolor:*|24bit:*|*:iTerm.app:*|*:WezTerm:*|*:vscode:*|*:ghostty:*|*:*:xterm-kitty|*:*:xterm-ghostty|*:*:wezterm) _mercury_banner_depth=3 ;;
          *256color*) _mercury_banner_depth=2 ;;
        esac ;;
    esac
  fi
  case "$_mercury_banner_depth" in
${[3, 2, 1].map(depth => `    ${depth}) _mercury_banner_red='\\033[${STATIC_BANNER_TONES[depth].red}m'; _mercury_banner_muted='\\033[${STATIC_BANNER_TONES[depth].muted}m'; _mercury_banner_reset='\\033[0m' ;;`).join('\n')}
    *) _mercury_banner_red=''; _mercury_banner_muted=''; _mercury_banner_reset='' ;;
  esac
  printf '\\n  %b\\342\\234\\246 MERCURY%b %b\\302\\267 %s%b\\n\\n' "$_mercury_banner_red" "$_mercury_banner_reset" "$_mercury_banner_muted" "$PWD" "$_mercury_banner_reset"`
}

function carriedLibraries(pack) {
  return `if [ -z "$nodev" ] && [ "$node_bin" = "${pack}/bin/node" ] && [ -f "${pack}/lib/libatomic.so.1" ]; then
  carried="\${LD_LIBRARY_PATH:+$LD_LIBRARY_PATH:}${pack}/lib"
  nodev=$(LD_LIBRARY_PATH="$carried" "$node_bin" -p 'process.versions.node' 2>/dev/null)
  if [ -n "$nodev" ]; then
    LD_LIBRARY_PATH="$carried"
    MERCURY_NODE_LIBRARIES="${pack}/lib"
    export LD_LIBRARY_PATH MERCURY_NODE_LIBRARIES
  fi
fi`
}

export function posixLauncher(p) {
  const words = posixRefusals(p)
  return `#!/bin/sh
# Mercury launcher — self-locating, argument-forwarding. Runs on the Node
# runtime beside it (vendor/node — every release archive carries one), or on
# MERCURY_NODE / a PATH node inside ${p.label} (${p.range}).
dir=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
# ── the runtime (three rungs, first hit wins): MERCURY_NODE (an explicit
# binary) · the vendored runtime beside the bundle · a PATH node. No rung is
# silent: a pinned-but-missing MERCURY_NODE refuses here, and the rung picked
# is checked against the FULL supported range below.
node_missing() {
${shEcho(words.nodeMissing, '  ', { dir: '$dir' })}
  exit 1
}
node_bin=""
if [ -n "\${MERCURY_NODE:-}" ]; then
  if [ -f "$MERCURY_NODE" ] && [ -x "$MERCURY_NODE" ]; then node_bin="$MERCURY_NODE"; else node_missing; fi
elif [ -f "$dir/${VENDORED_RUNTIME_POSIX}" ] && [ -x "$dir/${VENDORED_RUNTIME_POSIX}" ]; then
  node_bin="$dir/${VENDORED_RUNTIME_POSIX}"
elif command -v node >/dev/null 2>&1; then
  node_bin="$(command -v node)"
else
  node_missing
fi
node_unsupported() {
${shEcho(words.nodeUnsupported, '  ', { found: '$("$node_bin" -v 2>/dev/null || echo none)', node: '$node_bin' })}
  exit 1
}
nodev=$("$node_bin" -p 'process.versions.node' 2>/dev/null)
${carriedLibraries('$dir/vendor/node')}
case "$nodev" in ${p.major}.*) ;; *) node_unsupported ;; esac
case "$nodev" in *-*) node_unsupported ;; esac
nodemin=\${nodev#*.}; nodemin=\${nodemin%%.*}
case "$nodemin" in ''|*[!0-9]*) node_unsupported ;; esac
[ "$nodemin" -ge ${p.minorFloor} ] || node_unsupported
if [ ! -f "$dir/mercury.mjs" ]; then
${shEcho(words.bundleMissing, '  ', { dir: '$dir' })}
  exit 1
fi
# ── the bare-boot decision (computed once; the provenance line and the enter
# screen share it): a subcommand verb as the first argument, any leading-dash
# first argument, or a print/help/version flag anywhere boots straight.
MERCURY_TAKEOVER=1
case "\${1:-}" in
  ${SPLASH_SKIP_VERBS.join('|')}) MERCURY_TAKEOVER=0 ;;
  -*) MERCURY_TAKEOVER=0 ;;
esac
for _mercury_arg in "$@"; do
  case "$_mercury_arg" in
    ${SPLASH_SKIP_FLAGS.join('|')}) MERCURY_TAKEOVER=0 ;;
  esac
done
# ── the enter screen (interactive TTY boots only) ───────────────────────────
# Verbs, flags and piped/redirected stdio boot straight (the bare-boot
# decision above) — the enter screen never breaks scripted use.
# MERCURY_NO_BANNER=1 / MERCURY_SPLASH=off skip it; MERCURY_SPLASH=static
# keeps the one-line wordmark.
MERCURY_SA_ENTER=none
if [ "$MERCURY_TAKEOVER" = "1" ] && [ -t 0 ] && [ -t 1 ] \\
   && [ "\${MERCURY_NO_BANNER:-0}" != "1" ] && [ "\${MERCURY_SPLASH:-}" != "off" ]; then
  if [ -f "$dir/splash.mjs" ] && [ -f "$dir/splash-core.mjs" ] && [ "\${MERCURY_SPLASH:-}" != "static" ]; then MERCURY_SA_ENTER=screen
  else MERCURY_SA_ENTER=wordmark
  fi
fi
# ── artifact provenance (LANE LW: bare interactive boots; warn-only, never a gate)
# The shipped verifier prints ONE stderr line when the payload is unsigned,
# tampered, or signed by a key outside the trusted roster — and nothing when
# signed. It always exits 0, and \`|| true\` holds even a crash harmless: a
# provenance verdict may never cost a boot. Verbs (install, update, health),
# flags (--version, --help) and piped/scripted boots skip it — ONE line per
# session, never one per launcher run inside an install — and \`mercury
# health\` carries the full record. The enter screen runs the same verifier
# beside the launch and says its line as it leaves, so this launcher starts
# no Node before the runtime on that boot.
if [ "$MERCURY_TAKEOVER" = "1" ] && [ "$MERCURY_SA_ENTER" != "screen" ] && [ -t 0 ] && [ -t 2 ] && [ -f "$dir/verify-artifact.mjs" ]; then
  "$node_bin" "$dir/verify-artifact.mjs" --launcher || true
fi
# ── the config home (three rungs — runtime + splash resolve identically) ────
if [ -n "\${MERCURY_CONFIG_DIR:-}" ]; then MERCURY_SA_HOME="$MERCURY_CONFIG_DIR"
elif [ -n "\${MERCURY_HOME:-}" ]; then MERCURY_SA_HOME="$MERCURY_HOME"
elif [ -n "\${HOME:-}" ]; then MERCURY_SA_HOME="$HOME/.mercury"
else MERCURY_SA_HOME=""
fi
# ── compile cache: V8 code cache for the bundle parse ───────────────
# Must be in the ENVIRONMENT before node compiles the entry — an in-process
# call cannot cover the already-compiled main module (~0.7s parse of a 20MB
# bundle on the field HDD host). Node creates the dir and silently disables
# on failure; an operator's own NODE_COMPILE_CACHE wins, and
# NODE_DISABLE_COMPILE_CACHE opts out entirely. Covers the splash run too.
if [ "\${1:-}" = "install" ]; then for _mercury_arg in "$@"; do case "$_mercury_arg" in --) break ;; --dry-run) NODE_DISABLE_COMPILE_CACHE=1; export NODE_DISABLE_COMPILE_CACHE; break ;; esac; done; fi
if [ -n "$MERCURY_SA_HOME" ] && [ -z "\${NODE_COMPILE_CACHE:-}" ] && [ -z "\${NODE_DISABLE_COMPILE_CACHE:-}" ]; then
  NODE_COMPILE_CACHE="$MERCURY_SA_HOME/compile-cache"
  export NODE_COMPILE_CACHE
fi
if [ "$MERCURY_SA_ENTER" = "screen" ]; then
  #mint THIS launch's opaque id — env-down only, never parsed back.
  # The splash embeds it in the receipt; the runtime consumes only its own,
  # so simultaneous launches sharing one home stay isolated.
  MERCURY_LAUNCH_ID="posix-$$-$(date +%s 2>/dev/null || echo 0)"
  export MERCURY_LAUNCH_ID
  # THE ENTER SCREEN RUNS BESIDE THE RUNTIME: the runtime starts the
  # splash as its own child and loads while it plays, touching the
  # terminal only after the splash has exited. It reads the exit code
  # itself (0 handoff+HELD · 20 handoff+RESTORED · 130 cancel · else
  # abnormal), so this launcher parses nothing.
  MERCURY_SPLASH_DELEGATED=1
  export MERCURY_SPLASH_DELEGATED
elif [ "$MERCURY_SA_ENTER" = "wordmark" ]; then
${staticWordmark()}
fi
# ONE PROCESS: exec replaces this shell with the runtime, so the pid a
# script that started it holds IS the runtime's. A child instead meant
# TERM/KILL/INT to this pid died with the shell and orphaned the run (it
# finished the turn, billed the calls, wrote its rows after the caller had
# moved on), and ctrl+z stopped only the child while the shell kept the
# foreground group — the terminal was dead until an outside kill -CONT.
# The runtime's own exit paths (its signal handlers, its crash exits, its
# failsafe timer) restore the terminal modes; the shell's post-child heal
# covered only a SIGKILL, where no process remains to write restore bytes
# in either shape.
exec "$node_bin" ${UI_HEAP_ARG} "$dir/mercury.mjs" "$@"
`
}

export function cmdLauncher(p) {
  return `@echo off\r
setlocal\r
set "NoDefaultCurrentDirectoryInExePath=1"\r
set "DIR=%~dp0"\r
rem The native launcher beside this script takes the whole launch when it can\r
rem start. This script makes a new empty folder for it and names the folder;\r
rem the launcher's first act is to create the file \"started\" in it, and it\r
rem goes no further when it cannot. A launcher that an application-control\r
rem policy refuses leaves no such file: the launch goes on below, as it did\r
rem before there was one, and an empty file in TEMP named for the launcher's\r
rem size and folder keeps later starts from trying it again. Delete that\r
rem file to have it tried once more. %RANDOM% repeats across starts in the\r
rem same second, so a folder name that is taken is tried again under the\r
rem next number.\r
if not exist "%DIR%mercury.exe" goto :script_road\r
if not defined TEMP goto :script_road\r
set "NATIVE_AT=%DIR%"\r
set "NATIVE_AT=%NATIVE_AT:\\=_%"\r
set "NATIVE_AT=%NATIVE_AT:/=_%"\r
set "NATIVE_AT=%NATIVE_AT::=_%"\r
for %%F in ("%DIR%mercury.exe") do set "NATIVE_REFUSED=%TEMP%\\mercury-exe-refused-%%~zF-%NATIVE_AT%"\r
set "NATIVE_AT="\r
if exist "%NATIVE_REFUSED%" goto :native_unreserved\r
set "NATIVE_TRY=0"\r
:native_reserve\r
set /a NATIVE_TRY+=1\r
if %NATIVE_TRY% gtr 16 goto :native_unreserved\r
set "MERCURY_SA_STARTED=%TEMP%\\mercury-native-%RANDOM%%RANDOM%-%NATIVE_TRY%"\r
mkdir "%MERCURY_SA_STARTED%" 2>nul\r
if errorlevel 1 goto :native_reserve\r
set "NATIVE_TRY="\r
"%DIR%mercury.exe" %*\r
set "NATIVE_EXIT=%errorlevel%"\r
if exist "%MERCURY_SA_STARTED%\\started" goto :native_ran\r
rmdir "%MERCURY_SA_STARTED%" 2>nul\r
copy /y nul "%NATIVE_REFUSED%" >nul 2>nul\r
:native_unreserved\r
set "MERCURY_SA_STARTED="\r
set "NATIVE_REFUSED="\r
set "NATIVE_TRY="\r
set "NATIVE_EXIT="\r
goto :script_road\r
:native_ran\r
del "%MERCURY_SA_STARTED%\\started" 2>nul\r
rmdir "%MERCURY_SA_STARTED%" 2>nul\r
exit /b %NATIVE_EXIT%\r
:script_road\r
rem Console UTF-8: Mercury's frame delivery writes raw UTF-8 to the console\r
rem fd, decoded under the console codepage — the CP437/850 legacy default\r
rem garbles every box-drawing glyph (\`ΓöÇ\` mojibake). chcp 65001 sets BOTH\r
rem input+output codepages. Deliberately not restored here (locale-proof\r
rem batch parsing of chcp output is not worth the risk; a new console tab\r
rem starts at the profile codepage anyway) — the runtime seam restores only\r
rem what IT changes. On success the PRESET marker tells the runtime seam to\r
rem skip even its query spawn (one less chcp.com per boot).\r
chcp 65001 >nul 2>nul\r
if not errorlevel 1 set "MERCURY_WIN32_UTF8_PRESET=1"\r
rem ── the runtime (three rungs, first hit wins): MERCURY_NODE (an explicit\r
rem binary) · the vendored runtime beside the bundle (${VENDORED_RUNTIME_WIN32})\r
rem · a PATH node. Sequential top-level ifs only: a path with parentheses\r
rem inside a parenthesized block would abort the batch. No rung is silent —\r
rem a pinned-but-missing MERCURY_NODE refuses, and the rung picked is\r
rem checked against the FULL supported range below.\r
set "NODEBIN="\r
if defined MERCURY_NODE set "NODEBIN=%MERCURY_NODE%"\r
if defined NODEBIN if not exist "%NODEBIN%" goto :node_missing\r
if not defined NODEBIN if exist "%DIR%${VENDORED_RUNTIME_WIN32}" set "NODEBIN=%DIR%${VENDORED_RUNTIME_WIN32}"\r
if not defined NODEBIN where node >nul 2>nul\r
if not defined NODEBIN if not errorlevel 1 set "NODEBIN=node"\r
if not defined NODEBIN goto :node_missing\r
rem ONE probe: version + interactivity in a single node start.\r
rem stdout is captured, so the interactivity verdict reads STDIN — a\r
rem user-redirected stdout is caught by the splash's own out.isTTY\r
rem self-guard (exit 0, silent). User args still ride BEHIND the --\r
rem terminator — else node consumes --version/-p/-h as ITS OWN flags and the\r
rem skip-flag law inverts.\r
rem the capture is a TEMP FILE, not a for /f over the\r
rem command — the old form re-parsed raw %%* through cmd a SECOND time\r
rem inside the for-command (with\r
rem USER argv as the payload). The probe line forwards argv exactly like\r
rem the boot line does, and the for /f reads only OUR probe's own\r
rem single-line digits-and-dots output back from the file.\r
set "NODEV="\r
set "NODETTY="\r
set "NODEDRY="\r
rem %RANDOM% is time-seeded per process — two same-second launches collide;\r
rem the %TIME% tail (colon-stripped, path-safe) discriminates them. TEMP\r
rem unset/unwritable ⇒ the file never appears and the probe falls to a\r
rem STRAIGHT boot below (the in-bundle entry gate owns the version refusal\r
rem there); an ancient node that runs-but-prints-garbage still leaves a\r
rem file, so the clean version refusal is preserved.\r
set "MERCURY_PROBE_OUT=%TEMP%\\mercury-probe-%RANDOM%-%TIME::=%.txt"\r
if not defined TEMP set "MERCURY_PROBE_OUT=%DIR%mercury-probe-%RANDOM%-%TIME::=%.txt"\r
"%NODEBIN%" -e "${SPLASH_VERSION_TTY_PROBE_JS}" >"%MERCURY_PROBE_OUT%" 2>nul -- %*\r
if not exist "%MERCURY_PROBE_OUT%" goto :boot\r
for /f "usebackq tokens=1,2,3" %%v in ("%MERCURY_PROBE_OUT%") do (set "NODEV=%%v" & set "NODETTY=%%w" & set "NODEDRY=%%x")\r
del /q "%MERCURY_PROBE_OUT%" >nul 2>nul\r
if not defined NODEV set "NODEV=none"\r
echo %NODEV%| findstr /r /c:"^${p.major}\\.[0-9][0-9]*\\.[0-9][0-9]*$" >nul || goto :node_unsupported\r
for /f "tokens=2 delims=." %%m in ("%NODEV%") do set "NODEMIN=%%m"\r
if %NODEMIN% LSS ${p.minorFloor} goto :node_unsupported\r
if not exist "%DIR%mercury.mjs" (\r
  echo mercury: mercury.mjs is missing beside this launcher 1>&2\r
  exit /b 1\r
)\r
rem ── the bare-boot decision (computed once; the provenance line and the\r
rem enter screen share it): the probe folded the TTY, dash and flag laws\r
rem into NODETTY; a subcommand verb as the first argument boots straight too.\r
set "MERCURY_TAKEOVER=1"\r
for %%v in (${SPLASH_SKIP_VERBS.join(' ')}) do if "%~1"=="%%v" set "MERCURY_TAKEOVER=0"\r
if not "%NODETTY%"=="1" set "MERCURY_TAKEOVER=0"\r
rem ── artifact provenance (LANE LW: bare interactive boots; warn-only, no gate)\r
rem One stderr line on unsigned/tampered/unknown-key, silence when signed;\r
rem the errorlevel is deliberately never consulted — a provenance verdict\r
rem (or a verifier crash) can never cost a boot. Verbs, flags and piped/\r
rem scripted boots skip it (the bare-boot decision above) — ONE line per\r
rem session, never one per launcher run inside an install — so automation\r
rem stays byte-clean.\r
if "%MERCURY_TAKEOVER%"=="1" if exist "%DIR%verify-artifact.mjs" "%NODEBIN%" "%DIR%verify-artifact.mjs" --launcher\r
rem ── the config home (three rungs — runtime + splash resolve identically) ──\r
set "MERCURY_SA_HOME="\r
if defined MERCURY_CONFIG_DIR set "MERCURY_SA_HOME=%MERCURY_CONFIG_DIR%"\r
if not defined MERCURY_SA_HOME if defined MERCURY_HOME set "MERCURY_SA_HOME=%MERCURY_HOME%"\r
if not defined MERCURY_SA_HOME set "MERCURY_SA_HOME=%USERPROFILE%\\.mercury"\r
rem ── compile cache: V8 code cache for the bundle parse ─────────────\r
rem Must be in the environment BEFORE node compiles the entry (~0.7s parse\r
rem of the 20MB bundle on the field HDD host). Node creates the dir and\r
rem silently disables on failure; an operator's own NODE_COMPILE_CACHE wins,\r
rem NODE_DISABLE_COMPILE_CACHE opts out. Covers the splash run too.\r
rem THE WIN32 PATH BOUND (TASK-017 S2): a cache dir past 200 chars makes\r
rem node's cache machinery SPIN at one core with no output (TASK-014\r
rem w1-f15-01) — and the env form runs BEFORE any Mercury JS, so the\r
rem in-process guard (compileCachePath.ts, same 200 + \\\\?\\ opt-out)\r
rem cannot cover a launcher boot. Over the bound: skip the cache, boot on.\r
if "%NODEDRY%"=="1" set "NODE_DISABLE_COMPILE_CACHE=1"\r
set "MERCURY_SA_CACHE=%MERCURY_SA_HOME%\\compile-cache"\r
set "MERCURY_SA_CACHE_OVER="\r
if not "%MERCURY_SA_CACHE:~200%"=="" set "MERCURY_SA_CACHE_OVER=1"\r
if "%MERCURY_SA_CACHE:~0,4%"=="\\\\?\\" set "MERCURY_SA_CACHE_OVER="\r
if not defined MERCURY_SA_CACHE_OVER if not defined NODE_COMPILE_CACHE if not defined NODE_DISABLE_COMPILE_CACHE set "NODE_COMPILE_CACHE=%MERCURY_SA_CACHE%"\r
set "MERCURY_SA_CACHE="\r
set "MERCURY_SA_CACHE_OVER="\r
rem ── the enter screen (interactive TTY boots only) ──────────────────────────\r
rem Verbs, flags and piped stdio boot straight (the bare-boot decision\r
rem above). The splash self-guards non-TTY too — every gap stays safe.\r
if not "%MERCURY_TAKEOVER%"=="1" goto :boot\r
if not exist "%DIR%splash.mjs" goto :boot\r
if "%MERCURY_NO_BANNER%"=="1" goto :boot\r
if "%MERCURY_SPLASH%"=="off" goto :boot\r
if "%MERCURY_SPLASH%"=="static" goto :boot\r
rem LH-01: mint THIS launch's opaque id — env-down only, never parsed back\r
rem by any shell. %RANDOM% is time-seeded per process (same-second launches\r
rem collide), so the %TIME% centiseconds tail discriminates. The splash\r
rem embeds it in the receipt; the runtime consumes only its own.\r
set "MERCURY_LAUNCH_ID=cmd-%RANDOM%%RANDOM%-%TIME::=%"\r
"%NODEBIN%" "%DIR%splash.mjs"\r
set "MERCURY_SA_EXIT=%errorlevel%"\r
rem THE EXIT-CODE HANDOVER: this block parses NOTHING\r
rem the splash writes. A set /p read of a plain-text receipt here fails —\r
rem against the LF-only receipt the first read swallowed the WHOLE file\r
rem into a multi-line %%MERCURY_SA_ACT%%, whose first \`if "%%...%%"\`\r
rem expansion was a malformed command: cmd ABORTED THE BATCH, node never\r
rem started, and the held alt-screen stranded the operator on the splash\r
rem frame (every Windows interactive boot). Numeric compares only now —\r
rem no batch line ever expands product-written data. Action/dir ride\r
rem splash-action.json to the RUNTIME consumer (MERCURY_SPLASH_HANDOFF=1).\r
rem   0 = handoff, screen HELD: set the alt-held marker (MERCURY_FULLSCREEN not 0)\r
rem   20 = handoff, screen RESTORED (inline mode): boot, no marker\r
rem   130 = cancel (Ctrl-C / idle): stand down, boot nothing\r
rem   else = abnormal splash death: heal the terminal, boot plain\r
if "%MERCURY_SA_EXIT%"=="130" exit /b 0\r
if "%MERCURY_SA_EXIT%"=="0" goto :sa_handoff\r
if "%MERCURY_SA_EXIT%"=="20" goto :sa_handoff\r
"%NODEBIN%" -e "process.stdout.write('\\x1b[?2026l\\x1b[0m\\x1b[?1007l\\x1b[?1049l\\x1b[?25h\\x1b]111\\x07')" >nul 2>nul\r
goto :boot\r
:sa_handoff\r
set "MERCURY_SPLASH_HANDOFF=1"\r
if "%MERCURY_SA_EXIT%"=="0" if not "%MERCURY_FULLSCREEN%"=="0" set "MERCURY_ALT_HELD=1"\r
:boot\r
"%NODEBIN%" ${UI_HEAP_ARG} "%DIR%mercury.mjs" %*\r
set "RT_EXIT=%errorlevel%"\r
rem post-child heal (FN-002 F1, field T4): a killed/crashed runtime cannot\r
rem restore terminal modes — the launcher is the only cover. TTY-gated\r
rem (%NODETTY%) so piped/redirected runs stay byte-clean (UI-114); skipped\r
rem on exit 0 (a clean exit restored its own modes); exit code preserved.\r
rem Focus tracking (?1004l) is re-reset AFTER ?1049l: on win32 a reset before\r
rem the alt-screen exit lands on the alt buffer, so 1004 stays armed on the\r
rem main buffer and focus flips spew ^[[I/^[[O at the dead prompt (TASK-005 L4).\r
if "%NODETTY%"=="1" if not "%RT_EXIT%"=="0" "%NODEBIN%" -e "process.stdout.isTTY&&process.stdout.write('\\x1b[?2026l\\x1b[0m\\x1b[?1000l\\x1b[?1002l\\x1b[?1003l\\x1b[?1006l\\x1b[?1004l\\x1b[?2004l\\x1b[?1007l\\x1b[?1049l\\x1b[?1004l\\x1b[?25h\\x1b]111\\x07')" 2>nul\r
exit /b %RT_EXIT%\r
:node_unsupported\r
rem the range's < and > must be caret-escaped INSIDE the echo — unescaped\r
rem they are parsed as redirects and the refusal never prints (it also\r
rem planted a stray '=24.11.0' file beside the cwd).\r
echo mercury: ${p.label} ^(${p.range.replace(/([<>])/g, '^$1')}^) is required, found %NODEV% 1>&2\r
echo          install a current Node ${p.major}.x from https://nodejs.org, point MERCURY_NODE at one, or re-extract the release archive for its vendored runtime 1>&2\r
exit /b 1\r
:node_missing\r
rem No rung answered. Neither MERCURY_NODE nor the launcher directory is\r
rem echoed: a value with cmd metacharacters would run inside the echo.\r
echo mercury: no usable Node runtime - none of the three rungs answered: 1>&2\r
echo          1. MERCURY_NODE is unset, or names no existing file ^(point it at a Node ${p.major}.x binary to choose one explicitly^) 1>&2\r
echo          2. no vendored runtime beside this launcher at ${VENDORED_RUNTIME_WIN32} ^(re-extract the release archive intact - it carries one^) 1>&2\r
echo          3. no 'node' on PATH ^(install ${p.label}, ${p.range.replace(/([<>])/g, '^$1')}, from https://nodejs.org^) 1>&2\r
exit /b 1\r
`
}

export function ps1Launcher(p) {
  return `# Mercury launcher (PowerShell) - needs ${p.label} (${p.range})
$dir = $PSScriptRoot
# PS-01: launcher-owned environment keys are a REVERSIBLE
# transaction. Invoked from an interactive PowerShell session this script
# runs in the CALLER'S runspace — markers left behind would make a later
# splash-skipping run inherit a stale held-screen claim and unrelated node
# runs inherit Mercury's compile-cache location. Snapshot here, restore in
# the finally below on EVERY outcome (ready, cancel, refusal, child error).
# Console encodings stay deliberately unrestored (the
# rule: the runtime seam restores only what IT changes).
$mercuryOwnedEnv = @('MERCURY_SPLASH_HANDOFF','MERCURY_ALT_HELD','MERCURY_LAUNCH_ID','MERCURY_WIN32_UTF8_PRESET','MERCURY_LAUNCHER','NODE_COMPILE_CACHE','NODE_DISABLE_COMPILE_CACHE','NoDefaultCurrentDirectoryInExePath','MERCURY_SA_STARTED')
$mercuryEnvSnapshot = @{}
foreach ($k in $mercuryOwnedEnv) { $mercuryEnvSnapshot[$k] = [Environment]::GetEnvironmentVariable($k) }
try {
$env:NoDefaultCurrentDirectoryInExePath = '1'
# The launcher marker: argv reached this script through PowerShell's own
# parameter binder, which drops the first -- (the end-of-parameters token)
# before any script sees it, so the runtime's option-boundary hint can say
# the true PowerShell form. Restored with the other owned keys below.
$env:MERCURY_LAUNCHER = 'ps1'
# Console UTF-8: raw UTF-8 frame bytes decode under the console codepage —
# set BOTH encodings (SetConsoleCP + SetConsoleOutputCP equivalent). Never
# restored here; the runtime seam restores only what IT changes. The PRESET
# marker lets the runtime seam skip even its chcp query spawn.
try {
  [Console]::OutputEncoding = New-Object System.Text.UTF8Encoding $false
  [Console]::InputEncoding = New-Object System.Text.UTF8Encoding $false
  $OutputEncoding = New-Object System.Text.UTF8Encoding $false
  $env:MERCURY_WIN32_UTF8_PRESET = '1'
} catch { }
# The native launcher beside this script takes the whole launch when it can
# start. This script makes a new empty folder for it and names the folder; the
# launcher's first act is to create the file "started" in it, and it goes no
# further when it cannot. A launcher that an application-control policy
# refuses leaves no such file: the launch goes on below, as it did before
# there was one, and an empty file in TEMP named for the launcher's size and
# folder keeps later starts from trying it again. Delete that file to have it
# tried once more. The folder is named by a new GUID and is used only when
# nothing was there; afterwards this script removes "started" and the folder
# if it is empty, and nothing else. Input piped inside a PowerShell session
# can be read again for the road below. The redirected stdin of a script
# started with -File can be read once, so with it this script goes straight
# on below.
$nativeLauncher = Join-Path $dir 'mercury.exe'
$nativeRereadable = (-not $MyInvocation.ExpectingInput -or $input -is [ICloneable]) -and
    -not $ExecutionContext.SessionState.PSVariable.GetValue('mercuryShimReadOnce', $false)
if ($env:TEMP -and $nativeRereadable -and (Test-Path -LiteralPath $nativeLauncher -PathType Leaf)) {
  $nativeRefused = Join-Path $env:TEMP ('mercury-exe-refused-' + (Get-Item -LiteralPath $nativeLauncher).Length + '-' + (($dir.TrimEnd('\\', '/') + '\\') -replace '[\\\\/:]', '_'))
  $nativeRoom = Join-Path $env:TEMP ('mercury-native-' + [Guid]::NewGuid().ToString('N'))
  $nativeReserved = $false
  try {
    if (-not (Test-Path -LiteralPath $nativeRefused) -and -not (Test-Path -LiteralPath $nativeRoom)) {
      [void][IO.Directory]::CreateDirectory($nativeRoom)
      $nativeReserved = $true
    }
  } catch { }
  if ($nativeReserved) {
    $env:MERCURY_SA_STARTED = $nativeRoom
    try {
      if ($MyInvocation.ExpectingInput) { $input | & $nativeLauncher @args } else { & $nativeLauncher @args }
    } catch { }
    $nativeExit = $LASTEXITCODE
    Remove-Item Env:MERCURY_SA_STARTED -ErrorAction SilentlyContinue
    $nativeStarted = Join-Path $nativeRoom 'started'
    $nativeRan = Test-Path -LiteralPath $nativeStarted -PathType Leaf
    if ($nativeRan) { Remove-Item -LiteralPath $nativeStarted -ErrorAction SilentlyContinue }
    try { [IO.Directory]::Delete($nativeRoom) } catch { }
    if ($nativeRan) { exit $nativeExit }
    try { [IO.File]::WriteAllBytes($nativeRefused, [byte[]]@()) } catch { }
    $input.Reset()
  }
}
# -- the runtime (three rungs, first hit wins): MERCURY_NODE (an explicit
# binary) - the vendored runtime beside the bundle (${VENDORED_RUNTIME_WIN32}) -
# a PATH node. No rung is silent: a pinned-but-missing MERCURY_NODE refuses,
# and the rung picked is checked against the FULL supported range below.
$nodeBin = $null
if ($env:MERCURY_NODE) {
  if (Test-Path -LiteralPath $env:MERCURY_NODE -PathType Leaf) { $nodeBin = $env:MERCURY_NODE }
} elseif (Test-Path -LiteralPath (Join-Path $dir '${VENDORED_RUNTIME_WIN32}') -PathType Leaf) {
  $nodeBin = Join-Path $dir '${VENDORED_RUNTIME_WIN32}'
} elseif (Get-Command node -ErrorAction SilentlyContinue) {
  $nodeBin = 'node'
}
if (-not $nodeBin) {
  Write-Error "mercury: no usable Node runtime - none of the three rungs answered: 1. MERCURY_NODE is unset, or names no existing file (point it at a Node ${p.major}.x binary to choose one explicitly); 2. no vendored runtime beside this launcher at ${VENDORED_RUNTIME_WIN32} (re-extract the release archive intact - it carries one); 3. no 'node' on PATH (install ${p.label}, ${p.range}, from https://nodejs.org)"
  exit 1
}
$nodev = (& $nodeBin -p 'process.versions.node' 2>$null)
$nodeOk = $false
if ($nodev -match '^(\\d+)\\.(\\d+)\\.(\\d+)$') {
  $nodeOk = ([int]$Matches[1] -eq ${p.major}) -and ([int]$Matches[2] -ge ${p.minorFloor})
}
if (-not $nodeOk) { Write-Error "mercury: ${p.label} (${p.range}) is required (found v$nodev at $nodeBin) - install a current Node ${p.major}.x from https://nodejs.org, point MERCURY_NODE at one, or re-extract the release archive for its vendored runtime"; exit 1 }
if (-not (Test-Path (Join-Path $dir 'mercury.mjs'))) { Write-Error "mercury: mercury.mjs missing beside this launcher"; exit 1 }
# -- the config home (three rungs -- runtime + splash resolve identically) --
$saHome = if ($env:MERCURY_CONFIG_DIR) { $env:MERCURY_CONFIG_DIR }
  elseif ($env:MERCURY_HOME) { $env:MERCURY_HOME }
  else { Join-Path $HOME '.mercury' }
# -- compile cache: V8 code cache for the bundle parse --
# Must be in the environment BEFORE node compiles the entry (~0.7s parse of
# the 20MB bundle on the field HDD host). Node creates the dir and silently
# disables on failure; an operator's own NODE_COMPILE_CACHE wins,
# NODE_DISABLE_COMPILE_CACHE opts out. Covers the splash run too.
# THE WIN32 PATH BOUND (TASK-017 S2): past 200 chars node's cache machinery
# spins at one core with no output (TASK-014 w1-f15-01), and the env form
# runs before any Mercury JS — the in-process guard (compileCachePath.ts,
# same 200 + \\\\?\\ opt-out) cannot cover a launcher boot. Over the bound:
# skip the cache, boot on.
if ($args.Count -gt 0 -and [string]$args[0] -ceq 'install' -and $args -ccontains '--dry-run') { $env:NODE_DISABLE_COMPILE_CACHE = '1' }
$saCache = Join-Path $saHome 'compile-cache'
if (-not $env:NODE_COMPILE_CACHE -and -not $env:NODE_DISABLE_COMPILE_CACHE -and
    ($saCache.Length -le 200 -or $saCache.StartsWith('\\\\?\\'))) {
  $env:NODE_COMPILE_CACHE = $saCache
}
# -- the enter screen (interactive TTY boots only) --
# Verbs, flags and redirected stdio boot straight; the splash self-guards
# non-TTY too. Case-sensitive matching mirrors the binary's arg parser.
$takeover = $true
$skipVerbs = @(${SPLASH_SKIP_VERBS.map(v => `'${v}'`).join(',')})
$skipFlags = @(${SPLASH_SKIP_FLAGS.map(f => `'${f}'`).join(',')})
if ($args.Count -gt 0 -and ($skipVerbs -ccontains [string]$args[0])) { $takeover = $false }
if ($args.Count -gt 0 -and ([string]$args[0]).StartsWith('-')) { $takeover = $false }
foreach ($mercuryArg in $args) { if ($skipFlags -ccontains [string]$mercuryArg) { $takeover = $false } }
$interactive = $false
try { $interactive = (-not [Console]::IsInputRedirected) -and (-not [Console]::IsOutputRedirected) -and (-not $MyInvocation.ExpectingInput) } catch { }
# -- artifact provenance (LANE LW: bare interactive boots; warn-only, never a gate)
# One stderr line on unsigned/tampered/unknown-key, silence when signed; the
# exit code is deliberately never consulted and a crash is swallowed — a
# provenance verdict can never cost a boot. Verbs, flags and non-interactive
# runs skip it (the bare-boot decision above) — ONE line per session, never
# one per launcher run inside an install.
if ($takeover -and $interactive -and (Test-Path (Join-Path $dir 'verify-artifact.mjs'))) {
  try { & $nodeBin (Join-Path $dir 'verify-artifact.mjs') --launcher } catch { }
}
$splashPath = Join-Path $dir 'splash.mjs'
$splashMode = if ($env:MERCURY_SPLASH) { $env:MERCURY_SPLASH } else { '' }
$noBanner = if ($env:MERCURY_NO_BANNER) { $env:MERCURY_NO_BANNER } else { '' }
if ($takeover -and $interactive -and (Test-Path $splashPath) -and ($noBanner -ne '1') -and ($splashMode -ne 'off') -and ($splashMode -ne 'static')) {
  #mint THIS launch's opaque id — env-down only, never parsed back.
  # The splash embeds it in the receipt; the runtime consumes only its own.
  $env:MERCURY_LAUNCH_ID = "ps-$PID-$(Get-Random)"
  & $nodeBin $splashPath
  $saExit = $LASTEXITCODE
  # THE EXIT-CODE HANDOVER: this launcher parses NOTHING
  # the splash writes — a cmd reader of the receipt file can abort its whole
  # batch parsing it, so all three launchers read the exit code alone.
  # Numeric branches only; action/dir ride splash-action.json to the RUNTIME
  # consumer (armed by MERCURY_SPLASH_HANDOFF=1).
  #   0 handoff+HELD (alt-held marker) - 20 handoff+RESTORED (no marker) -
  #   130 cancel (stand down) - else abnormal (heal + plain boot).
  if ($saExit -eq 130) { exit 0 }
  if (($saExit -eq 0) -or ($saExit -eq 20)) {
    $env:MERCURY_SPLASH_HANDOFF = '1'
  } else {
    & $nodeBin -e "process.stdout.write('\\x1b[?2026l\\x1b[0m\\x1b[?1007l\\x1b[?1049l\\x1b[?25h\\x1b]111\\x07')" 2>$null
  }
  if (($saExit -eq 0) -and ($env:MERCURY_FULLSCREEN -ne '0')) { $env:MERCURY_ALT_HELD = '1' }
}
if ($MyInvocation.ExpectingInput) { $input | & $nodeBin ${UI_HEAP_ARG} (Join-Path $dir 'mercury.mjs') @args } else { & $nodeBin ${UI_HEAP_ARG} (Join-Path $dir 'mercury.mjs') @args }
$rtExit = $LASTEXITCODE
# post-child heal: TTY-gated, abnormal-exit only, code preserved. Focus
# tracking (?1004l) is re-reset AFTER ?1049l: on win32 a reset written before
# the alt-screen exit lands on the alt buffer, so 1004 stays armed on the main
# buffer and focus flips spew ^[[I/^[[O at the dead prompt (field TASK-005 L4).
if ((-not [Console]::IsOutputRedirected) -and ($rtExit -ne 0)) {
  & $nodeBin -e "process.stdout.isTTY&&process.stdout.write('\\x1b[?2026l\\x1b[0m\\x1b[?1000l\\x1b[?1002l\\x1b[?1003l\\x1b[?1006l\\x1b[?1004l\\x1b[?2004l\\x1b[?1007l\\x1b[?1049l\\x1b[?1004l\\x1b[?25h\\x1b]111\\x07')" 2>$null
}
exit $rtExit
} finally {
  # PS-01: restore every launcher-owned key to its pre-call existence+value —
  # the child received its env at spawn; the CALLER's session stays clean.
  foreach ($k in $mercuryOwnedEnv) {
    if ($null -eq $mercuryEnvSnapshot[$k]) { Remove-Item "Env:$k" -ErrorAction SilentlyContinue }
    else { [Environment]::SetEnvironmentVariable($k, $mercuryEnvSnapshot[$k]) }
  }
}
`
}

export function readmeFirst(p, version) {
  return `# Mercury ${version} — start here

## Quick start (three steps)

1. **Nothing to install first.** The archive carries its own Node runtime
   (${p.label}) beside \`mercury.mjs\`, and every launcher runs on it. To run
   on a Node of your own instead, point \`MERCURY_NODE\` at its binary, or
   keep one on PATH inside ${p.range} and delete \`vendor/node\` (newer majors
   are not yet qualified).
   **Windows additionally requires Git for Windows (git-bash)** —
   https://git-scm.com/downloads/win — Mercury runs its shell through git-bash's
   \`bash.exe\`. If it is installed but not on PATH, point Mercury at it:
   \`MERCURY_GIT_BASH_PATH=C:\\Program Files\\Git\\bin\\bash.exe\`.
2. **Extract this archive anywhere** (a path with spaces is fine).
3. **Run it:**
   - macOS / Linux: \`./mercury/mercury\`
   - Windows: \`mercury\\mercury.exe\` (also \`mercury.cmd\` or \`mercury.ps1\`)

First run walks you through theme + login with your own Anthropic account and
model choice. \`./mercury/mercury --help\` works without an account, and
\`./mercury/mercury health\` checks the installation's health (add \`--json\`
for a machine-readable certificate).

## Make it a real install (optional, recommended)

\`\`\`
./mercury/mercury install        # macOS / Linux
mercury\\mercury.exe install     # Windows
\`\`\`

This copies the extracted payload into a per-version directory under your
Mercury home, places ONE stable \`mercury\` command in a user-local bin
directory (\`~/.local/bin\` on macOS/Linux, \`%LOCALAPPDATA%\\Mercury\\bin\` on
Windows) and puts that directory on your PATH once — a guarded line in your
shell's startup file on macOS/Linux, the user PATH on Windows — so a new
terminal finds \`mercury\`. It prints exactly what it changed. No
administrator access, no npm, rerunning it is a no-op.
\`mercury install --dry-run\` describes the change without making it;
\`mercury install --uninstall\` removes the managed binaries and never your
configuration or sessions. (\`install.sh\` / \`install.ps1\` in this folder run
the same verb.) See INSTALLING.md for the full layout.

## Staying current

Updates come from the Mercury repository's public GitHub Releases — no
account, no sign-in, no token. A signed-in GitHub CLI (\`gh\`) is used when
it is present (it raises GitHub's request limit); it is never required.

\`\`\`
mercury update --check      # is a newer release available?
mercury update              # download, verify, stage, activate
mercury update --rollback   # return to the previously installed version
mercury update --status     # what is installed, where, and how the channel is read
\`\`\`

Every update verifies the release's SHA256SUMS.txt before anything activates,
states the archive's signature verdict, keeps the previous version installed,
and restores it automatically if the new one fails its startup smoke. See
UPDATING.md for every failure mode and manual recovery. Mercury never
auto-updates in the background — updates happen only when you run the command.

Installed through Homebrew rather than from this archive? \`mercury update\`
is still the command: inside a Homebrew install it asks once and runs
\`brew upgrade Whq02/mercury/mercury\` for you (\`--yes\` skips the question).
The npm package installs this same archive into the managed layout, so
\`mercury update\` updates an npm install in place through Mercury's own
channel.

## The facts

- **Supported platforms:** Linux x64 · macOS arm64 (Apple silicon) ·
  macOS x64 (Intel) · Windows x64 — one archive each.
- **Launch confirmations:** none expected from a terminal. On Windows,
  if PowerShell blocks \`mercury.ps1\`, allow local scripts with
  \`Set-ExecutionPolicy -Scope CurrentUser RemoteSigned\`.
  \`mercury.cmd\` keeps working meanwhile; organisation or session policy
  may take precedence over that change.
- **The enter screen:** an interactive terminal boot opens Mercury's launch
  card first (recent projects, quick actions, the boot menu on \`m\`) and
  hands over into the session. Verbs (\`health\`, \`update\`, …), flags
  (\`--version\`, \`-p\`, …) and piped/scripted use always boot straight;
  \`MERCURY_NO_BANNER=1\` or \`MERCURY_SPLASH=off\` skips it entirely.
- **Windows rendering:** the launcher and the runtime set the console to
  UTF-8 automatically. If box-drawing characters still render as
  \`ΓöÇ\`-style mojibake (an older install or a custom launch path), run
  \`chcp 65001\` in that console — or enable Windows' system-wide
  "Beta: Use Unicode UTF-8" setting. Four Windows Terminal settings
  interact with the enter screen:
  - **Acrylic / opacity** (\`useAcrylic\`, \`opacity\` below 100): the enter
    screen paints no background of its own — everything rides the terminal's
    *default* background, so the window padding and the canvas composite
    identically and translucent profiles stay whole. To keep your own
    terminal ground untouched set \`MERCURY_OASIS_BG=0\` (never recolour
    the ground).
  - **\`snapToGridOnResize: false\`** leaves up to one cell of window edge
    outside the character grid (thicker on the right/bottom); setting it
    \`true\` makes the frame symmetric.
  - **\`cellHeight\`** other than \`1.0\` adds leading the logo's half-block
    art cannot fill — the wordmark stretches and hairline seams appear
    between raster rows. Cosmetic only.
  - **A \`ctrl+c\` → copy keybinding** with \`copyOnSelect: false\` swallows
    Mercury's cancel key while a selection persists — click to clear the
    selection, then Ctrl-C cancels normally.
- **Your data:** your settings, sessions and login live in your Mercury home
  (\`~/.mercury\`, or whatever \`MERCURY_CONFIG_DIR\` names;
  \`%USERPROFILE%\\.mercury\` on Windows) — OUTSIDE the install. Updating,
  rolling back and uninstalling change none of them.
- **Report a problem with:** the output of \`mercury --version\` and
  \`mercury health --json\`, plus what you ran.
- **Advanced controls:** the full cockpit (the Helm) appears in terminals
  ≥100 columns wide; \`/help\` lists every command, \`/model\` switches
  models/providers, \`/appearance\` themes. Portable use straight from the
  extracted folder keeps working forever — installing is optional.
- **Private-beta limitations:** distribution is restricted to repository
  collaborators; Windows support is CI-verified but has had less live
  operator time than macOS/Linux; there is no automatic background update.
- **Release notes:** RELEASE-NOTES.md in this folder covers what changed.

This archive is self-contained: no Node install, no npm install, no source
checkout, no Bun. The \`vendor\` directory (the Node runtime, ripgrep, the
language packs) must stay beside \`mercury.mjs\`.

Third-party notices: \`NOTICES.md\` in this folder.
`
}

export function installingDoc(p, version) {
  return `# Installing Mercury ${version}

Two coherent paths, one runtime. Both run on the Node the archive carries
(\`vendor/node\`, ${p.label}); \`MERCURY_NODE\` or a PATH node inside
${p.range} may stand in for it.

## Portable (zero install)

Extract the archive anywhere — including paths with spaces — and run the
launcher in place (\`./mercury/mercury\`, or \`mercury\\mercury.exe\`,
\`mercury.cmd\` or \`mercury.ps1\` on Windows). Everything the runtime needs sits beside
\`mercury.mjs\`; nothing is written outside your Mercury home
(\`~/.mercury\`). This path never requires the installer.

On Windows the launchers set the console to UTF-8 (\`chcp 65001\`); if glyphs
render as \`ΓöÇ\`-style mojibake under a custom launch path, run
\`chcp 65001\` in that console or enable Windows' system-wide
"Beta: Use Unicode UTF-8" setting.

## User-local install (\`mercury install\`)

Run \`mercury install\` from the extracted folder's own launcher (or
\`install.sh\` / \`install.ps1\`, which run the same verb). It:

1. copies the payload to \`<mercury home>/versions/<version>/\`;
2. smoke-tests the copy (\`--version\` must print this release);
3. switches the ONE pointer file \`versions/current.txt\` atomically;
4. writes the stable \`mercury\` command — \`~/.local/bin/mercury\` on
   macOS/Linux, \`%LOCALAPPDATA%\\Mercury\\bin\\mercury.cmd\` on Windows,
   with two companions beside it on Windows: \`mercury\` for Git Bash, and
   \`mercury.ps1\` — the PowerShell entry for scripts, which hands
   a \`mercury run "<prompt>"\` command line to the runtime as
   PowerShell parsed it (\`%NAME%\` and line breaks arrive as typed, where a
   \`.cmd\` has them rewritten by cmd.exe first); from cmd.exe a prompt
   arrives unchanged on standard input: \`mercury run - < prompt.txt\`;
5. puts that directory on your PATH once, and names exactly what it wrote:
   on macOS/Linux one guarded line in your shell's startup file
   (\`~/.zshrc\` for zsh, or \`$ZDOTDIR/.zshrc\` when ZDOTDIR is set; \`~/.bashrc\` plus the login profile for bash; a
   \`~/.config/fish/conf.d/mercury.fish\` file for fish), on Windows the
   user PATH in the registry (expandable entries kept, running programs
   told). A directory already on PATH, a startup file that already names
   it, or a \`mercury\` command that already resolves is left alone; a
   shell it does not know gets the exact line to add instead.

Properties you can rely on:

- **No administrator access.** Everything is user-owned.
- **Reachable from a new terminal.** The stable command's directory is on
  PATH after one install; the current terminal needs the line it prints.
- **Idempotent.** Rerunning with the same archive changes nothing and says so.
- **Never npm, never a source checkout.**
- **Previous versions stay.** Installing or updating never deletes the
  version you were on; \`mercury update --rollback\` returns to it.
- **Safe against your own launchers.** If a non-Mercury-managed file already
  sits at the stable command path, it is left alone and named — \`--force\`
  replaces it with a \`.bak\` kept beside it.
- **Uninstall preserves your data.** \`mercury install --uninstall\` removes
  \`versions/\`, the managed command and the PATH entry it wrote; configuration,
  sessions and login stay.
- **Dry run.** \`mercury install --dry-run\` prints what would change.

## Where things live

| What | Where |
|---|---|
| Installed versions | \`<mercury home>/versions/<version>/\` |
| Active-version pointer | \`<mercury home>/versions/current.txt\` (one line) |
| Stable command | \`~/.local/bin/mercury\` · \`%LOCALAPPDATA%\\Mercury\\bin\\mercury.cmd\` (beside it: \`mercury\` for Git Bash, \`mercury.ps1\` for PowerShell scripts) |
| PATH entry | one \`mercury-managed-path\` line in the shell's startup file · the user PATH (\`HKCU\\Environment\`) |
| Configuration + sessions | \`<mercury home>\` (\`~/.mercury\`; \`MERCURY_CONFIG_DIR\` overrides) |

Manual recovery is deliberately simple: \`current.txt\` is a plain text file
naming the active version directory — edit it if automation ever cannot.
`
}

export function updatingDoc(p, version) {
  return `# Updating Mercury

Mercury ${version} updates from the Mercury repository's public GitHub
Releases. The repository's newest-release page, its release list and the
archive are read anonymously over HTTPS — no account, no sign-in, no token.
When the GitHub CLI (\`gh\`) is installed and signed in, the same
reads go through it instead (GitHub's limit for a signed-in CLI sits far above
the anonymous per-address one); gh is never required. There is no background
auto-update. Mercury never prints or stores GitHub credentials; \`gh\` holds
its own.

## Prerequisites

- a network path to github.com (the usual HTTPS_PROXY setting is honoured);
- no Node install: every archive carries its own runtime (${p.label}), and an
  updated version brings its own.

## The commands

\`\`\`
mercury update --check      # report installed vs available, change nothing
mercury update              # perform the update end to end
mercury update --rollback   # switch back to the previous installed version
mercury update --status     # layout, versions present, channel access
\`\`\`

\`mercury update\` manages installs made by \`mercury install\` or the install
script — the npm package's installs among them, since the package installs
this archive into that layout. Inside a Homebrew install it asks once and runs
\`brew upgrade Whq02/mercury/mercury\` on \`y\` (\`--yes\` skips the question),
then reads the installed version back; \`--check\` and \`--status\` answer there
too and end with the road that applies.

A normal update: finds the newest release for your install (a full release
moves to the next full release; a beta or release candidate moves to the
newest release, full or pre-release),
downloads YOUR platform's archive plus SHA256SUMS.txt from that SAME release,
verifies the SHA-256 locally, extracts and checks the embedded version,
smoke-tests the staged copy, switches the current pointer atomically, keeps
the previous version installed, then smoke-tests the switched install —
restoring the previous pointer automatically if that last check fails.

## What each state means

- **"Mercury is current"** — no newer release exists. Exit 0. Every answer
  names the road that read the channel (anonymously, or through gh).
- **"no releases found"** — the channel has no release yet. Exit 0.
- **Rate limited** — GitHub's anonymous request limit for your address is
  used up (sixty requests an hour, shared by everyone behind one address).
  The message says when it resets, in minutes; signing in the GitHub CLI
  (\`gh auth login\`) raises the limit at once. Nothing was changed.
- **Not visible / access unavailable** — the configured repository answers
  404 anonymously (a private channel, or a typo in
  \`MERCURY_UPDATE_CHANNEL_REPO\`), or your signed-in account cannot see it.
  The message names which, with the remedy (\`gh auth login\` · ask for a
  collaborator invite). Nothing was downloaded or changed.
- **Unreachable** — GitHub did not answer (network, proxy, or a download that
  stalled past its deadline). The message names the seam and the silence it
  waited through. Rerun when the network is back.
- **No asset for this platform** — the release exists but does not carry your
  OS/architecture archive. Reported honestly; nothing changes.
- **Checksum refusal** — the downloaded bytes do not match the release's
  SHA256SUMS.txt (or the entry is missing/duplicated/malformed). The
  download is discarded; the active install is untouched. Rerun the update;
  if it repeats, report it — the release publication is inconsistent.
- **Interrupted download** — nothing was activated; staging is cleaned up on
  the next run. Rerun \`mercury update\`.
- **Staged smoke failure** — the new version failed \`--version\` before
  activation; nothing was switched. Report it.
- **Post-switch smoke failure** — the new version activated but failed its
  startup check; the PREVIOUS pointer was restored automatically and the
  message says which version is active.
- **Another update already running** — one update at a time; if a crashed run
  left the lock behind, remove \`<mercury home>/versions/.update.lock\` and
  retry.

Every attempted update writes a local receipt —
\`<mercury home>/versions/last-update.json\` — recording the transaction id,
the stage reached, the outcome and the versions involved. A refusal names its
stage and this receipt path; include the receipt when reporting a problem.
Crashed-run leftovers (\`.download-*\`, \`.staging-*\`) are reconciled
automatically at the start of the next update; a displaced working copy from
an interrupted replacement is restored, never deleted.

## Rollback

\`mercury update --rollback\` switches to the previously installed version —
only if its files are still intact (verified first). It refuses honestly when
no previous complete version exists. The newer version stays on disk for
diagnosis; \`mercury update\` re-activates it. Your configuration and sessions
are untouched in both directions.

## Manual recovery (when automation cannot finish)

The active version is chosen by ONE plain text file:
\`<mercury home>/versions/current.txt\` — a single line naming a directory
under \`versions/\`. If an update is interrupted at the worst possible moment,
open that file and set it to any version directory that exists (for example
the one you were on); the stable \`mercury\` command follows it immediately.

One Windows rendering note: updated launchers set the console to UTF-8; if
box-drawing glyphs still render as \`ΓöÇ\`-style mojibake, run \`chcp 65001\`
in that console or enable Windows' system-wide "Beta: Use Unicode UTF-8"
setting.
`
}
