import { getSdkBetas } from '../../boot/process-state/processState.js'
import { getGlobalConfig } from '../../platform/settings/config.js'
import { getContextWindowForModel, getModelInputCeiling, getModelMaxOutputTokens } from '../../models/facts/capabilities.js'
import { flagEnabled, flagEnv } from '../../platform/substrate/flagRegistry.js'

const MIN_AUTO_FOLD_WINDOW = 100_000
const MAX_AUTO_FOLD_WINDOW = 1_000_000
const WARNING_THRESHOLD_BUFFER_TOKENS = 20_000
const MANUAL_FOLD_BUFFER_TOKENS = 3_000
const AUTO_FOLD_BUFFER_TOKENS = 20_000
export const DEFAULT_FOLD_TAIL_TOKENS = 30_000
export const MIN_FOLD_TAIL_TOKENS = 5_000
export const MAX_FOLD_TAIL_TOKENS = 200_000

const FOLD_TAIL_FULL_WINDOW = 1_000_000
const FOLD_TAIL_WINDOW_EXPONENT = 0.25
const FOLD_TAIL_MAX_WINDOW_SHARE = 0.2

const SUMMARY_OUTPUT_RESERVE_TOKENS = 20_000

export const SUMMARY_RESERVE_MAX_WINDOW_DIVISOR = 4
const WARNING_MIN_CEILING_NUMERATOR = 4
const WARNING_MIN_CEILING_DENOMINATOR = 5

export type AutoFoldWindowSource = 'settings' | 'auto' | 'experiment' | 'model-default'

export type TokenWarningLevel = 'ok' | 'warn' | 'compact' | 'blocked'

export function modelMaxWindow(model: string): number {
  return getModelInputCeiling(model, getSdkBetas())
}

export function autoFoldWindowIsInputLimit(model: string, window: number): boolean {
  return window === modelMaxWindow(model) && window < getContextWindowForModel(model, getSdkBetas())
}

export function resolveAutoFoldWindow(
  model: string,
  settingsWindow?: number,
): { window: number; configured: number; source: AutoFoldWindowSource } {
  const modelMax = modelMaxWindow(model)
  const fromSettings = settingsWindow ?? getGlobalConfig().autoCompactWindow
  if (typeof fromSettings === 'number' && fromSettings > 0) {
    const configured = Math.min(Math.max(fromSettings, MIN_AUTO_FOLD_WINDOW), MAX_AUTO_FOLD_WINDOW)
    return { window: Math.min(configured, modelMax), configured, source: 'settings' }
  }
  return { window: modelMax, configured: modelMax, source: 'auto' }
}

export function resolveFoldTailSetting(settingsTail?: number): number {
  const fromSettings = settingsTail ?? getGlobalConfig().compactTailTokens
  if (typeof fromSettings !== 'number' || !(fromSettings > 0)) return DEFAULT_FOLD_TAIL_TOKENS
  return Math.min(Math.max(Math.floor(fromSettings), MIN_FOLD_TAIL_TOKENS), MAX_FOLD_TAIL_TOKENS)
}

export function foldTailBudgetAt(window: number, setting: number): number {
  const scaled = setting * Math.min(1, (window / FOLD_TAIL_FULL_WINDOW) ** FOLD_TAIL_WINDOW_EXPONENT)
  return Math.floor(Math.min(scaled, FOLD_TAIL_MAX_WINDOW_SHARE * window))
}

export function getFoldTailTokenBudget(model: string, settingsTail?: number): number {
  return foldTailBudgetAt(resolveAutoFoldWindow(model).window, resolveFoldTailSetting(settingsTail))
}

export function foldWindowLimits(model: string, window = resolveAutoFoldWindow(model).window, fixedTokens = 0) {
  const upper = getModelMaxOutputTokens(model).upperLimit
  const summaryReserve = Math.min(upper, SUMMARY_OUTPUT_RESERVE_TOKENS, Math.floor(window / SUMMARY_RESERVE_MAX_WINDOW_DIVISOR))
  const eighth = Math.floor(window / 8)
  const turnReserve = Math.min(upper, AUTO_FOLD_BUFFER_TOKENS, eighth)
  const manualReserve = Math.min(MANUAL_FOLD_BUFFER_TOKENS, eighth)
  const effective = window - summaryReserve
  const override = Number.parseInt(flagEnv('MERCURY_BLOCKING_LIMIT_OVERRIDE') ?? '', 10)
  const blockingLimit = Number.isFinite(override) && override > 0 ? override : Math.max(1, effective - manualReserve)
  const pct = pctOverride()
  const fixedFloor = Math.ceil(Math.max(0, fixedTokens)) + Math.ceil(blockingLimit / 4)
  const foldLine = pct === undefined
    ? Math.max(1, blockingLimit - turnReserve, fixedFloor)
    : Math.min(Math.max(1, Math.floor((effective * pct) / 100)), blockingLimit)
  return { summaryReserve, turnReserve, manualReserve, effective, blockingLimit, foldLine }
}

export function getSummaryReserveTokens(model: string): number {
  return foldWindowLimits(model).summaryReserve
}

export function getEffectiveContextWindowSize(model: string, settingsWindow?: number): number {
  return foldWindowLimits(model, resolveAutoFoldWindow(model, settingsWindow).window).effective
}

export function getTurnReserveTokens(model: string): number {
  return foldWindowLimits(model).turnReserve
}

export function getAutoFoldThreshold(model: string): number {
  return foldWindowLimits(model).foldLine
}

function pctOverride(): number | undefined {
  const pctRaw = flagEnv('MERCURY_AUTOCOMPACT_PCT_OVERRIDE')
  if (pctRaw === undefined || pctRaw === '') return undefined
  const pct = Number.parseFloat(pctRaw)
  return Number.isFinite(pct) && pct > 0 && pct <= 100 ? pct : undefined
}

export function thresholdOverridden(): boolean {
  const limitRaw = flagEnv('MERCURY_BLOCKING_LIMIT_OVERRIDE')
  if (limitRaw !== undefined && limitRaw !== '') return true
  return pctOverride() !== undefined
}

export function getAutoFoldThresholdWithFixed(model: string, fixedTokens: number): number {
  return foldWindowLimits(model, undefined, fixedTokens).foldLine
}

export function getModelFoldThreshold(model: string, fixedTokens: number): number {
  return foldWindowLimits(model, modelMaxWindow(model), fixedTokens).foldLine
}

export function autoFoldDisabledReason(): 'MERCURY_COMPACT=0' | 'MERCURY_AUTO_COMPACT=0' | 'turned off in /config' | null {
  if (!flagEnabled('MERCURY_COMPACT')) return 'MERCURY_COMPACT=0'
  if (!flagEnabled('MERCURY_AUTO_COMPACT')) return 'MERCURY_AUTO_COMPACT=0'
  return getGlobalConfig().autoCompactEnabled ? null : 'turned off in /config'
}

export function isAutoFoldEnabled(): boolean {
  return autoFoldDisabledReason() === null
}

export function foldSettingsText(): string {
  const reason = autoFoldDisabledReason()
  if (reason === null) return 'auto-compact on'
  if (reason === 'MERCURY_COMPACT=0') return 'compaction disabled (MERCURY_COMPACT=0); emergency folding is disabled too'
  return `auto-compact ${reason === 'turned off in /config' ? reason : `off (${reason})`}; emergency folding remains enabled`
}

export function getBlockingLimit(model: string, settingsWindow?: number): number {
  return foldWindowLimits(model, resolveAutoFoldWindow(model, settingsWindow).window).blockingLimit
}

export function getModelBlockingLimit(model: string): number {
  return foldWindowLimits(model, modelMaxWindow(model)).blockingLimit
}

export function chosenBelowModel(model: string): boolean {
  return getBlockingLimit(model) < getModelBlockingLimit(model)
}

export function windowHolding(model: string, tokens: number): { window: number; effective: number; blockingLimit: number; own: boolean } {
  const own = chosenBelowModel(model) && tokens >= getBlockingLimit(model)
  const window = own ? modelMaxWindow(model) : resolveAutoFoldWindow(model).window
  const { effective, blockingLimit } = foldWindowLimits(model, window)
  return { window, effective, blockingLimit, own }
}

export function blockingLimitAt(model: string, foldLine: number, settingsWindow?: number): number {
  const lift = Math.max(0, foldLine - getAutoFoldThreshold(model))
  const chosen = getBlockingLimit(model, settingsWindow)
  return lift === 0 ? chosen : Math.min(getModelBlockingLimit(model), chosen + lift)
}

export function calculateTokenWarningState(
  tokenUsage: number,
  model: string,
  settingsWindow?: number,
  foldLine?: number | null,
): { level: TokenWarningLevel; pctLeft?: number } {
  const autoEnabled = isAutoFoldEnabled()
  const chosen = getBlockingLimit(model, settingsWindow)
  const carried = foldLine === null && tokenUsage >= chosen && chosenBelowModel(model)
  const line = autoEnabled || typeof foldLine === 'number' ? getAutoFoldThreshold(model) : 0
  const lift = typeof foldLine === 'number' ? Math.max(0, foldLine - line) : 0
  const ceiling = carried
    ? autoEnabled ? getModelFoldThreshold(model, 0) : foldWindowLimits(model, modelMaxWindow(model)).effective
    : (autoEnabled ? line : getEffectiveContextWindowSize(model, settingsWindow)) + lift
  const warningThreshold = Math.max(
    ceiling - WARNING_THRESHOLD_BUFFER_TOKENS,
    Math.ceil((ceiling * WARNING_MIN_CEILING_NUMERATOR) / WARNING_MIN_CEILING_DENOMINATOR),
  )
  const blockingLimit = carried ? getModelBlockingLimit(model) : lift > 0 ? Math.min(getModelBlockingLimit(model), chosen + lift) : chosen
  const fullWindow = getContextWindowForModel(model, getSdkBetas())
  const pctLeft = fullWindow > 0 ? Math.max(0, Math.round(((ceiling - tokenUsage) / fullWindow) * 100)) : 0
  if (tokenUsage >= blockingLimit) return { level: 'blocked', pctLeft }
  if (autoEnabled && tokenUsage >= ceiling) return { level: 'compact', pctLeft }
  if (tokenUsage >= warningThreshold) return { level: 'warn', pctLeft }
  return { level: 'ok', pctLeft }
}
