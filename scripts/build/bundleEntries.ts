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

export const BUNDLE_SPLIT_POINTS: Readonly<Record<string, readonly string[]>> = {
  'src/boot/entrypoints/cli.tsx': [
    '../../platform/shell/parentGuard.js',
    '../../platform/substrate/featureReached.js',
    './preflight.js',
    './startupFailure.js',
    './app.js',
  ],
  'src/boot/entrypoints/preflight.ts': ['./app.js'],
  'src/boot/entrypoints/startupFailure.ts': ['./app.js'],
  'src/boot/entrypoints/dispatch.ts': [
    '../main.js',
    '../../daemon/control/main.js',
    '../../commands/host/index.js',
    '../../commands/cloud/index.js',
    '../../integrations/acp/acpServer.js',
    '../../integrations/acp/acpLoginScreen.js',
    '../../models/hosting/worker.js',
    '../../integrations/lsp/ts-sidecar/entry.js',
    '../../integrations/lsp/web-sidecar/entry.js',
    '../../daemon/tcp-bridge/entry.js',
  ],
  'src/boot/main/defaultAction.ts': [
    './interactiveLaunch.js',
    './runLaunch.js',
  ],
  'src/boot/main/runLaunch.ts': ['../../daemon/runner/runHeadless.js'],
  'src/platform/health/healthReport.ts': ['./sections.js'],
  'src/integrations/ide/godotSession.ts': ['../vulcan/addonInstaller.js'],
  'src/tools/godot/GodotTool.ts': [
    '../../integrations/vulcan/addonInstaller.js',
    '../../integrations/vulcan/engine/ops.js',
  ],
  'src/commands/verbs/godotEngineCli.ts': ['../../integrations/vulcan/engine/ops.js'],
  'src/platform/health/sections/runtime/services.ts': [
    '../../../../integrations/vulcan/addonInstaller.js',
    '../../../../integrations/vulcan/engine/service.js',
  ],
  'src/boot/main/subcommands.ts': [
    '../../commands/verbs/mcp.js',
    '../../commands/verbs/providerAuth.js',
    '../../integrations/extensions/cli.js',
    '../../commands/verbs/godotEngineCli.js',
    '../../commands/verbs/editorBridge.js',
    '../../commands/verbs/healthProcesses.js',
    '../../commands/verbs/installVerb.js',
  ],
}
