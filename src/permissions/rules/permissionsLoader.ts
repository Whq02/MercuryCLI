import { logError } from '../../platform/logs/errorLog.js'
import { isOneOf } from '../../platform/primitives/isOneOf.js'
import type {
  PermissionBehavior,
  PermissionRule,
  PermissionRuleSource,
} from './permissions.js'
import {
  getSettingsForSource,
  updateSettingsForSource,
} from '../../platform/settings/settings.js'
import { getLaunchSettingSources, isCheckoutSourceHeldForTrust } from '../../platform/settings/settingSources.js'
import type { EditableSettingSource, SettingSource } from '../../platform/settings/settingSources.js'
import { EDITABLE_SOURCES } from '../../platform/settings/unknownKeyRemoval.js'
import { permissionRuleValueFromString } from './permissionRuleParser.js'
import { normaliseRuleReasons, ruleSpelling } from './ruleReason.js'

const BEHAVIORS: PermissionBehavior[] = ['allow', 'deny', 'ask']

function isEditableSource(source: PermissionRuleSource): source is EditableSettingSource {
  return isOneOf(EDITABLE_SOURCES, source)
}

export function shouldAllowManagedPermissionRulesOnly(): boolean {
  const settings = getSettingsForSource('policySettings')
  return settings?.guardrails?.managedOnly === true
}

export function shouldShowAlwaysAllowOptions(): boolean {
  return !shouldAllowManagedPermissionRulesOnly()
}

function getPermissionRulesForSource(source: SettingSource): PermissionRule[] {
  const settings = getSettingsForSource(source)
  const guardrails = settings?.guardrails
  if (!guardrails) return []
  const held = isCheckoutSourceHeldForTrust(source)
  const reasons = held ? {} : normaliseRuleReasons(guardrails.reasons)
  const rules: PermissionRule[] = []
  for (const behavior of BEHAVIORS) {
    if (held && behavior === 'allow') continue
    const entries = guardrails[behavior]
    if (!Array.isArray(entries)) continue
    for (const entry of entries) {
      const parsed = permissionRuleValueFromString(entry)
      const spelling = ruleSpelling(parsed)
      const reason = Object.hasOwn(reasons, spelling) ? reasons[spelling] : undefined
      rules.push({
        source,
        ruleBehavior: behavior,
        ruleValue: reason !== undefined ? { ...parsed, reason } : parsed,
      })
    }
  }
  return rules
}

export function loadAllPermissionRulesFromDisk(): PermissionRule[] {
  const managedOnly = shouldAllowManagedPermissionRulesOnly()
  const sources: SettingSource[] = managedOnly
    ? ['policySettings']
    : getLaunchSettingSources()
  return sources.flatMap(source => getPermissionRulesForSource(source))
}

export type PermissionRuleFromEditableSettings = PermissionRule & { source: EditableSettingSource }

export function deletePermissionRuleFromSettings(rule: PermissionRuleFromEditableSettings): boolean {
  if (!isEditableSource(rule.source)) return false
  const settings = getSettingsForSource(rule.source)
  const guardrails = settings?.guardrails
  if (!guardrails) return false
  const existing = guardrails[rule.ruleBehavior]
  if (!Array.isArray(existing)) return false
  const target = ruleSpelling(permissionRuleValueFromString(ruleSpelling(rule.ruleValue)))
  const updated = existing.filter(entry => ruleSpelling(permissionRuleValueFromString(entry)) !== target)
  if (updated.length === existing.length) return false
  const { error } = updateSettingsForSource(rule.source, {
    ...settings,
    guardrails: {
      ...guardrails,
      [rule.ruleBehavior]: updated,
    },
  })
  if (error) {
    logError(error)
    return false
  }
  return true
}
