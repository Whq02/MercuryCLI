#!/usr/bin/env bun
;(globalThis as Record<string, unknown>).MACRO = { VERSION: '1.0.0' }

import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

process.env.MERCURY_CONFIG_DIR = mkdtempSync(join(tmpdir(), 'decision-trace-'))

import { z } from 'zod/v4'

const { decideToolPermission, decideRuleBasedPermissions, defaultDecisionPorts } =
  await import('../../src/permissions/rules/decision/engine.ts')
const DECISION_STAGE_ORDER: Record<'full' | 'ruleSubset', readonly string[]> = {
  full: ['killSwitch', 'toolDenyRule', 'toolAskRule', 'toolVerdict', 'toolVerdictDeny', 'uncheckedAsk', 'userInteractionAsk', 'toolAskRuleCarried', 'contentAskRule', 'orgAskCeiling', 'safetyCheckAsk', 'bypassPosture', 'toolAllowRule', 'resolution'],
  ruleSubset: ['toolDenyRule', 'toolAskRule', 'toolVerdict', 'toolVerdictDeny', 'uncheckedAsk', 'toolAskRuleCarried', 'contentAskRule', 'orgAskCeiling', 'safetyCheckAsk'],
}
const { hasPermissionsToUseTool } = await import(
  '../../src/permissions/rules/permissionDoor.ts'
)
const { getEmptyToolPermissionContext } = await import('../../src/tools/kit/tool.ts')
const { AbortError } = await import('../../src/platform/errors/errors.ts')

let failures = 0
function check(label: string, cond: boolean, detail = ''): void {
  if (!cond) failures++
  console.log(`  [${cond ? 'PASS' : 'FAIL'}] ${label}${!cond && detail ? ` — ${detail}` : ''}`)
}
function section(t: string): void {
  console.log('\n' + '─'.repeat(76) + '\n' + t)
}
const j = (v: unknown): string => JSON.stringify(v)
const guard = setTimeout(() => {
  console.log('\n❌ TIMEOUT — trace proof exceeded 60s')
  process.exit(1)
}, 60_000)
guard.unref?.()

type Verdict =
  | { behavior: 'passthrough' }
  | { behavior: 'allow' }
  | { behavior: 'deny' }
  | { behavior: 'ask'; reason?: 'rule-ask' | 'safetyCheck' | 'plain' }
  | { behavior: 'throw' }

function makeTool(over: {
  name?: string
  verdict?: Verdict
  requiresUserInteraction?: boolean
  orgAskCeiling?: boolean
} = {}): unknown {
  const name = over.name ?? 'FakeTool'
  const verdict = over.verdict ?? { behavior: 'passthrough' }
  return {
    name,
    inputSchema: z.object({}).passthrough(),
    ...(over.requiresUserInteraction ? { requiresUserInteraction: () => true } : {}),
    ...(over.orgAskCeiling
      ? { mcpInfo: { serverName: 'srv', scope: 'project', effectiveMaxPermission: 'ask' } }
      : {}),
    checkPermissions: async () => {
      switch (verdict.behavior) {
        case 'throw':
          throw new Error('checkPermissions exploded')
        case 'allow':
          return { behavior: 'allow', updatedInput: { touched: true } }
        case 'deny':
          return { behavior: 'deny', message: 'tool said no', decisionReason: { type: 'other', reason: 'tool said no' } }
        case 'ask':
          if (verdict.reason === 'rule-ask') {
            return {
              behavior: 'ask',
              message: 'content ask rule',
              decisionReason: {
                type: 'rule',
                rule: {
                  source: 'userSettings',
                  ruleBehavior: 'ask',
                  ruleValue: { toolName: name, ruleContent: 'danger:*' },
                },
              },
            }
          }
          if (verdict.reason === 'safetyCheck') {
            return {
              behavior: 'ask',
              message: 'safety check',
              decisionReason: { type: 'safetyCheck', reason: 'protected path', operatorOnly: true },
            }
          }
          return { behavior: 'ask', message: 'plain ask' }
        default:
          return { behavior: 'passthrough', message: 'no opinion' }
      }
    },
  }
}

function makeContext(opts: {
  mode?: string
  allow?: string[]
  deny?: string[]
  ask?: string[]
  bypassAvailable?: boolean
} = {}): unknown {
  const toolPermissionContext = {
    ...getEmptyToolPermissionContext(),
    mode: (opts.mode ?? 'default') as never,
    alwaysAllowRules: opts.allow ? { userSettings: opts.allow } : {},
    alwaysDenyRules: opts.deny ? { userSettings: opts.deny } : {},
    alwaysAskRules: opts.ask ? { userSettings: opts.ask } : {},
    isBypassPermissionsModeAvailable: opts.bypassAvailable ?? false,
  }
  const appState = { toolPermissionContext }
  return {
    abortController: new AbortController(),
    getAppState: () => appState,
    setAppState: () => {},
    messages: [],
    agentType: undefined,
    options: {},
  }
}

type Trace = {
  entry: string
  toolName: string
  mode: string
  stages: Array<{ stage: string; outcome: string; note?: string }>
  decidedBy: string
}
const full = (tool: unknown, ctx: unknown, ports?: unknown): Promise<{ decision: { behavior: string }; trace: Trace }> =>
  decideToolPermission(tool as never, {}, ctx as never, (ports ?? defaultDecisionPorts) as never) as never
const subset = (tool: unknown, ctx: unknown, ports?: unknown): Promise<{ decision: { behavior: string } | null; trace: Trace }> =>
  decideRuleBasedPermissions(tool as never, {}, ctx as never, (ports ?? defaultDecisionPorts) as never) as never

function checkPrefixLaw(label: string, trace: Trace): void {
  const order = DECISION_STAGE_ORDER[trace.entry as 'full' | 'ruleSubset']
  const ids = trace.stages.map(s => s.stage)
  const isPrefix =
    ids.length <= order.length && ids.every((id, i) => id === order[i])
  const last = trace.stages[trace.stages.length - 1]
  const terminalOk =
    trace.decidedBy === 'none'
      ? trace.stages.every(s => s.outcome === 'pass')
      : last?.stage === trace.decidedBy &&
        last?.outcome === 'decided' &&
        trace.stages.slice(0, -1).every(s => s.outcome === 'pass')
  check(`${label} — prefix law + terminal marking`, isPrefix && terminalOk, `${j(trace)} — stages must follow DECISION_STAGE_ORDER above, pass until the one that decides, and decidedBy must name that last stage; fix the stage recording in decideToolPermission / decideRuleBasedPermissions in src/permissions/rules/decision/engine.ts`)
}

console.log('============================================================')
console.log(' DecisionTrace — the owned engine surface')
console.log('============================================================')

section('full entry — decidedBy lands on the expected stage per terminal outcome')
{
  const rows: Array<[string, unknown, unknown, string, string]> = [
    ['deny rule', makeTool(), makeContext({ deny: ['FakeTool'] }), 'toolDenyRule', 'deny'],
    ['ask rule after the tool verdict', makeTool(), makeContext({ ask: ['FakeTool'] }), 'toolAskRuleCarried', 'ask'],
    ['tool deny', makeTool({ verdict: { behavior: 'deny' } }), makeContext({}), 'toolVerdictDeny', 'deny'],
    [
      'requiresUserInteraction ask',
      makeTool({ verdict: { behavior: 'ask', reason: 'plain' }, requiresUserInteraction: true }),
      makeContext({}),
      'userInteractionAsk',
      'ask',
    ],
    [
      'content ask-rule',
      makeTool({ verdict: { behavior: 'ask', reason: 'rule-ask' } }),
      makeContext({}),
      'contentAskRule',
      'ask',
    ],
    ['org ask-ceiling', makeTool({ orgAskCeiling: true }), makeContext({}), 'orgAskCeiling', 'ask'],
    [
      'safetyCheck ask',
      makeTool({ verdict: { behavior: 'ask', reason: 'safetyCheck' } }),
      makeContext({}),
      'safetyCheckAsk',
      'ask',
    ],
    ['bypass posture', makeTool(), makeContext({ mode: 'sovereign' }), 'bypassPosture', 'allow'],
    ['allow rule', makeTool(), makeContext({ allow: ['FakeTool'] }), 'toolAllowRule', 'allow'],
    ['passthrough → ask at resolution', makeTool(), makeContext({}), 'resolution', 'ask'],
    ['tool allow stands at resolution', makeTool({ verdict: { behavior: 'allow' } }), makeContext({}), 'resolution', 'allow'],
    ['sovereign × content ask-rule', makeTool({ verdict: { behavior: 'ask', reason: 'rule-ask' } }), makeContext({ mode: 'sovereign' }), 'contentAskRule', 'allow'],
    ['sovereign × whole-tool ask rule (carried past the verdict, decided at its road)', makeTool(), makeContext({ mode: 'sovereign', ask: ['FakeTool'] }), 'toolAskRuleCarried', 'allow'],
    ['sovereign × whole-tool ask rule + a deny verdict → the deny wins', makeTool({ verdict: { behavior: 'deny' } }), makeContext({ mode: 'sovereign', ask: ['FakeTool'] }), 'toolVerdictDeny', 'deny'],
    ['sovereign × org ask-ceiling', makeTool({ orgAskCeiling: true }), makeContext({ mode: 'sovereign' }), 'orgAskCeiling', 'allow'],
    ['sovereign × safetyCheck ask', makeTool({ verdict: { behavior: 'ask', reason: 'safetyCheck' } }), makeContext({ mode: 'sovereign' }), 'safetyCheckAsk', 'allow'],
  ]
  for (const [label, tool, ctx, wantStage, wantBehavior] of rows) {
    const { decision, trace } = await full(tool, ctx)
    check(
      `${label} → decidedBy ${wantStage} (${wantBehavior})`,
      trace.decidedBy === wantStage && decision.behavior === wantBehavior,
      `${j({ decidedBy: trace.decidedBy, behavior: decision.behavior })} — the stage that decides this row is wrong; fix its place in decideToolPermission in src/permissions/rules/decision/engine.ts`,
    )
    checkPrefixLaw(label, trace)
  }
  const stoodDown = await full(makeTool({ verdict: { behavior: 'ask', reason: 'safetyCheck' } }), makeContext({ mode: 'sovereign' }))
  const roadRecord = stoodDown.trace.stages.find(s => s.stage === 'safetyCheckAsk')
  check(
    'the road that stood down is noted with the posture\'s word',
    roadRecord?.outcome === 'decided' && (roadRecord.note ?? '').includes('sovereign') && (roadRecord.note ?? '').includes('stands down'),
    `${j(stoodDown.trace)} — in sovereign mode the safetyCheckAsk stage must be decided with a note naming the posture and 'stands down'; fix the note in decideToolPermission in src/permissions/rules/decision/engine.ts`,
  )
}

section('ruleSubset entry — null on no-objection, subset order, no abort gate')
{
  let r = await subset(makeTool(), makeContext({}))
  check('no objection → null decision', r.decision === null, `${j(r.decision)} — decideRuleBasedPermissions in src/permissions/rules/decision/engine.ts must return a null decision when no rule objects`)
  check("no objection → decidedBy 'none'", r.trace.decidedBy === 'none', `${j(r.trace)} — decideRuleBasedPermissions in src/permissions/rules/decision/engine.ts must leave decidedBy 'none' when no stage decides`)
  checkPrefixLaw('subset no-objection', r.trace)

  r = await subset(makeTool({ verdict: { behavior: 'ask', reason: 'plain' } }), makeContext({}))
  check('plain tool ask → null (mode layer decides later)', r.decision === null, `got ${j(r.decision)} — decideRuleBasedPermissions in src/permissions/rules/decision/engine.ts must not decide a plain tool ask`)

  r = await subset(makeTool({ orgAskCeiling: true }), makeContext({}))
  check('org ask-ceiling → decidedBy orgAskCeiling', r.trace.decidedBy === 'orgAskCeiling', `${j(r.trace)} — the orgAskCeiling stage of decideRuleBasedPermissions in src/permissions/rules/decision/engine.ts must decide an MCP tool capped at ask`)
  checkPrefixLaw('subset org-ceiling', r.trace)

  for (const [label, tool, road] of [
    ['content ask-rule', makeTool({ verdict: { behavior: 'ask', reason: 'rule-ask' } }), 'contentAskRule'],
    ['org ask-ceiling', makeTool({ orgAskCeiling: true }), 'orgAskCeiling'],
    ['safetyCheck', makeTool({ verdict: { behavior: 'ask', reason: 'safetyCheck' } }), 'safetyCheckAsk'],
  ] as Array<[string, unknown, string]>) {
    r = await subset(tool, makeContext({ mode: 'sovereign' }))
    const record = r.trace.stages.find(s => s.stage === road)
    check(
      `sovereign × ${label} → null, decidedBy 'none', the road passed and noted`,
      r.decision === null && r.trace.decidedBy === 'none' && record?.outcome === 'pass' && (record.note ?? '').includes('stands down'),
      `${j(r.trace)} — in sovereign mode the ${road} stage of decideRuleBasedPermissions in src/permissions/rules/decision/engine.ts must pass with a note containing 'stands down' and decide nothing`,
    )
    checkPrefixLaw(`subset sovereign ${label}`, r.trace)
  }

  const aborted = makeContext({}) as { abortController: AbortController }
  aborted.abortController.abort()
  let threw = false
  try {
    r = await subset(makeTool(), aborted)
  } catch {
    threw = true
  }
  check('pre-aborted signal does NOT throw on the subset (as-is)', !threw && r.decision === null, `threw=${threw} decision=${j(r.decision)} — decideRuleBasedPermissions in src/permissions/rules/decision/engine.ts must not run the abort gate`)
}

section('full entry — abort gate')
{
  const aborted = makeContext({}) as { abortController: AbortController }
  aborted.abortController.abort()
  let threw = false
  try {
    await full(makeTool(), aborted)
  } catch {
    threw = true
  }
  check('pre-aborted signal throws on the full entry', threw, `decideToolPermission in src/permissions/rules/decision/engine.ts must throw an AbortError when the context's abortController is already aborted`)
}

section('DecisionPorts are honored')
{
  const killPorts = { ...defaultDecisionPorts, isToolKilled: () => true }
  let r = await full(makeTool(), makeContext({ mode: 'sovereign' }), killPorts)
  check(
    'injected kill-switch decides at killSwitch, even in bypass',
    r.trace.decidedBy === 'killSwitch' && r.decision.behavior === 'deny',
    `${j({ decidedBy: r.trace.decidedBy, behavior: r.decision.behavior })} — decideToolPermission in src/permissions/rules/decision/engine.ts must ask ports.isToolKilled first and deny at the killSwitch stage, before any bypass`,
  )
  checkPrefixLaw('kill-switch', r.trace)

  const failPorts = {
    ...defaultDecisionPorts,
    resolveToolVerdict: async () => {
      throw new Error('port exploded')
    },
  }
  for (const [posture, context] of [['default', makeContext({})], ['default, the tool allowed by rule', makeContext({ allow: ['FakeTool'] })], ['sovereign', makeContext({ mode: 'sovereign' })]] as const) {
    r = await full(makeTool({ verdict: { behavior: 'allow' } }), context, failPorts)
    const verdictRecord = r.trace.stages.find(s => s.stage === 'toolVerdict')
    check(
      `verdict-resolution failure is the unchecked ask, never an allow (${posture})`,
      r.decision.behavior === 'ask' && r.trace.decidedBy === 'uncheckedAsk' && (verdictRecord?.note ?? '').includes('failed'),
      `${j({ behavior: r.decision.behavior, decidedBy: r.trace.decidedBy, note: verdictRecord?.note })} — when ports.resolveToolVerdict throws on an input its schema accepts, decideToolPermission in src/permissions/rules/decision/engine.ts must record a 'failed' note on the toolVerdict stage and decide the unchecked ask at the uncheckedAsk stage, which no rule and no posture answers`,
    )
    checkPrefixLaw(`verdict-resolution failure (${posture})`, r.trace)
  }

  const abortPorts = {
    ...defaultDecisionPorts,
    resolveToolVerdict: async () => {
      throw new AbortError()
    },
  }
  let threw = false
  try {
    await full(makeTool(), makeContext({}), abortPorts)
  } catch (e) {
    threw = e instanceof AbortError
  }
  check('an AbortError from verdict resolution rethrows (abort totality)', threw, `decideToolPermission in src/permissions/rules/decision/engine.ts must rethrow an AbortError from ports.resolveToolVerdict instead of degrading it to passthrough`)
}

section('wrapper parity — the public entry returns the engine decision')
{
  for (const [label, tool, ctx] of [
    ['default mode ask', makeTool(), makeContext({})],
    ['bypass allow', makeTool(), makeContext({ mode: 'sovereign' })],
    ['deny rule', makeTool(), makeContext({ deny: ['FakeTool'] })],
  ] as Array<[string, unknown, unknown]>) {
    const engine = await full(tool, ctx)
    const wrapper = await (hasPermissionsToUseTool as never as (
      ...a: unknown[]
    ) => Promise<unknown>)(tool, {}, ctx, { message: { id: 'msg_trace' } }, 'toolu_trace')
    check(`${label}: wrapper === engine decision`, j(wrapper) === j(engine.decision), `${j({ wrapper, engine: engine.decision })} — hasPermissionsToUseTool in src/permissions/rules/permissionDoor.ts must return the decision of decideToolPermission unchanged`)
  }
}

console.log('\n============================================================')
if (failures === 0) {
  console.log(' ✅ DECISION TRACE GREEN')
  process.exit(0)
}
console.log(` ❌ ${failures} DECISION TRACE FAILURE(S)`)
process.exit(1)
