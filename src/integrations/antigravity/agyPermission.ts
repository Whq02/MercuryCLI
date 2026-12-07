import type { RequestPermissionRequest, RequestPermissionResponse } from '@agentclientprotocol/sdk'
import {
  extractConcretePaths,
  failClosedResponse,
  isDeniedByMercuryRules,
  parsePermissionOptions,
  readLivePermissionContext,
  sanitizeRawInputDetail,
} from '../../crew/crewmates/adapters/acpProfile.js'
import { sanitizeExternalCardText, type ExternalPermissionOption } from '../../permissions/cards/externalSeatAsk.js'
import type { ToolPermissionContext } from '../../tools/kit/tool.js'

export interface AgyPermissionAsk {
  toolCallId: string
  title: string
  toolKind?: string
  targets: string[]
  detail?: string
  options: ExternalPermissionOption[]
  choose: (optionId: string) => RequestPermissionResponse
}

export type AgyPermissionVerdict = { answer: RequestPermissionResponse } | { ask: AgyPermissionAsk }

export const AGY_ASK_CANCELLED: RequestPermissionResponse = { outcome: { outcome: 'cancelled' } }

export function agyPermissionVerdict(
  req: RequestPermissionRequest,
  cwd: string,
  getPermissionContext: (() => ToolPermissionContext) | undefined,
): AgyPermissionVerdict {
  const options = parsePermissionOptions(req.options)
  const toolKind = typeof req.toolCall.kind === 'string' ? sanitizeExternalCardText(req.toolCall.kind, 40) : undefined
  const paths = extractConcretePaths(req.toolCall)
  const deniedNow = (): boolean => {
    const context = readLivePermissionContext(getPermissionContext)
    return context === null || isDeniedByMercuryRules(paths, toolKind, cwd, context)
  }
  if (deniedNow()) return { answer: failClosedResponse(options) }
  if (options.length === 0) return { answer: AGY_ASK_CANCELLED }
  const rawTitle = typeof req.toolCall.title === 'string' ? req.toolCall.title : ''
  const title = sanitizeExternalCardText(rawTitle, 160) || 'agy action'
  const detail = sanitizeRawInputDetail(req.toolCall.rawInput)
  return {
    ask: {
      toolCallId: req.toolCall.toolCallId,
      title,
      ...(toolKind !== undefined ? { toolKind } : {}),
      targets: paths.slice(0, 6).map(p => sanitizeExternalCardText(p, 160)),
      ...(detail !== undefined ? { detail } : {}),
      options,
      choose: optionId => {
        const chosen = options.find(opt => opt.optionId === optionId)
        if (!chosen) return AGY_ASK_CANCELLED
        if ((chosen.kind === 'allow_once' || chosen.kind === 'allow_always') && deniedNow()) {
          return failClosedResponse(options)
        }
        return { outcome: { outcome: 'selected', optionId } }
      },
    },
  }
}
