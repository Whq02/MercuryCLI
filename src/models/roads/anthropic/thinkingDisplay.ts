import { THINKING_DISPLAY_UPDATES_BETA_HEADER } from '../betaHeaders.js'
import { flagEnv } from '../../../platform/substrate/flagRegistry.js'
import { logForDebugging } from '../../../platform/logs/debugLog.js'
import { hostEnv } from '../../../platform/environment/hostEnv.js'
import { isRecord } from '../../../platform/primitives/isRecord.js'
import { modelNarratesInThinkingBlocks, modelThinkingDisplayDefaultsOmitted } from '../../facts/capabilities.js'
import { isFirstPartyAnthropicBaseUrl } from '../../facts/providers.js'
import { isClaudeAISubscriber } from '../../sign-in/credentials/auth.js'
import { refusalWordsOf } from './strictTools.js'

type ThinkingDisplay = 'summarized' | 'updates'

type ThinkingDisplayField = { display: ThinkingDisplay }

interface ThinkingDisplaySetting {
  display: ThinkingDisplay | null
  explicit: boolean
}

export const THINKING_SUMMARIES_REFUSED_LINE = 'Thinking summaries are not available on this sign-in; thinking stays hidden.'

const refusedRoutes = new Set<string>()
const noticesOwed = new Set<string>()

export function resolveThinkingDisplaySetting(raw: string | undefined): ThinkingDisplaySetting {
  if (raw === undefined || raw.trim() === '') return { display: 'summarized', explicit: false }
  const value = raw.trim().toLowerCase()
  if (value === 'summarized') return { display: 'summarized', explicit: true }
  if (value === 'updates' || value === '1' || value === 'true') return { display: 'updates', explicit: true }
  if (value === '0' || value === 'off' || value === 'false' || value === 'none' || value === 'omitted') {
    return { display: null, explicit: true }
  }
  logForDebugging(
    `MERCURY_THINKING_DISPLAY=${raw}: not a known value (summarized · updates · off) — riding the default, as when unset`,
    { level: 'warn' },
  )
  return { display: 'summarized', explicit: false }
}

interface ThinkingDisplayReads {
  firstParty?: () => boolean
  env?: string | undefined
}

function summaryRoute(): string {
  return `${hostEnv().ANTHROPIC_BASE_URL ?? ''} ${isClaudeAISubscriber() ? 'subscription' : 'key'}`
}

export function applyThinkingDisplay<T extends { type: string }>(
  model: string,
  thinking: T | undefined,
  betas: string[],
  summaries: boolean,
  reads?: ThinkingDisplayReads,
): T | (T & ThinkingDisplayField) | undefined {
  if (thinking === undefined || thinking.type === 'disabled') return thinking
  const raw = reads !== undefined && 'env' in reads ? reads.env : flagEnv('MERCURY_THINKING_DISPLAY')
  const setting = resolveThinkingDisplaySetting(raw)
  if (setting.display === null) return thinking
  if (setting.display === 'updates') {
    if (!modelNarratesInThinkingBlocks(model)) return thinking
    if (!betas.includes(THINKING_DISPLAY_UPDATES_BETA_HEADER)) {
      betas.push(THINKING_DISPLAY_UPDATES_BETA_HEADER)
    }
    return { ...thinking, display: 'updates' }
  }
  if (!summaries || !modelThinkingDisplayDefaultsOmitted(model)) return thinking
  if (!setting.explicit && !(reads?.firstParty ?? isFirstPartyAnthropicBaseUrl)()) return thinking
  if (refusedRoutes.has(summaryRoute())) return thinking
  return { ...thinking, display: 'summarized' }
}

export function thinkingSummaryRefusedBy(thinking: unknown, error: unknown): boolean {
  if (!isRecord(thinking) || thinking.display !== 'summarized') return false
  return isRecord(error) && error.status === 400 && /\bdisplay\b/i.test(refusalWordsOf(error))
}

export function noteThinkingSummariesRefused(ownerKey: string): void {
  refusedRoutes.add(summaryRoute())
  noticesOwed.add(ownerKey)
}

export function takeThinkingSummaryNotice(ownerKey: string): string | null {
  return noticesOwed.delete(ownerKey) ? THINKING_SUMMARIES_REFUSED_LINE : null
}
