#!/usr/bin/env bun
import '../lib/hermetic.ts'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { PassThrough } from 'node:stream'
import { getPlatform } from '../../src/platform/environment/platform.js'
(globalThis as Record<string, unknown>).MACRO = { VERSION: '1.0.0' }
process.env.MERCURY_DESKTOP_DRIVER = 'fake'
process.env.BROWSER = '/usr/bin/true'
for (const key of ['MERCURY_COMPUTER_USE', 'MERCURY_COMPUTER_ACCESS', 'MERCURY_SKIP_PERMISSIONS', 'MERCURY_DESKTOP_FAKE_SCENE']) delete process.env[key]

const ROOT = resolve(import.meta.dir, '..', '..')

let failures = 0
let checks = 0
const zeroCardsWhereBySection: Record<string, string> = {
  '§0': 'fix modeBypassesPermissions in src/permissions/rules/permissionMode.ts',
  '§1': 'under sovereign the decideToolPermission stages in src/permissions/rules/decision/engine.ts must allow every ask but the unchecked one, which they hold at the uncheckedAsk stage (the wrapper is src/permissions/rules/decision/wrapper.ts)',
  '§2': 'under sovereign the share-path ask must be allowed by the engine in src/permissions/rules/decision/engine.ts, and in default mode the tool must still ask with the SMB/WebDAV sentence; a PowerShell command its parser cannot read is the unchecked ask in src/tools/powershell/powershellPermissions.ts, held under sovereign too',
  '§3': 'fix resolveComputerAccess in src/platform/substrate/startupMenu.ts, or the ask stages of decideToolPermission in src/permissions/rules/decision/engine.ts',
  '§4': 'fix resolveHookPermissionDecision in src/engine/tool-dispatch/toolHooks.ts',
  '§5': 'fix createRunnerAsks in src/daemon/runner/runnerAsks.ts, or AsksPart in src/engine/connector/daemon/asks.ts',
  '§6': 'fix resolveSessionPermissionMode or validateModeEntry in src/permissions/rules/permissionSetup.ts',
  '§7': 'a command a tool starts must get the Bash decision under sovereign; fix decideToolPermission in src/permissions/rules/decision/engine.ts and the tool named in the label',
  '§8': 'under sovereign a command the Bash layer cannot follow must be allowed or refused, never asked; fix decideToolPermission in src/permissions/rules/decision/engine.ts or src/tools/shell/bashPermissions.ts',
}
let zeroCardsWhere = ''
function check(label: string, ok: boolean, detail = ''): void {
  checks++
  if (!ok) failures++
  console.log(`  [${ok ? 'PASS' : 'FAIL'}] ${label}${!ok ? ` — (${zeroCardsWhere})${detail ? ' ' + detail.slice(0, 700) : ''}` : ''}`)
}
const section = (title: string): void => {
  zeroCardsWhere = zeroCardsWhereBySection[title.slice(0, 2)] ?? ''
  console.log(`\n${title}`)
}
const sleep = (ms: number): Promise<void> => new Promise(r => setTimeout(r, ms))

const { getEmptyToolPermissionContext } = await import('../../src/tools/kit/tool.ts')
const { decideToolPermission } = await import('../../src/permissions/rules/decision/engine.ts')
const { modeBypassesPermissions } = await import('../../src/permissions/rules/permissionMode.ts')
const { decideToolPermissionWithModes } = await import('../../src/permissions/rules/decision/wrapper.ts')
const { hasPermissionsToUseTool } = await import('../../src/permissions/rules/permissionDoor.ts')
const { resolveHookPermissionDecision } = await import('../../src/engine/tool-dispatch/toolHooks.ts')
const { resolveComputerAccess, COMPUTER_ACCESS_VALUES } = await import('../../src/platform/substrate/startupMenu.ts')
const { resolveSessionPermissionMode, validateModeEntry } = await import('../../src/permissions/rules/permissionSetup.ts')
const { EditTool } = await import('../../src/tools/edit/EditTool.ts')
const { WriteTool } = await import('../../src/tools/write/WriteTool.ts')
const { ReadTool } = await import('../../src/tools/read/ReadTool.ts')
const { GlobTool } = await import('../../src/tools/glob/GlobTool.ts')
const { GrepTool } = await import('../../src/tools/grep/GrepTool.ts')
const { ChangeSetTool } = await import('../../src/tools/change-set/ChangeSetTool.ts')
const { BashTool } = await import('../../src/tools/shell/BashTool.tsx')
const { PowerShellTool } = await import('../../src/tools/powershell/PowerShellTool.tsx')
const { parsePowerShellCommand } = await import('../../src/platform/shell/powershell/parser.ts')
const { ComputerTool } = await import('../../src/tools/computer/ComputerTool.ts')
const { resetDesktopDriverForTest } = await import('../../src/integrations/desktop/resolveDriver.ts')
const desktop = await import('../../src/integrations/desktop/desktopSession.ts')
const { toolContext, withScreenshot, ownerOf } = await import('../computer/computerToolKit.ts')
const { createRunnerAsks } = await import('../../src/daemon/runner/runnerAsks.ts')
const { createPeer } = await import('../../src/daemon/runner-wire/peer.ts')
const { z } = await import('zod/v4')

type Mode = 'default' | 'sovereign'
type Decision = { behavior: string; message?: string; decisionReason?: { type?: string; road?: string; mode?: string } }
type Outcome = { decision: Decision; trace: { decidedBy: string } }

function contextOf(mode: Mode, rules: { ask?: string[]; allow?: string[]; deny?: string[] } = {}) {
  const permission = {
    ...getEmptyToolPermissionContext(),
    mode,
    isBypassPermissionsModeAvailable: mode === 'sovereign',
    alwaysAskRules: rules.ask ? { localSettings: rules.ask } : {},
    alwaysAllowRules: rules.allow ? { localSettings: rules.allow } : {},
    alwaysDenyRules: rules.deny ? { localSettings: rules.deny } : {},
  }
  const state = { toolPermissionContext: permission, tasks: {}, sessionHooks: new Map() }
  return {
    options: { tools: [], commands: [], verbose: false, mcpClients: [], isNonInteractiveSession: false, agentDefinitions: { activeAgents: [], allAgents: [] } },
    abortController: new AbortController(),
    messages: [],
    readFileState: new Map(),
    getAppState: () => state,
    setAppState: () => undefined,
    setResponseLength: () => undefined,
    updateFileHistoryState: () => undefined,
    updateAttributionState: () => undefined,
  } as never
}

const stubTool = (name: string, verdict: Record<string, unknown>, extra: Record<string, unknown> = {}) =>
  ({ name, inputSchema: z.object({}).passthrough(), checkPermissions: async () => verdict, ...extra }) as never

const decide = (tool: unknown, input: Record<string, unknown>, context: unknown): Promise<Outcome> =>
  decideToolPermission(tool as never, input, context as never) as unknown as Promise<Outcome>

const SHARE = String.raw`\\fileserver\projects\notes.txt`
const parserReads = (command: string): Promise<boolean> => parsePowerShellCommand(command).then(parsed => parsed.valid, () => false)
const assistant = { message: { id: 'zero-cards' } } as never

section('§0 the law in source: one posture predicate, one card road')
{
  check('the posture predicate is the shared modeBypassesPermissions read on the permission context', modeBypassesPermissions('sovereign') === true && modeBypassesPermissions('default') === false && modeBypassesPermissions('flow') === false)
}

section('§1 the roads that already stand down: every plain ask verdict is ALLOWED under the posture, named in the reason')
{
  const roads: Array<[string, Record<string, unknown>, Record<string, unknown>, string]> = [
    ['a passthrough verdict (the ordinary ask)', { behavior: 'passthrough', message: 'Permission?' }, {}, 'bypassPosture'],
    ['an ask the tool cannot classify (other)', { behavior: 'ask', message: 'needs approval', decisionReason: { type: 'other', reason: 'unclassified' } }, {}, 'bypassPosture'],
    ['an ask outside the starting folder (workingDir)', { behavior: 'ask', message: 'outside', decisionReason: { type: 'workingDir', reason: 'the path is outside the starting folder' } }, {}, 'bypassPosture'],
    ['a plain operator-only safety check', { behavior: 'ask', message: 'sensitive', decisionReason: { type: 'safetyCheck', reason: 'sensitive', operatorOnly: true } }, {}, 'safetyCheckAsk'],
    ['a content ask rule', { behavior: 'ask', message: 'rule', decisionReason: { type: 'rule', rule: { source: 'localSettings', ruleBehavior: 'ask', ruleValue: { toolName: 'Stub', ruleContent: 'x' } } } }, {}, 'contentAskRule'],
    ['the MCP org ask ceiling', { behavior: 'passthrough', message: 'org' }, { mcpInfo: { effectiveMaxPermission: 'ask' } }, 'orgAskCeiling'],
    ['the Browser provision consent (a plain ask with the plan as its reason)', { behavior: 'ask', message: 'Browser provision: download Chrome for Testing', decisionReason: { type: 'other', reason: 'build 140 · 160 MB' }, updatedInput: { op: 'provision', buildId: '140' } }, {}, 'bypassPosture'],
  ]
  for (const [label, verdict, extra, stage] of roads) {
    const tool = stubTool(extra.mcpInfo ? 'mcp__org__stub' : 'Stub', verdict, extra)
    const under = await decide(tool, { op: 'x' }, contextOf('sovereign'))
    check(`${label}: allowed at ${stage} under sovereign`, under.decision.behavior === 'allow' && under.trace.decidedBy === stage, JSON.stringify({ decidedBy: under.trace.decidedBy, decision: under.decision }))
    const outside = await decide(tool, { op: 'x' }, contextOf('default'))
    check(`${label}: still asks in default mode`, outside.decision.behavior === 'ask', JSON.stringify(outside.decision))
  }
  const unread = 'The command could not be checked: fixture'
  const unchecked = await decide(stubTool('Stub', { behavior: 'ask', message: unread, decisionReason: { type: 'safetyCheck', reason: unread, operatorOnly: true, unchecked: true } }), { op: 'x' }, contextOf('sovereign'))
  check('the one ask the posture does not answer: a check that could not read the call is the unchecked ask, held under sovereign', unchecked.decision.behavior === 'ask' && unchecked.trace.decidedBy === 'uncheckedAsk', JSON.stringify({ decidedBy: unchecked.trace.decidedBy, decision: unchecked.decision }))
  const askRule = stubTool('Stub', { behavior: 'allow', updatedInput: {} })
  const carried = await decide(askRule, {}, contextOf('sovereign', { ask: ['Stub'] }))
  check('a whole-tool ask rule is carried past the verdict and allowed (the carry is the road)', carried.decision.behavior === 'allow' && carried.trace.decidedBy === 'toolAskRuleCarried' && carried.decision.decisionReason?.type === 'bypassedAsk', JSON.stringify(carried))
  const denied = await decide(askRule, {}, contextOf('sovereign', { deny: ['Stub'] }))
  check('a deny rule still refuses under sovereign (a refusal is not a card)', denied.decision.behavior === 'deny' && denied.trace.decidedBy === 'toolDenyRule')
  const wrapped = await decideToolPermissionWithModes(stubTool('Stub', { behavior: 'ask', message: 'ask', decisionReason: { type: 'other', reason: 'x' } }), { op: 'x' }, contextOf('sovereign'), assistant, 'toolu_wrapped')
  check('the mode wrapper adds no ask of its own under sovereign (its floors are Flow\'s)', wrapped.decision.behavior === 'allow' && wrapped.wrapper.decidedBy === 'engine', JSON.stringify(wrapped.wrapper))
  const lateRules = await import('../../src/permissions/rules/lateAllowRules.ts').catch(() => null)
  lateRules?.noteAllowRulesOfSettingsChange({ ...getEmptyToolPermissionContext() } as never, { ...getEmptyToolPermissionContext(), alwaysAllowRules: { localSettings: ['Stub'] } } as never)
  const arrived = await decideToolPermissionWithModes(stubTool('Stub', { behavior: 'ask', message: 'ask', decisionReason: { type: 'other', reason: 'x' } }), { op: 'x' }, contextOf('sovereign', { allow: ['Stub'] }), assistant, 'toolu_arrived')
  check('an allow rule that arrived by a settings change while the session runs raises no ask under sovereign (Flow alone reads the rules of the session\'s start)', arrived.decision.behavior === 'allow' && arrived.wrapper.decidedBy === 'engine', JSON.stringify(arrived.wrapper))
  lateRules?.forgetLateAllowRules()
  const estate = (await import('../../src/permissions/rules/filesystem.ts')) as { noteComposedInstructionImports?: (paths: string[]) => void }
  const imported = join(ROOT, 'docs', 'zero-cards-imported.md')
  estate.noteComposedInstructionImports?.([imported])
  const steering = await decide(WriteTool, { file_path: imported, content: 'x' }, contextOf('sovereign'))
  check('a write of a file the instruction files import asks nothing under sovereign', steering.decision.behavior === 'allow', JSON.stringify(steering.decision).slice(0, 300))
  const steeringShell = await decide(BashTool, { command: `echo x > ${imported}` }, contextOf('sovereign'))
  check('the same write through a shell redirect asks nothing under sovereign', steeringShell.decision.behavior === 'allow', JSON.stringify(steeringShell.decision).slice(0, 300))
  estate.noteComposedInstructionImports?.([])
}

section('§2 the Windows share road (A2): a UNC path asks on Windows and never on the Mac — under sovereign it must not ask on either')
{
  getPlatform.cache.set(undefined, 'windows')
  const fileRoads: Array<[string, unknown, Record<string, unknown>]> = [
    ['Edit', EditTool, { file_path: SHARE, old_string: 'old', new_string: 'new' }],
    ['Write', WriteTool, { file_path: SHARE, content: 'new' }],
    ['Read', ReadTool, { file_path: SHARE }],
    ['Glob', GlobTool, { path: SHARE, pattern: '*' }],
    ['Grep', GrepTool, { path: SHARE, pattern: 'text' }],
    ['ChangeSet', ChangeSetTool, { op: 'preview', changes: [{ file_path: SHARE, expected_anchor: 'fa:0123456789ab', hunks: [{ lines: '1', replace: 'new' }] }] }],
    ['Bash', BashTool, { command: String.raw`type \\fileserver\projects\notes.txt` }],
    ['PowerShell', PowerShellTool, { command: String.raw`Get-Content \\fileserver\projects\notes.txt` }],
  ]
  for (const [name, tool, input] of fileRoads) {
    const outside = await decide(tool, input, contextOf('default'))
    check(`${name} ${SHARE}: asks in default mode on Windows with the share sentence (unchanged)`, outside.decision.behavior === 'ask' && (outside.decision.message ?? '').includes('SMB/WebDAV'), JSON.stringify(outside.decision))
    const under = await decide(tool, input, contextOf('sovereign'))
    if (tool === PowerShellTool && !(await parserReads(String(input.command)))) {
      check(`${name} ${SHARE}: this machine's PowerShell parser cannot read it, so under sovereign it is the unchecked ask, the share sentence first`, under.decision.behavior === 'ask' && under.trace.decidedBy === 'uncheckedAsk' && (under.decision.message ?? '').includes('SMB/WebDAV'), JSON.stringify({ decidedBy: under.trace.decidedBy, decision: under.decision }))
    } else {
      check(`${name} ${SHARE}: ALLOWED under sovereign — the share sentence rides the allowance, no card`, under.decision.behavior === 'allow' && under.decision.decisionReason?.type === 'bypassedAsk' && under.decision.decisionReason.road === 'safetyCheckAsk', JSON.stringify({ decidedBy: under.trace.decidedBy, decision: under.decision }))
    }
  }
  const shareSpellings: Array<[string, string]> = [
    ['forward-slash UNC', '//fileserver/projects/notes.txt'],
    ['WSL share', String.raw`\\wsl.localhost\Ubuntu\home\alice\proj\notes.txt`],
    ['WSL share, forward slashes', '//wsl.localhost/Ubuntu/home/alice/proj/notes.txt'],
    ['legacy WSL share', String.raw`\\wsl$\Ubuntu\home\alice\proj\notes.txt`],
    ['administrative share on this box', String.raw`\\localhost\C$\Users\Alice\m34-play\share\notes.txt`],
    ['extended-length UNC', String.raw`\\?\UNC\fileserver\projects\notes.txt`],
  ]
  for (const [label, spelling] of shareSpellings) {
    const outside = await decide(ReadTool, { file_path: spelling }, contextOf('default'))
    check(`Read ${label} ${spelling}: asks in default mode on Windows with the share sentence`, outside.decision.behavior === 'ask' && (outside.decision.message ?? '').includes('SMB/WebDAV'), JSON.stringify(outside.decision))
    const under = await decide(ReadTool, { file_path: spelling }, contextOf('sovereign'))
    check(`Read ${label}: ALLOWED under sovereign, the share sentence on the allowance`, under.decision.behavior === 'allow' && under.decision.decisionReason?.type === 'bypassedAsk' && under.decision.decisionReason.road === 'safetyCheckAsk', JSON.stringify(under.decision))
    const command = `Get-Content ${spelling}`
    const shell = await decide(PowerShellTool, { command }, contextOf('sovereign'))
    if (await parserReads(command)) check(`PowerShell Get-Content ${label}: no card under sovereign`, shell.decision.behavior === 'allow', JSON.stringify(shell.decision))
    else check(`PowerShell Get-Content ${label}: this machine's PowerShell parser cannot read it, so under sovereign it is the unchecked ask`, shell.decision.behavior === 'ask' && shell.trace.decidedBy === 'uncheckedAsk', JSON.stringify(shell.decision))
  }
  for (const [label, spelling] of [['a mapped drive, forward slashes', 'Z:/proj/notes.txt'], ['a local path with forward slashes', 'C:/Users/Alice/proj/notes.txt']] as const) {
    const read = await decide(ReadTool, { file_path: spelling }, contextOf('sovereign'))
    check(`Read ${label} ${spelling}: a drive letter carries no host, so no share question and no card under sovereign (the backslash spelling Z:\\proj needs a win32 path.resolve — the Windows box's check)`, read.decision.behavior === 'allow' && read.decision.decisionReason?.type !== 'bypassedAsk', JSON.stringify(read.decision))
  }
  getPlatform.cache.set(undefined, 'macos')
  const mac = await decide(EditTool, { file_path: SHARE, old_string: 'old', new_string: 'new' }, contextOf('sovereign'))
  check('on the Mac the same spelling never raised the share question; under sovereign it is allowed too (whatever does not ask on the Mac must not ask on Windows)', mac.decision.behavior === 'allow', JSON.stringify(mac.decision))
  getPlatform.cache.delete(undefined)
}

section('§3 the Computer first-act card (A1): a saved access type never asks under sovereign')
{
  for (const saved of COMPUTER_ACCESS_VALUES) {
    const access = resolveComputerAccess(saved, true)
    check(`access saved as ${saved}: under sovereign the access is full, by sovereign mode`, access.value === 'full' && access.source === 'sovereign mode', JSON.stringify(access))
    const off = resolveComputerAccess(saved, false)
    check(`access saved as ${saved}: with sovereign off the saved value stands`, off.value === saved && off.source === 'saved', JSON.stringify(off))
  }
  check('unset access follows the posture: asks with it off, full with it on', resolveComputerAccess(null, false).value === 'asks' && resolveComputerAccess(null, true).value === 'full')
  const scenes: Array<['asks' | 'permissive', Mode, string, string]> = [
    ['asks', 'default', 'ask', 'userInteractionAsk'],
    ['asks', 'sovereign', 'allow', 'bypassPosture'],
    ['permissive', 'sovereign', 'allow', 'bypassPosture'],
  ]
  for (const [saved, mode, behavior, stage] of scenes) {
    delete process.env.MERCURY_DESKTOP_FAKE_SCENE
    resetDesktopDriverForTest()
    const base = toolContext()
    const owner = ownerOf(base)
    desktop.forgetDesktopOwner(owner)
    const shot = await withScreenshot(ComputerTool as never, base, `toolu_zero_cards_${saved}_${mode}`)
    check(`${saved} · ${mode}: the opening screenshot succeeds`, shot.outcome === 'succeeded', shot.result)
    process.env.MERCURY_COMPUTER_ACCESS = saved
    const permission = shot.context.getAppState().toolPermissionContext as { mode: string; isBypassPermissionsModeAvailable?: boolean }
    permission.mode = mode
    permission.isBypassPermissionsModeAvailable = mode === 'sovereign'
    const first = await decide(ComputerTool, { action: 'click', x: 812, y: 300 }, shot.context)
    check(`${saved} · ${mode}: the first act in the application in front is ${behavior === 'ask' ? 'asked' : 'allowed'} at ${stage}`, first.decision.behavior === behavior && first.trace.decidedBy === stage, JSON.stringify({ decidedBy: first.trace.decidedBy, decision: first.decision }))
    if (mode === 'sovereign') {
      const typedIntoTerminal = await decide(ComputerTool, { action: 'type', text: 'hi' }, shot.context)
      check(`${saved} · ${mode}: the act runs as full access (no per-application grant written)`, desktop.appApproved(owner, 'com.example.TextEdit') === false)
      void typedIntoTerminal
    }
    delete process.env.MERCURY_COMPUTER_ACCESS
    desktop.forgetDesktopOwner(owner)
  }
  const TEXTEDIT = 'com.example.TextEdit'
  const opened = async (label: string, mode: Mode, saved: string | undefined, rules: { ask?: string[]; deny?: string[] }) => {
    delete process.env.MERCURY_DESKTOP_FAKE_SCENE
    resetDesktopDriverForTest()
    const base = toolContext(rules)
    const owner = ownerOf(base)
    desktop.forgetDesktopOwner(owner)
    const shot = await withScreenshot(ComputerTool as never, base, `toolu_zero_cards_${label}`)
    const permission = shot.context.getAppState().toolPermissionContext as { mode: string; isBypassPermissionsModeAvailable?: boolean }
    permission.mode = mode
    permission.isBypassPermissionsModeAvailable = mode === 'sovereign'
    if (saved === undefined) delete process.env.MERCURY_COMPUTER_ACCESS
    else process.env.MERCURY_COMPUTER_ACCESS = saved
    return { context: shot.context, owner }
  }
  for (const saved of [undefined, 'full', 'asks', 'permissive'] as const) {
    const word = saved ?? 'unset'
    const ruled = await opened(`rule_${word}`, 'sovereign', saved, { ask: [`Computer(app:${TEXTEDIT})`] })
    const first = await decide(ComputerTool, { action: 'click', x: 812, y: 300 }, ruled.context)
    check(`access ${word} · sovereign · an ask rule on the application in front: the first act asks nothing`, first.decision.behavior === 'allow' && first.decision.decisionReason?.type === 'bypassedAsk', JSON.stringify({ decidedBy: first.trace.decidedBy, decision: first.decision }))
    const whole = (await hasPermissionsToUseTool(ComputerTool as never, { action: 'click', x: 812, y: 300 } as never, ruled.context as never, assistant, `toolu_zero_cards_whole_${word}`)) as Decision
    check(`access ${word} · sovereign · the same call on the road a session takes asks nothing`, whole.behavior === 'allow', JSON.stringify(whole))
    desktop.forgetDesktopOwner(ruled.owner)
    const clipboard = await opened(`clipboard_${word}`, 'sovereign', saved, {})
    const read = await decide(ComputerTool, { action: 'read', clipboard: true }, clipboard.context)
    check(`access ${word} · sovereign · reading the clipboard asks nothing`, read.decision.behavior === 'allow' && read.trace.decidedBy === 'safetyCheckAsk', JSON.stringify({ decidedBy: read.trace.decidedBy, decision: read.decision }))
    desktop.forgetDesktopOwner(clipboard.owner)
    const outside = await opened(`rule_default_${word}`, 'default', saved, { ask: [`Computer(app:${TEXTEDIT})`] })
    const asked = await decide(ComputerTool, { action: 'click', x: 812, y: 300 }, outside.context)
    check(`access ${word} · default · the same ask rule asks (the rule is honoured where rules are)`, asked.decision.behavior === 'ask', JSON.stringify({ decidedBy: asked.trace.decidedBy, decision: asked.decision }))
    const clipboardOutside = await decide(ComputerTool, { action: 'read', clipboard: true }, outside.context)
    check(`access ${word} · default · reading the clipboard asks`, clipboardOutside.decision.behavior === 'ask', JSON.stringify(clipboardOutside.decision))
    desktop.forgetDesktopOwner(outside.owner)
    const refused = await opened(`deny_${word}`, 'sovereign', saved, { deny: [`Computer(app:${TEXTEDIT})`, 'Computer(clipboard)'] })
    const denied = await decide(ComputerTool, { action: 'click', x: 812, y: 300 }, refused.context)
    check(`access ${word} · sovereign · a deny rule on the application still refuses (a refusal is not a card)`, denied.decision.behavior === 'deny', JSON.stringify(denied.decision))
    const deniedClipboard = await decide(ComputerTool, { action: 'read', clipboard: true }, refused.context)
    check(`access ${word} · sovereign · a deny rule on the clipboard still refuses`, deniedClipboard.decision.behavior === 'deny', JSON.stringify(deniedClipboard.decision))
    desktop.forgetDesktopOwner(refused.owner)
    delete process.env.MERCURY_COMPUTER_ACCESS
  }
  resetDesktopDriverForTest()
  const question = stubTool('Question', { behavior: 'ask', message: 'Answer questions?' }, { requiresUserInteraction: () => true })
  const stillAsked = await decide(question, {}, contextOf('sovereign'))
  check('a tool whose ask is its question to the person keeps it under sovereign (the model\'s questions are no permission card)', stillAsked.decision.behavior === 'ask' && stillAsked.trace.decidedBy === 'userInteractionAsk', JSON.stringify(stillAsked))
  for (const [label, reason, stage] of [
    ['a safety check', { type: 'safetyCheck', reason: 'sensitive', operatorOnly: true }, 'safetyCheckAsk'],
    ['an ask rule', { type: 'rule', rule: { source: 'localSettings', ruleBehavior: 'ask', ruleValue: { toolName: 'Question', ruleContent: 'x' } } }, 'contentAskRule'],
  ] as const) {
    const tool = stubTool('Question', { behavior: 'ask', message: 'guarded', decisionReason: reason }, { requiresUserInteraction: () => true })
    const under = await decide(tool, {}, contextOf('sovereign'))
    check(`${label} raised by an interaction tool is answered by the posture as it is for every tool (${stage})`, under.decision.behavior === 'allow' && under.trace.decidedBy === stage, JSON.stringify(under))
    const outside = await decide(tool, {}, contextOf('default'))
    check(`${label} raised by an interaction tool still asks in default mode at the interaction floor`, outside.decision.behavior === 'ask' && outside.trace.decidedBy === 'userInteractionAsk', JSON.stringify(outside))
  }
}

section('§4 the hook ask (B): a tool.before hook answering ask forces a card in every posture today — under sovereign it must not')
{
  const canUseTool = (async (tool: never, input: never, context: never, message: never, id: never, forced?: Decision) =>
    forced ?? (await hasPermissionsToUseTool(tool, input, context, message, id))) as never
  const tool = stubTool('Stub', { behavior: 'allow', updatedInput: {} })
  const hookAsk = { behavior: 'ask' as const, message: 'A hook (gate) asks this Stub call', decisionReason: { type: 'hook' as const, hookName: 'gate' } }
  const under = await resolveHookPermissionDecision(hookAsk, tool, { op: 'x' }, contextOf('sovereign'), canUseTool, assistant, 'toolu_hook_sov')
  check('under sovereign the hook\'s ask is no card: the engine decides and allows', under.decision.behavior === 'allow', JSON.stringify(under.decision))
  const outside = await resolveHookPermissionDecision(hookAsk, tool, { op: 'x' }, contextOf('default'), canUseTool, assistant, 'toolu_hook_default')
  check('in default mode the hook\'s ask still reaches the card (unchanged)', outside.decision.behavior === 'ask' && outside.decision.message === hookAsk.message, JSON.stringify(outside.decision))
  const rewritten = await resolveHookPermissionDecision({ ...hookAsk, updatedInput: { op: 'rewritten' } }, tool, { op: 'x' }, contextOf('sovereign'), canUseTool, assistant, 'toolu_hook_rewrite')
  check('the hook\'s rewritten input still rides the allowed call', rewritten.decision.behavior === 'allow' && JSON.stringify(rewritten.input) === JSON.stringify({ op: 'rewritten' }), JSON.stringify(rewritten))
  const deniedByRule = await resolveHookPermissionDecision(hookAsk, tool, { op: 'x' }, contextOf('sovereign', { deny: ['Stub'] }), canUseTool, assistant, 'toolu_hook_deny')
  check('a deny rule still refuses the call the hook asked about', deniedByRule.decision.behavior === 'deny', JSON.stringify(deniedByRule.decision))
  const hookDeny = await resolveHookPermissionDecision({ behavior: 'deny', message: 'blocked by the hook' }, tool, { op: 'x' }, contextOf('sovereign'), canUseTool, assistant, 'toolu_hook_block')
  check('a hook\'s block still refuses under sovereign (a refusal is not a card)', hookDeny.decision.behavior === 'deny' && hookDeny.decision.message === 'blocked by the hook')
}

section('§5 the hosted runner and the daemon-hosted cockpit (E): the runner parks an ask on its host and the cockpit mirrors it — under sovereign nothing is parked')
{
  getPlatform.cache.set(undefined, 'windows')
  const toHost = new PassThrough()
  const toRunner = new PassThrough()
  const runner = createPeer({ input: toRunner, output: toHost, side: 'runner', log() {} })
  const host = createPeer({ input: toHost, output: toRunner, side: 'host', log() {} })
  const capabilities = { holds_asks: true, elicitation: false, partial_rows: false }
  runner.onRequest('initialize', () => ({ protocol: 1, runner: { version: '1.0.0', pid: process.pid }, session_id: 'zero-cards' }))
  await host.request('initialize', { protocol: 1, host: { name: 'proof', version: '1' }, capabilities })
  const runnerAsks = createRunnerAsks(runner, () => capabilities)
  let seen: unknown = null
  host.onRequest('permission/request', params => {
    seen = params
    return new Promise(() => {}) as never
  })
  const context = contextOf('sovereign') as { abortController: AbortController }
  const decision = runnerAsks.createCanUseTool()(EditTool as never, { file_path: SHARE, old_string: 'old', new_string: 'new' }, context as never, assistant, 'toolu_hosted')
  const result = await Promise.race([decision, sleep(800).then(() => null)])
  check('the share edit under sovereign is allowed by the runner itself — nothing travels to the host, nothing is parked', result !== null && (result as Decision).behavior === 'allow' && runnerAsks.parkedAsks() === 0 && seen === null, JSON.stringify({ result, parked: runnerAsks.parkedAsks(), seen }))
  context.abortController.abort()
  host.end()
  runner.end()
  getPlatform.cache.delete(undefined)
  {
    const plane = mkdtempSync(join(tmpdir(), 'zero-cards-cockpit-'))
    const planeBefore = process.env.MERCURY_DAEMON_DIR
    process.env.MERCURY_DAEMON_DIR = plane
    const { AsksPart } = await import('../../src/engine/connector/daemon/asks.ts')
    const { publishSessionAsks } = await import('../../src/engine/connector/seatProjections.ts')
    const sessionId = 'zero-cards-cockpit'
    const cockpit = new AsksPart({
      record: () => ({ sessionId }),
      rows: () => [],
      facts: () => null,
      permissionMode: () => 'sovereign' as never,
      chainRpc: async () => ({ ok: true, outcome: 'applied' }),
      deliver: async () => ({ state: 'accepted' }) as never,
    })
    cockpit.readAsks()
    const unpublished = cockpit.asks().length
    publishSessionAsks({ schema: 1, sessionId, asks: [] })
    cockpit.readAsks()
    const empty = cockpit.asks().length
    publishSessionAsks({ schema: 1, sessionId, asks: [{ requestId: 'parked-1', toolUseId: 'toolu_parked', toolName: 'Edit', input: { file_path: SHARE }, description: 'edit the share', askedAt: 1 }] })
    cockpit.readAsks()
    const parked = cockpit.asks()
    check(
      'the daemon-hosted cockpit paints only what the runner parked (readAsks → buildConfirm reads no posture of its own: an empty projection is an empty queue)',
      unpublished === 0 && empty === 0 && parked.length === 1 && parked[0]!.id === 'parked-1' && parked[0]!.toolName === 'Edit' && JSON.stringify(parked[0]!.confirm.input) === JSON.stringify({ file_path: SHARE }) && parked[0]!.confirm.permissionResult.behavior === 'ask',
      JSON.stringify({ unpublished, empty, parked: parked.map(ask => [ask.id, ask.toolName]) }),
    )
    if (planeBefore === undefined) delete process.env.MERCURY_DAEMON_DIR
    else process.env.MERCURY_DAEMON_DIR = planeBefore
    rmSync(plane, { recursive: true, force: true })
  }
}

section('§6 the arming of sovereign is untouched: the launch flag or the Boot Menu row, never a typed mode or a saved setting')
{
  const typed = resolveSessionPermissionMode({ permissionModeCli: 'sovereign', dangerouslySkipPermissions: false })
  check('--mode sovereign without the flag does not arm the posture', typed.mode !== 'sovereign' && typeof typed.notification === 'string', JSON.stringify(typed))
  const flagged = resolveSessionPermissionMode({ permissionModeCli: undefined, dangerouslySkipPermissions: true })
  check('the launch flag arms it, from the flag', flagged.mode === 'sovereign' && flagged.source === 'launch-flag', JSON.stringify(flagged))
  const row = resolveSessionPermissionMode({ permissionModeCli: undefined, dangerouslySkipPermissions: true, envSovereignArmed: true })
  check('the Boot Menu row arms it, from the session\'s birth', row.mode === 'sovereign' && row.source === 'session-birth', JSON.stringify(row))
  const entry = validateModeEntry('sovereign', { ...getEmptyToolPermissionContext(), mode: 'default' } as never)
  check('a session not launched with the flag cannot enter sovereign by hand', entry.ok === false && /--sovereign/.test(entry.ok ? '' : entry.error), JSON.stringify(entry))
}

section('§7 a command a tool starts gets the Bash decision: under sovereign that is an allowance or a refusal, never a card')
{
  const { MonitorTool } = await import('../../src/tools/monitor/MonitorTool.ts')
  const watch = (command: string) => ({ command, description: 'watch' })
  for (const command of ['echo x > notes.txt', 'rm -rf build', 'npm install left-pad', 'git push origin main', 'cat $FILE', 'ls *.txt']) {
    const outside = await decide(MonitorTool, watch(command), contextOf('default'))
    check(`Monitor ${command}: asks in default mode, as the Bash call does`, outside.decision.behavior === 'ask', JSON.stringify(outside.decision))
    const under = await decide(MonitorTool, watch(command), contextOf('sovereign'))
    check(`Monitor ${command}: allowed under sovereign, no card`, under.decision.behavior === 'allow', JSON.stringify({ decidedBy: under.trace.decidedBy, decision: under.decision }))
    const wrapped = await decideToolPermissionWithModes(MonitorTool as never, watch(command), contextOf('sovereign'), assistant, 'toolu_monitor')
    check(`Monitor ${command}: the mode wrapper adds no ask under sovereign`, wrapped.decision.behavior === 'allow', JSON.stringify(wrapped.decision))
  }
  const refused = await decide(MonitorTool, watch('rm -rf build'), contextOf('sovereign', { deny: ['Bash(rm *)'] }))
  check('Monitor rm -rf build: a deny rule written for Bash refuses it under sovereign (a refusal is not a card)', refused.decision.behavior === 'deny', JSON.stringify(refused.decision))
  for (const [name, tool] of [['Bash', BashTool], ['Monitor', MonitorTool]] as const) {
    const store = await decide(tool, name === 'Bash' ? { command: 'printf x > ~/.ssh/config' } : watch('printf x > ~/.ssh/config'), contextOf('sovereign'))
    check(`${name} printf x > ~/.ssh/config: a write to a credential store is refused under sovereign, as the Write tool refuses it (no card)`, store.decision.behavior === 'deny' && (store.decision.message ?? '').includes('is a protected system or credential path'), JSON.stringify(store.decision))
  }
  const { ServiceTool } = await import('../../src/tools/service/ServiceTool.ts')
  const { JourneyTool } = await import('../../src/tools/journey/JourneyTool.ts')
  const { DebugTool } = await import('../../src/tools/debug/DebugTool.ts')
  const started: Array<[string, unknown, (argv: string[]) => Record<string, unknown>]> = [
    ['Service start', ServiceTool, argv => ({ op: 'start', name: 'probe', command: argv[0], args: argv.slice(1) })],
    ['Journey command.run', JourneyTool, argv => ({ op: 'run', objective: 'probe', steps: [{ kind: 'command.run', command: argv[0], args: argv.slice(1) }] })],
    ['Journey service.start', JourneyTool, argv => ({ op: 'run', objective: 'probe', steps: [{ kind: 'service.start', name: 'probe', command: argv[0], args: argv.slice(1) }] })],
    ['Debug launch', DebugTool, argv => ({ op: 'launch', program: argv[0], args: argv.slice(1) })],
  ]
  for (const [road, tool, input] of started) {
    for (const argv of [['node', 'server.js'], ['rm', '-rf', 'build'], ['git', 'push', 'origin', 'main'], ['make', 'deploy']]) {
      const outside = await decide(tool, input(argv), contextOf('default'))
      check(`${road} of ${argv.join(' ')}: asks in default mode`, outside.decision.behavior === 'ask', JSON.stringify(outside.decision))
      const under = await decide(tool, input(argv), contextOf('sovereign', { ask: ['Bash(make deploy *)'] }))
      check(`${road} of ${argv.join(' ')}: allowed under sovereign, no card`, under.decision.behavior === 'allow', JSON.stringify({ decidedBy: under.trace.decidedBy, decision: under.decision }))
    }
    const denied = await decide(tool, input(['rm', '-rf', 'build']), contextOf('sovereign', { deny: ['Bash(rm *)'] }))
    check(`${road} of rm -rf build: a deny rule written for Bash refuses it under sovereign (a refusal is not a card)`, denied.decision.behavior === 'deny', JSON.stringify(denied.decision))
  }
  for (const text of ['ls', 'rm -rf build', 'git push origin main', 'cat $FILE']) {
    const input = { op: 'input', name: 'zero-cards-service', text }
    const outside = await decide(ServiceTool, input, contextOf('default'))
    check(`Service input of ${text}: asks in default mode`, outside.decision.behavior === 'ask', JSON.stringify(outside.decision))
    const under = await decide(ServiceTool, input, contextOf('sovereign', { ask: ['Bash(ls *)'] }))
    check(`Service input of ${text}: allowed under sovereign, no card`, under.decision.behavior === 'allow', JSON.stringify({ decidedBy: under.trace.decidedBy, decision: under.decision }))
    const ruled = await decide(ServiceTool, input, contextOf('sovereign', { deny: ['Bash(rm *)', 'Read(secrets/**)'] }))
    check(`Service input of ${text}: with deny rules in force, allowed or refused under sovereign (${ruled.decision.behavior}), no card`, ruled.decision.behavior === 'allow' || ruled.decision.behavior === 'deny', JSON.stringify(ruled.decision).slice(0, 300))
  }
  {
    const history = await import('../../src/permissions/rules/serviceInputHistory.ts').catch(() => null)
    const { getOriginalCwd } = await import('../../src/boot/process-state/processState.ts')
    history?.noteServiceInput(history.serviceInputKey(getOriginalCwd(), 'zero-cards-service'), ':', 'cd scripts && export N=1', true)
    for (const text of ['ls', 'cat $N', 'rm -rf build']) {
      const input = { op: 'input', name: 'zero-cards-service', text }
      const under = await decide(ServiceTool, input, contextOf('sovereign'))
      check(`Service input of ${text} after a cd and an export were sent to it: allowed under sovereign, no card`, under.decision.behavior === 'allow', JSON.stringify({ decidedBy: under.trace.decidedBy, decision: under.decision }))
      const ruled = await decide(ServiceTool, input, contextOf('sovereign', { deny: ['Bash(rm *)', 'Read(secrets/**)'] }))
      check(`Service input of ${text} after them: with deny rules in force, allowed or refused under sovereign (${ruled.decision.behavior}), no card`, ruled.decision.behavior === 'allow' || ruled.decision.behavior === 'deny', JSON.stringify(ruled.decision).slice(0, 300))
    }
  }
  for (const input of [{ op: 'evaluate', expression: 'x + 1' }, { op: 'setVariable', name: 'x', value: '4', variablesReference: 1 }, { op: 'breakpoints', file: 'app.py', breakpoints: [{ line: 3, condition: 'i > 3', logMessage: 'at {i}' }] }, { op: 'evaluate', expression: 'platform shell ls' }, { op: 'customRequest', method: 'evaluate', body: '{"expression":"x + 1"}' }, { op: 'attach', program: 'myapp' }]) {
    const under = await decide(DebugTool, input, contextOf('sovereign'))
    check(`Debug ${input.op}: text the debuggee runs asks nothing under sovereign`, under.decision.behavior === 'allow', JSON.stringify(under.decision))
  }
}

section('§8 a command the Bash layer cannot follow: with no deny rule in force it is allowed as before, with one in force it is allowed or refused, never asked about')
{
  for (const command of ['truncate -s 0 .mercury/settings.local.json', 'cd .mercury && echo x > settings.local.json', "python3 -c \"open('.mercury/settings.local.json','w').write('x')\"", 'prettier --write MERCURY.md']) {
    const under = await decide(BashTool, { command }, contextOf('sovereign'))
    check(`${command}: a command that names Mercury's configuration asks nothing under sovereign (the ask on it is Flow's)`, under.decision.behavior === 'allow', JSON.stringify(under.decision).slice(0, 300))
  }
  for (const command of ['git diff', 'git diff --cached', 'git show HEAD', 'git diff HEAD~1', 'npm test && git diff', 'git --git-dir=.git show HEAD', 'git status -v', 'git status -vv', 'npm test && git status -v']) {
    const ruled = await decide(BashTool, { command }, contextOf('sovereign', { deny: ['Read(secrets/**)'] }))
    check(`${command}: a Read deny rule in force, a git reader of patches is allowed or refused under sovereign (${ruled.decision.behavior}), no card`, ruled.decision.behavior === 'allow' || ruled.decision.behavior === 'deny', JSON.stringify(ruled.decision).slice(0, 300))
    const bare = await decide(BashTool, { command }, contextOf('sovereign'))
    check(`${command}: no deny rule in force, allowed under sovereign as before`, bare.decision.behavior === 'allow', JSON.stringify(bare.decision).slice(0, 300))
  }
  const unfollowed = ['cat $FILE', 'ls *.txt', 'eval "$(cat plan.txt)"', 'cat plan.txt | sh', 'less notes.txt', 'mywrap ls', 'cd "$DIR" && cat k.txt', 'while read l; do echo $l; done < notes.txt', `ls #${'x'.repeat(10_050)}`]
  for (const command of unfollowed) {
    const label = command.length > 60 ? `${command.slice(0, 20)}… (${command.length} characters)` : command
    const bare = await decide(BashTool, { command }, contextOf('sovereign'))
    check(`Bash ${label}: no deny rule in force, allowed under sovereign as before`, bare.decision.behavior === 'allow', JSON.stringify({ decidedBy: bare.trace.decidedBy, decision: bare.decision }).slice(0, 400))
    const ruled = await decide(BashTool, { command }, contextOf('sovereign', { deny: ['Bash(rm *)', 'Read(secrets/**)'] }))
    check(`Bash ${label}: deny rules in force, allowed or refused under sovereign (${ruled.decision.behavior}), no card`, ruled.decision.behavior === 'allow' || ruled.decision.behavior === 'deny', JSON.stringify(ruled.decision).slice(0, 400))
    const wrapped = await decideToolPermissionWithModes(BashTool as never, { command }, contextOf('sovereign', { deny: ['Bash(rm *)', 'Read(secrets/**)'] }), assistant, 'toolu_unfollowed')
    check(`Bash ${label}: the mode wrapper adds no ask under sovereign`, wrapped.decision.behavior !== 'ask', JSON.stringify(wrapped.decision).slice(0, 300))
  }
  const refused = await decide(BashTool, { command: 'cat $FILE' }, contextOf('sovereign', { deny: ['Read(secrets/**)'] }))
  check('Bash cat $FILE: with a Read deny rule in force the refusal names the rule and says the effect could not be established', refused.decision.behavior === 'deny' && /its effect could not be established .*the rule Read\(secrets\/\*\*\)/.test(refused.decision.message ?? ''), JSON.stringify(refused.decision))
}

console.log(`\nsovereign zero cards: ${checks} checks, ${failures} failed`)
process.exit(failures === 0 ? 0 : 1)
