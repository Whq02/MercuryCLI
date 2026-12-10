import { BROWSER_TOOL_NAME } from '../names/browser.js'
import type { ToolMeta } from '../toolMeta.js'

export interface BrowserMetaInput {
  op?: string
  url?: string
  selector?: string
  downloadId?: string
  emulation?: { headers?: unknown; credentials?: unknown }
}

function browserEmulationSends(input?: Partial<BrowserMetaInput>): boolean {
  const emulation = input?.emulation
  return (
    (emulation?.headers !== undefined && emulation.headers !== null) ||
    (emulation?.credentials !== undefined && emulation.credentials !== null)
  )
}

function browserDownloadActs(input?: Partial<BrowserMetaInput>): boolean {
  if (input?.op !== 'download' || (input.downloadId !== undefined && input.downloadId !== '')) return false
  return (input.url !== undefined && input.url !== '') || (input.selector !== undefined && input.selector !== '')
}

export const BROWSER_TOOL_META: ToolMeta<BrowserMetaInput> = {
  name: BROWSER_TOOL_NAME,
  userFacingName: () => 'Browser',
  isReadOnly(input) {
    return (
      input?.op === 'status' ||
      input?.op === 'waitFor' ||
      input?.op === 'extract' ||
      input?.op === 'console' ||
      input?.op === 'info' ||
      (input?.op === 'viewport' && !browserEmulationSends(input)) ||
      input?.op === 'devices' ||
      (input?.op === 'download' && !browserDownloadActs(input))
    )
  },
}
