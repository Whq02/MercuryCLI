import type { RoleFile } from './roleFiles.ts'

export const BUNDLE_ENTRIES = {
  board: 'src/crew/board/implementation.ts',
  guard: 'src/boot/entrypoints/shellParentGuard.ts',
  sessionJob: 'src/boot/entrypoints/sessionJobHold.ts',
  engine: 'src/boot/entrypoints/localEngine.ts',
  cli: 'src/boot/entrypoints/cli.tsx',
  verifier: 'src/platform/update-channel/verifyArtifactStandalone.ts',
} as const

export const BUNDLE_FILES = {
  board: 'crew-board.mjs',
  guard: 'shell-parent-guard.mjs',
  sessionJob: 'session-job.mjs',
  engine: 'local-engine.mjs',
  cli: 'mercury.mjs',
  verifier: 'verify-artifact.mjs',
} as const satisfies Record<keyof typeof BUNDLE_ENTRIES, `${string}.mjs`>

export const BUNDLE_SPLIT_POINTS: Readonly<Record<string, readonly string[] | 'all'>> = {
  'src/boot/entrypoints/cli.tsx': [
    '../../platform/shell/parentGuard.js',
    '../../platform/substrate/featureReached.js',
    './commandHelp.js',
    './preflight.js',
    './startupFailure.js',
    './app.js',
  ],
  'src/boot/entrypoints/preflight.ts': ['./app.js', './daemon.js', './runner.js', './window.js'],
  'src/boot/entrypoints/startupFailure.ts': ['./app.js'],
  'src/commands/verbs/subcommands.ts': 'all',
  'src/boot/main/sessionDoors.ts': ['./defaultAction.js'],
  'src/commands/mcp/addCommand.ts': ['./addAction.js'],
  'src/tools/kit/listedTool.ts': ['./toolCalls.js', './toolChecks.js'],
}

export const ROLE_FILES = {
  daemon: { entry: 'src/boot/entrypoints/daemon.ts', folders: ['src/daemon/'], loads: ['src/daemon/', 'src/boot/entrypoints/'] },
  runner: { entry: 'src/boot/entrypoints/runner.ts', folders: ['src/'], loads: ['src/'] },
  window: { entry: 'src/boot/entrypoints/window.ts', folders: ['src/screen/', 'src/boot/'], loads: ['src/boot/'], draws: true },
} satisfies Record<string, RoleFile>
