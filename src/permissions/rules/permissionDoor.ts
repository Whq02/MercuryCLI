import type { ToolPermissionContext } from '../../tools/kit/tool.js'
import type { PermissionRule, PermissionRuleSource, PermissionUpdate } from './permissions.js'
import { isOneOf } from '../../platform/primitives/isOneOf.js'
import { applyPermissionUpdate, applyPermissionUpdates } from './permissionUpdate.js'
import { noteAllowRulesOfSettingsChange } from './lateAllowRules.js'
import {
  deletePermissionRuleFromSettings, shouldAllowManagedPermissionRulesOnly,
  type PermissionRuleFromEditableSettings,
} from './permissionsLoader.js'

const diskRuleSources = ['userSettings', 'projectSettings', 'localSettings'] as const
const deletionPolicy: Partial<Record<PermissionRuleSource, 'disk' | 'locked'>> = {
  userSettings: 'disk',
  projectSettings: 'disk',
  localSettings: 'disk',
  policySettings: 'locked',
  flagSettings: 'locked',
  command: 'locked',
}

type RuleChange = Extract<PermissionUpdate, { rules: unknown }>

function collectRuleChanges(rules: PermissionRule[], type: RuleChange['type']): PermissionUpdate[] {
  const batches = Map.groupBy(rules, rule => `${rule.source}:${rule.ruleBehavior}`)
  return Array.from(batches.values(), group => ({
    type,
    rules: group.map(rule => rule.ruleValue),
    behavior: group[0]!.ruleBehavior,
    destination: group[0]!.source,
  } as PermissionUpdate))
}

function* emptyRuleSources(sources: readonly PermissionRuleSource[]): Generator<PermissionUpdate> {
  for (const destination of sources) {
    for (const behavior of ['allow', 'deny', 'ask'] as const) {
      yield { type: 'replaceRules', rules: [], behavior, destination } as PermissionUpdate
    }
  }
}

export function applyPermissionRulesToPermissionContext(context: ToolPermissionContext, rules: PermissionRule[]): ToolPermissionContext {
  return applyPermissionUpdates(context, collectRuleChanges(rules, 'addRules'))
}

function withoutRulesSetAsideFrom(context: ToolPermissionContext, sources: readonly PermissionRuleSource[]): ToolPermissionContext {
  const aside = context.strippedDangerousRules
  if (aside === undefined || !sources.some(source => aside[source] !== undefined)) return context
  const kept = Object.fromEntries(Object.entries(aside).filter(([source]) => !isOneOf(sources, source)))
  return { ...context, strippedDangerousRules: kept }
}

export function syncPermissionRulesFromDisk(context: ToolPermissionContext, rules: PermissionRule[]): ToolPermissionContext {
  const sources: readonly PermissionRuleSource[] = shouldAllowManagedPermissionRulesOnly()
    ? [...diskRuleSources, 'cliArg', 'session', ...diskRuleSources]
    : diskRuleSources
  const base = withoutRulesSetAsideFrom(context, sources)
  const next = applyPermissionUpdates(base, [...emptyRuleSources(sources), ...collectRuleChanges(rules, 'replaceRules')])
  noteAllowRulesOfSettingsChange(context, next)
  return next
}

export async function deletePermissionRule({
  rule,
  initialContext,
  setToolPermissionContext,
}: {
  rule: PermissionRule
  initialContext: ToolPermissionContext
  setToolPermissionContext: (context: ToolPermissionContext) => void
}): Promise<void> {
  const policy = deletionPolicy[rule.source]
  if (policy === 'locked') {
    throw new Error('Rules from read-only settings cannot be deleted.')
  }
  const next = applyPermissionUpdate(initialContext, {
    type: 'removeRules',
    rules: [rule.ruleValue],
    behavior: rule.ruleBehavior,
    destination: rule.source,
  } as PermissionUpdate)
  if (policy === 'disk') {
    deletePermissionRuleFromSettings(rule as PermissionRuleFromEditableSettings)
  }
  setToolPermissionContext(next)
}

export {
  getAllowRules,
  getAskRules,
  getDenyRules,
  getDenyRuleForTool,
  filterDeniedAgents,
  getDenyRuleForAgent,
  getRuleByContentsForToolName,
  permissionRuleSourceDisplayString,
} from './decision/rules.js'
