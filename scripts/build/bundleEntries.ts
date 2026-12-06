export const BUNDLE_ENTRIES = {
  board: 'src/crew/board/implementation.ts',
  guard: 'src/boot/entrypoints/shellParentGuard.ts',
  engine: 'src/boot/entrypoints/localEngine.ts',
  cli: 'src/boot/entrypoints/cli.tsx',
  verifier: 'src/platform/update-channel/verifyArtifactStandalone.ts',
} as const

export const BUNDLE_FILES = {
  board: 'crew-board.mjs',
  guard: 'shell-parent-guard.mjs',
  engine: 'local-engine.mjs',
  cli: 'mercury.mjs',
  verifier: 'verify-artifact.mjs',
} as const satisfies Record<keyof typeof BUNDLE_ENTRIES, `${string}.mjs`>
