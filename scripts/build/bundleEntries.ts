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

export const BUNDLE_SPLIT_POINTS: Readonly<Record<string, readonly string[]>> = {
  'src/boot/entrypoints/cli.tsx': [
    '../../platform/shell/parentGuard.js',
    '../../platform/substrate/featureReached.js',
    './preflight.js',
    './startupFailure.js',
    './app.js',
  ],
  'src/boot/entrypoints/preflight.ts': ['./app.js', './daemon.js'],
  'src/boot/entrypoints/startupFailure.ts': ['./app.js'],
  'src/tools/kit/listedTool.ts': ['./toolCalls.js', './toolChecks.js'],
}

export const DAEMON_FILE_ROOT = 'src/boot/entrypoints/daemon.ts'
