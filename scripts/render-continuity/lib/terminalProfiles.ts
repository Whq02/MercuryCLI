export type TerminalProfile = {
  name: string
  says: string
  platform: NodeJS.Platform
  release: string
  env: Record<string, string>
}

export const SNIFFED_ENV = [
  'TERM', 'TERM_PROGRAM', 'TERM_PROGRAM_VERSION', 'COLORTERM', 'WT_SESSION', 'KITTY_WINDOW_ID', 'ZED_TERM', 'VTE_VERSION', 'TMUX',
  'STY', 'LC_TERMINAL', 'LC_TERMINAL_VERSION', 'ConEmuANSI', 'ConEmuPID', 'ConEmuTask', 'MSYSTEM', 'SSH_CONNECTION', 'SSH_TTY',
  'SSH_CLIENT', 'NO_COLOR', 'FORCE_COLOR', 'CI', 'TERMINAL_EMULATOR', 'KONSOLE_VERSION', 'FORCE_HYPERLINK', 'CURSOR_TRACE_ID',
  'VSCODE_GIT_ASKPASS_MAIN', '__CFBundleIdentifier', 'VisualStudioVersion', 'GNOME_TERMINAL_SERVICE', 'XTERM_VERSION',
  'TERMINATOR_UUID', 'ALACRITTY_LOG', 'TILIX_ID', 'SESSIONNAME', 'WSL_DISTRO_NAME', 'GITHUB_ACTIONS', 'BUILDKITE', 'TF_BUILD',
  'TEAMCITY_VERSION', 'NETLIFY', 'DEBUG', 'MERCURY_FORCE_SYNC_OUTPUT', 'MERCURY_NO_SYNC_OUTPUT', 'MERCURY_TRUECOLOR', 'MERCURY_POINTER_SHAPE',
  'MERCURY_FRAME_COST_PAD_MS', 'MERCURY_TERMINAL_QUERY_SETTLE_MS', 'MERCURY_FLUX_PROBE', 'MERCURY_FLUX_PROBE_TEE', 'MERCURY_FULLSCREEN',
  'MERCURY_CLIPBOARD_FILE', 'MERCURY_ACCESSIBILITY', 'MERCURY_ALT_HELD', 'MERCURY_CLICK_DEBUG', 'MERCURY_ERROR_REPORTING',
  'INK_TREE_DUMP', 'INK_COMPOSED_TEE', 'INK_COMMIT_TEE', 'INK_WRITE_TEE', 'INK_WRITE_TEE_FULL', 'INK_TEE_PROBE',
]

export const QUIET_ENV: Record<string, string> = {
  NODE_ENV: 'production',
  MERCURY_CREDENTIAL_STORE: 'file',
  MERCURY_DISABLE_NONESSENTIAL_TRAFFIC: '1',
  MERCURY_LOCAL_PROBE_TARGETS: 'none',
  MERCURY_CRITTER_IDLE: '0',
  MERCURY_CRITTER_GAZE: '0',
  MERCURY_CRITTER_SLEEP: '0',
  MERCURY_LIVE_CLOCK: '0',
  MERCURY_LIVE_GLYPHS: '0',
  MERCURY_RECESS: '0',
  MERCURY_TERMINAL_TITLE: '0',
}

export const PROFILES: readonly TerminalProfile[] = [
  {
    name: 'ghostty',
    says: 'Ghostty on macOS: truecolor, atomic frames, links',
    platform: 'darwin',
    release: '25.1.0',
    env: { TERM: 'xterm-ghostty', TERM_PROGRAM: 'ghostty', TERM_PROGRAM_VERSION: '1.2.3', COLORTERM: 'truecolor' },
  },
  {
    name: 'kitty',
    says: 'kitty on Linux: truecolor, atomic frames, links',
    platform: 'linux',
    release: '6.12.10',
    env: { TERM: 'xterm-kitty', KITTY_WINDOW_ID: '1', COLORTERM: 'truecolor' },
  },
  {
    name: 'wezterm',
    says: 'WezTerm on Linux: truecolor, atomic frames',
    platform: 'linux',
    release: '6.12.10',
    env: { TERM: 'xterm-256color', TERM_PROGRAM: 'WezTerm', TERM_PROGRAM_VERSION: '20240203-110809-5046fc22', COLORTERM: 'truecolor' },
  },
  {
    name: 'iterm2',
    says: 'iTerm2 on macOS: truecolor, atomic frames, links',
    platform: 'darwin',
    release: '25.1.0',
    env: { TERM: 'xterm-256color', TERM_PROGRAM: 'iTerm.app', TERM_PROGRAM_VERSION: '3.6.6', LC_TERMINAL: 'iTerm2', LC_TERMINAL_VERSION: '3.6.6', COLORTERM: 'truecolor' },
  },
  {
    name: 'apple-terminal',
    says: 'Apple Terminal on macOS: 256 colours, no atomic frames, no links',
    platform: 'darwin',
    release: '25.1.0',
    env: { TERM: 'xterm-256color', TERM_PROGRAM: 'Apple_Terminal', TERM_PROGRAM_VERSION: '455.1' },
  },
  {
    name: 'vscode',
    says: 'the VS Code terminal (xterm.js) on Linux: truecolor, atomic frames',
    platform: 'linux',
    release: '6.12.10',
    env: { TERM: 'xterm-256color', TERM_PROGRAM: 'vscode', TERM_PROGRAM_VERSION: '1.106.0', COLORTERM: 'truecolor' },
  },
  {
    name: 'windows-terminal',
    says: 'Windows Terminal on Windows 11: truecolor, atomic frames, no region scrolling',
    platform: 'win32',
    release: '10.0.26100',
    env: { WT_SESSION: '4f6a3f0e-9d1c-4c55-a7a2-2d0bb2c2a1f1' },
  },
  {
    name: 'conhost',
    says: 'the legacy Windows console on Windows 10: no atomic frames, the console clear sequence',
    platform: 'win32',
    release: '10.0.19045',
    env: {},
  },
  {
    name: 'tmux',
    says: 'tmux on Linux: 256 colours under the multiplexer clamp, no atomic frames',
    platform: 'linux',
    release: '6.12.10',
    env: { TERM: 'tmux-256color', TMUX: '/tmp/tmux-1000/default,4242,0', TERM_PROGRAM: 'tmux', TERM_PROGRAM_VERSION: '3.5a', COLORTERM: 'truecolor' },
  },
  {
    name: 'ssh-bare',
    says: 'an SSH session that carries only TERM: 256 colours, no atomic frames, no links',
    platform: 'linux',
    release: '6.12.10',
    env: { TERM: 'xterm-256color', SSH_CONNECTION: '10.0.0.2 52144 10.0.0.9 22', SSH_TTY: '/dev/pts/3' },
  },
  {
    name: 'xterm-16',
    says: 'a 16-colour xterm on Linux',
    platform: 'linux',
    release: '6.12.10',
    env: { TERM: 'xterm' },
  },
]
