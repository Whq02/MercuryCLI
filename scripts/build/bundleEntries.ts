export const BUNDLE_ENTRIES = {
  board: 'src/crew/board/implementation.ts',
  guard: 'src/boot/entrypoints/shellParentGuard.ts',
  engine: 'src/boot/entrypoints/localEngine.ts',
  cli: 'src/boot/entrypoints/cli.tsx',
  verifier: 'src/platform/update-channel/verifyArtifactStandalone.ts',
} as const
