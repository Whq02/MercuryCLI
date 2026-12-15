import type { CheckSpec } from '../healthReport.js'
import { versionLocksCheck, crashReportsCheck, runtimeCheck, shellCheck, colorCheck, resourcesCheck, boxLockCheck, sessionKindCheck } from './runtime/host.js'
import { evalKernelsCheck, mcpCheck, extensionsCheck, mediaCheck, vulcanCheck, substrateCheck } from './runtime/services.js'
import { lspCheck, editorDoorCheck } from './runtime/lsp.js'

export function runtimeChecks(): CheckSpec[] {
  return [
    versionLocksCheck(),
    crashReportsCheck(),
    runtimeCheck(),
    shellCheck(),
    evalKernelsCheck(),
    colorCheck(),
    mcpCheck(),
    extensionsCheck(),
    mediaCheck(),
    lspCheck(),
    editorDoorCheck(),
    vulcanCheck(),
    substrateCheck(),
    resourcesCheck(),
    boxLockCheck(),
    sessionKindCheck(),
  ]
}
