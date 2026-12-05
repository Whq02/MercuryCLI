import { ROAD_TOOL_RULES, noteStrictRefusal, type StrictToolAsk } from '../toolRules.js'
import { STRUCTURED_OUTPUTS_BETA_HEADER } from '../betaHeaders.js'
import { isRecord } from '../../../platform/primitives/isRecord.js'

let gatewayTookTheFlag = false

function heldOf(asked: StrictToolAsk, model: string): NonNullable<StrictToolAsk['held']> {
  if (asked.held === undefined || asked.held.model !== model) {
    const rule = ROAD_TOOL_RULES.anthropic.strict({ model, schema: asked.schema })
    asked.held = rule.can ? { model, strict: true } : { model, strict: false, why: rule.why }
    asked.accepted = false
  }
  return asked.held
}

export function withStrictTool<Tool extends { name?: string }>(tools: readonly Tool[], betas: string[], model: string, asked: StrictToolAsk | undefined, plain: boolean): readonly Tool[] {
  if (asked === undefined) return tools
  const flagged = heldOf(asked, model).strict && !plain && tools.some(tool => tool.name === asked.name)
  asked.sent = { flagged: (asked.sent?.flagged ?? 0) + (flagged ? 1 : 0), plain: (asked.sent?.plain ?? 0) + (flagged ? 0 : 1) }
  if (!flagged) return tools
  if (!betas.includes(STRUCTURED_OUTPUTS_BETA_HEADER)) betas.push(STRUCTURED_OUTPUTS_BETA_HEADER)
  return tools.map(tool => (tool.name === asked.name ? { ...tool, strict: true } : tool))
}

export function carriesStrictTool(tools: readonly unknown[] | undefined): boolean {
  return (tools ?? []).some(tool => isRecord(tool) && tool.strict === true)
}

function answerBodyOf(error: unknown): Record<string, unknown> | undefined {
  const body = isRecord(error) && isRecord(error.error) ? error.error : undefined
  return body !== undefined && isRecord(body.error) ? body.error : body
}

export function refusalWordsOf(error: unknown): string {
  const inner = answerBodyOf(error)?.message
  if (typeof inner === 'string' && inner !== '') return inner
  return error instanceof Error ? error.message : String(error)
}

const MOVING_WORDS = new RegExp(
  [
    '(?<![0-9a-z])[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}(?![0-9a-z])',
    '(?<![0-9a-z])req_[0-9a-z]+',
    '(?<![0-9a-z])(?=[0-9a-z]*[a-z])(?=[0-9a-z]*[0-9])[0-9a-z]{8,}(?![0-9a-z])',
    '(?<![0-9a-z])[0-9a-f]{12,}(?![0-9a-z])',
    '[0-9]+',
  ].join('|'),
  'gi',
)

function answerKindOf(error: unknown): string {
  const status = isRecord(error) && typeof error.status === 'number' ? error.status : 0
  const type = answerBodyOf(error)?.type
  return `${status} ${typeof type === 'string' ? type : ''} ${refusalWordsOf(error).replace(MOVING_WORDS, '#')}`
}

function namesTheFlag(words: string): boolean {
  return /\bstrict\b/i.test(words) || words.includes(STRUCTURED_OUTPUTS_BETA_HEADER)
}

export function strictResendOwed(asked: StrictToolAsk | undefined, flagged: boolean, error: unknown, firstParty: boolean): asked is StrictToolAsk {
  if (asked === undefined || !flagged) return false
  const status = isRecord(error) && typeof error.status === 'number' ? error.status : undefined
  if (status === undefined || status < 400 || status === 401 || status === 429) return false
  const words = refusalWordsOf(error)
  if (asked.resend?.outcome === 'unrelated' && asked.resendKind === answerKindOf(error)) return false
  if (status >= 500) return !firstParty && !gatewayTookTheFlag && asked.accepted !== true
  return asked.accepted !== true || namesTheFlag(words)
}

export function noteStrictAccepted(asked: StrictToolAsk | undefined, flagged: boolean, firstParty: boolean): void {
  if (asked === undefined || !flagged) return
  asked.accepted = true
  if (!firstParty) gatewayTookTheFlag = true
}

export function noteStrictResend(asked: StrictToolAsk, model: string, refusal: unknown, answer: { accepted: true } | { accepted: false; error: unknown }): void {
  const words = refusalWordsOf(refusal)
  if (!answer.accepted) {
    asked.resendKind = answerKindOf(refusal)
    asked.resend = { outcome: answerKindOf(answer.error) === asked.resendKind ? 'unrelated' : 'refused', words }
    return
  }
  asked.resend = { outcome: 'accepted', words }
  noteStrictRefusal(model, words, namesTheFlag(words) ? undefined : asked.schema)
  const rule = ROAD_TOOL_RULES.anthropic.strict({ model, schema: asked.schema })
  asked.held = { model, strict: false, why: rule.can ? words : rule.why }
}
