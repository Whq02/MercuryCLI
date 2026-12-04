import { join } from 'node:path'
import { RUNTIME_PACK_PATH, nodePackPlatform, runtimeBinaryFor } from '../../src/platform/update-channel/vendoredRuntime.ts'

export function vendoredNodeIn(folder: string): string {
  return join(folder, RUNTIME_PACK_PATH, runtimeBinaryFor(nodePackPlatform(process.platform, process.arch) ?? ''))
}
