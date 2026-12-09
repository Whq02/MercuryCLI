#!/usr/bin/env bun
import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import React from 'react'
import { TOOL_CARD_FIXTURES } from './toolCardFixtures.ts'

;(globalThis as Record<string, unknown>).MACRO = {
  VERSION: '1.1.6',
  PACKAGE_URL: 'https://github.com/Whq02/MercuryCLI',
  NATIVE_PACKAGE_URL: 'https://github.com/Whq02/MercuryCLI/releases',
  FEEDBACK_CHANNEL: '/feedback',
  BUILD_TIME: '2026-01-01T00:00:00.000Z',
  VERSION_CHANGELOG: '',
  ISSUES_EXPLAINER: 'report the issue with /feedback',
}

const dumpHome = mkdtempSync(join(tmpdir(), 'dump-cards-home-'))
process.env.MERCURY_CONFIG_DIR = dumpHome
process.env.HOME = dumpHome
process.on('exit', () => {
  try {
    rmSync(dumpHome, { recursive: true, force: true })
  } catch {
  }
})

const { enableConfigs } = await import('../../src/platform/settings/config.js')
enableConfigs()
const { runWithCwdOverride } = await import('../../src/platform/files/cwd.js')
const { getAllBaseTools } = await import('../../src/tools/kit/toolList.js')
const { renderToAnsiString } = await import('../../src/screen/renderer/staticRender.js')
const { ThemeProvider } = await import('../../src/screen/theme/ThemeProvider.js')
const { AppStateProvider } = await import('../../src/screen/app-state/AppState.js')
const { getDefaultAppState } = await import('../../src/screen/app-state/AppStateStore.js')
const { FilesystemPermissionRequest } = await import('../../src/permissions/cards/filesystem/FilesystemPermissionRequest.js')
const { FallbackPermissionRequest } = await import('../../src/permissions/cards/FallbackPermissionRequest.js')
const { PermissionRequest } = await import('../../src/permissions/cards/PermissionRequest.js')
const { renderToolActivity } = await import('../../src/screen/tasks/renderToolActivity.js')
const { AssistantToolUseMessage } = await import('../../src/screen/messages/AssistantToolUseMessage.js')
const { UserToolSuccessMessage } = await import('../../src/screen/messages/user-tool-result/UserToolSuccessMessage.js')
const { UserToolErrorMessage } = await import('../../src/screen/messages/user-tool-result/UserToolErrorMessage.js')
const { UserToolRejectMessage } = await import('../../src/screen/messages/user-tool-result/UserToolRejectMessage.js')
const { verboseGroupView } = await import('../../src/screen/messages/collapsed-read-search/views.js')
const { getTheme } = await import('../../src/screen/theme/theme.js')

let viewMethodOfFn: ((tool: unknown, key: string) => unknown) | undefined
let viewUserFacingNameFn: ((tool: unknown, input?: unknown) => string) | undefined
let findRegisteredToolViewFn: ((name: string) => unknown) | undefined
try {
  const regPath = resolve(import.meta.dir, '../../src/screen/tool-views/registry.ts')
  const reg = await import(regPath)
  if (typeof reg.viewMethodOf === 'function') viewMethodOfFn = reg.viewMethodOf
  if (typeof reg.viewUserFacingName === 'function') viewUserFacingNameFn = reg.viewUserFacingName
  if (typeof reg.findRegisteredToolView === 'function') findRegisteredToolViewFn = reg.findRegisteredToolView
} catch {
}

const args = process.argv.slice(2)
const outIdx = args.indexOf('--out')
const outDir = outIdx >= 0 && args[outIdx + 1] ? resolve(args[outIdx + 1]!) : '/private/tmp/mw/tool-cards-dump'
const toolsIdx = args.indexOf('--tools')
const onlyTools = toolsIdx >= 0 && args[toolsIdx + 1] ? new Set(args[toolsIdx + 1]!.split(',').map(s => s.trim()).filter(Boolean)) : null

const fatalErrors: string[] = []

async function renderNode(node: unknown, cols: number): Promise<string> {
  if (node === null || node === undefined || node === false) return '<null>'
  if (typeof node === 'string' || typeof node === 'number') return `STR:${JSON.stringify(String(node))}`
  const wrapped = React.createElement(
    AppStateProvider,
    { initialState: getDefaultAppState(), children: React.createElement(ThemeProvider, { initialState: 'dark', children: node as React.ReactElement }) },
  )
  return await renderToAnsiString(wrapped, cols)
}

function resolveMember(tool: Record<string, unknown>, _view: Record<string, unknown> | undefined, key: string): unknown {
  if (key === 'userFacingName' && viewUserFacingNameFn) {
    return (input?: unknown) => viewUserFacingNameFn!(tool, input)
  }
  if (viewMethodOfFn) return viewMethodOfFn(tool, key)
  return tool[key]
}

async function dumpTool(tool: Record<string, unknown>, allTools: Array<Record<string, unknown>>): Promise<string> {
  const name = String(tool.name)
  const fix = TOOL_CARD_FIXTURES[name]
  if (!fix) {
    fatalErrors.push(`${name}: missing explicit entry in TOOL_CARD_FIXTURES`)
    return `### TOOL: ${name}\nMISSING_FIXTURE\n`
  }

  const inputSchema = tool.inputSchema as { safeParse?: (v: unknown) => { success: boolean; data?: unknown; error?: unknown } } | undefined
  const outputSchema = tool.outputSchema as { safeParse?: (v: unknown) => { success: boolean; data?: unknown; error?: unknown } } | undefined

  const parsedInputs: Array<{ label: string; value: Record<string, unknown>; allowNullUse?: boolean }> = []
  for (const inp of fix.inputs) {
    if (inputSchema?.safeParse) {
      const parsed = inputSchema.safeParse(inp.value)
      if (!parsed.success) {
        fatalErrors.push(`${name}: input fixture "${inp.label}" failed inputSchema: ${String(parsed.error).slice(0, 180)}`)
        continue
      }
      parsedInputs.push({ label: inp.label, value: parsed.data as Record<string, unknown>, allowNullUse: inp.allowNullUse })
    } else {
      parsedInputs.push(inp)
    }
  }

  const parsedOutputs: Array<{ label: string; value: unknown; allowNullResult?: boolean }> = []
  for (const out of fix.outputs) {
    if (outputSchema?.safeParse) {
      const parsed = outputSchema.safeParse(out.value)
      if (!parsed.success) {
        fatalErrors.push(`${name}: output fixture "${out.label}" failed outputSchema: ${String(parsed.error).slice(0, 180)}`)
        continue
      }
      parsedOutputs.push({ label: out.label, value: parsed.data, allowNullResult: out.allowNullResult })
    } else {
      parsedOutputs.push(out)
    }
  }

  const view = undefined
  const sections: string[] = [`### TOOL: ${name}`]

  const record = async (label: string, fn: () => unknown, renderCols?: number[], forbidNull = false) => {
    let value: unknown
    try {
      value = fn()
    } catch (err) {
      const msg = `${name}.${label} THREW: ${err instanceof Error ? err.message : String(err)}`
      fatalErrors.push(msg)
      sections.push(`== ${label} ==\n${msg}`)
      return
    }
    if (!renderCols) {
      sections.push(`== ${label} ==\n${JSON.stringify(value)}`)
      return
    }
    for (const cols of renderCols) {
      try {
        const text = await renderNode(value, cols)
        if (forbidNull && text === '<null>') {
          fatalErrors.push(`${name}.${label} [cols=${cols}] unexpectedly rendered <null>`)
        }
        if (text.includes('a part of this view could not be rendered')) {
          fatalErrors.push(`${name}.${label} [cols=${cols}] hit RowErrorBoundary`)
        }
        sections.push(`== ${label} [cols=${cols}] ==\n${text}`)
      } catch (err) {
        const msg = `${name}.${label} [cols=${cols}] RENDER_THREW: ${err instanceof Error ? err.message : String(err)}`
        fatalErrors.push(msg)
        sections.push(`== ${label} [cols=${cols}] ==\n${msg}`)
      }
    }
  }

  const ufn = resolveMember(tool, view, 'userFacingName') as ((input?: unknown) => string) | undefined
  if (typeof ufn === 'function') {
    for (const inp of parsedInputs) await record(`userFacingName(${inp.label})`, () => ufn(inp.value))
    await record('userFacingName(undefined)', () => ufn(undefined))
  }

  const bgColor = resolveMember(tool, view, 'userFacingNameBackgroundColor') as ((input?: unknown) => string | undefined) | undefined
  if (typeof bgColor === 'function') {
    for (const inp of parsedInputs) await record(`userFacingNameBackgroundColor(${inp.label})`, () => bgColor(inp.value))
  }

  const sum = resolveMember(tool, view, 'getToolUseSummary') as ((input?: unknown) => string | null) | undefined
  if (typeof sum === 'function') {
    for (const inp of parsedInputs) await record(`getToolUseSummary(${inp.label})`, () => sum(inp.value))
    await record('getToolUseSummary(undefined)', () => sum(undefined))
  }

  const act = resolveMember(tool, view, 'getActivityDescription') as ((input?: unknown) => string | null) | undefined
  if (typeof act === 'function') {
    for (const inp of parsedInputs) await record(`getActivityDescription(${inp.label})`, () => act(inp.value))
  }

  const trunc = resolveMember(tool, view, 'isResultTruncated') as ((out?: unknown) => boolean) | undefined
  if (typeof trunc === 'function') {
    for (const out of parsedOutputs) await record(`isResultTruncated(${out.label})`, () => trunc(out.value))
  }

  const head = resolveMember(tool, view, 'settledToolUseHead') as ((inp?: unknown, out?: unknown) => unknown) | undefined
  if (typeof head === 'function' && parsedInputs[0]) {
    for (const out of parsedOutputs) await record(`settledToolUseHead(${out.label})`, () => head(parsedInputs[0]!.value, out.value))
  }

  const rUse = resolveMember(tool, view, 'renderToolUseMessage') as ((inp?: unknown, opts?: unknown) => unknown) | undefined
  if (typeof rUse === 'function') {
    for (const inp of parsedInputs) {
      await record(`renderToolUseMessage(${inp.label},collapsed)`, () => rUse(inp.value, { verbose: false, theme: 'dark', commands: [] }), [120, 44], !inp.allowNullUse)
      await record(`renderToolUseMessage(${inp.label},expanded)`, () => rUse(inp.value, { verbose: true, theme: 'dark', commands: [] }), [120, 44], !inp.allowNullUse)
    }
  }

  const rTag = resolveMember(tool, view, 'renderToolUseTag') as ((inp?: unknown, opts?: unknown) => unknown) | undefined
  if (typeof rTag === 'function' && parsedInputs[0]) {
    await record('renderToolUseTag(collapsed)', () => rTag(parsedInputs[0]!.value, { verbose: false }), [120])
    await record('renderToolUseTag(expanded)', () => rTag(parsedInputs[0]!.value, { verbose: true }), [120])
  }

  const firstProg = fix.progress?.[0]?.items ?? []
  const rRes = resolveMember(tool, view, 'renderToolResultMessage') as ((out?: unknown, prog?: unknown, opts?: unknown) => unknown) | undefined
  if (typeof rRes === 'function') {
    for (const out of parsedOutputs) {
      const inp = parsedInputs[0]?.value
      await record(`renderToolResultMessage(${out.label},collapsed)`, () => rRes(out.value, firstProg, { verbose: false, isTranscriptMode: false, theme: 'dark', tools: allTools, input: inp, width: 120 }), [120, 44], !out.allowNullResult)
      await record(`renderToolResultMessage(${out.label},transcript)`, () => rRes(out.value, firstProg, { verbose: false, isTranscriptMode: true, theme: 'dark', tools: allTools, input: inp, width: 120 }), [120], !out.allowNullResult)
      await record(`renderToolResultMessage(${out.label},expanded)`, () => rRes(out.value, firstProg, { verbose: true, isTranscriptMode: true, theme: 'dark', tools: allTools, input: inp, width: 120 }), [120, 44], !out.allowNullResult)
    }
  }

  const rErr = resolveMember(tool, view, 'renderToolUseErrorMessage') as ((err?: unknown, opts?: unknown) => unknown) | undefined
  if (typeof rErr === 'function') {
    for (const err of fix.errors) {
      await record(`renderToolUseErrorMessage(${err.label},collapsed)`, () => rErr(err.value, { verbose: false, progressMessagesForMessage: firstProg, tools: allTools }), [120, 44])
      await record(`renderToolUseErrorMessage(${err.label},expanded)`, () => rErr(err.value, { verbose: true, progressMessagesForMessage: firstProg, tools: allTools }), [120, 44])
    }
  }

  const rRej = resolveMember(tool, view, 'renderToolUseRejectedMessage') as ((inp?: unknown, opts?: unknown) => unknown) | undefined
  if (typeof rRej === 'function' && parsedInputs[0]) {
    for (const cols of [120, 44]) {
      await record(`renderToolUseRejectedMessage(default,cols=${cols})`, () => rRej(parsedInputs[0]!.value, { columns: cols, width: cols, verbose: false, progressMessagesForMessage: firstProg, tools: allTools, style: 'condensed' }), [cols])
    }
  }

  const rProg = resolveMember(tool, view, 'renderToolUseProgressMessage') as ((prog?: unknown, opts?: unknown) => unknown) | undefined
  if (typeof rProg === 'function') {
    await record('renderToolUseProgressMessage(empty)', () => rProg([], { verbose: false, tools: allTools, terminalSize: { columns: 120, rows: 40 } }), [120])
    for (const prog of fix.progress ?? []) {
      await record(`renderToolUseProgressMessage(${prog.label},collapsed)`, () => rProg(prog.items, { verbose: false, tools: allTools, terminalSize: { columns: 120, rows: 40 } }), [120])
      await record(`renderToolUseProgressMessage(${prog.label},expanded)`, () => rProg(prog.items, { verbose: true, tools: allTools, terminalSize: { columns: 120, rows: 40 } }), [120])
    }
  }

  const rQueue = resolveMember(tool, view, 'renderToolUseQueuedMessage') as ((inp?: unknown, opts?: unknown) => unknown) | undefined
  if (typeof rQueue === 'function' && parsedInputs[0]) {
    await record('renderToolUseQueuedMessage(default)', () => rQueue(parsedInputs[0]!.value, { verbose: false }), [120])
  }

  const rGroup = resolveMember(tool, view, 'renderGroupedToolUse') as ((items?: unknown, opts?: unknown) => unknown) | undefined
  if (typeof rGroup === 'function' && parsedInputs[0]) {
    const secondInp = parsedInputs[1]?.value ?? parsedInputs[0]!.value
    const groupItems = [
      { toolUse: { id: 'u1', name, input: parsedInputs[0]!.value }, isResolved: true, isErrored: false, isDenied: false, isInProgress: false, progressMessages: firstProg, rawResult: parsedOutputs[0]?.value },
      { toolUse: { id: 'u2', name, input: secondInp }, isResolved: false, isErrored: false, isDenied: false, isInProgress: true, progressMessages: firstProg, rawResult: undefined },
    ]
    await record('renderGroupedToolUse(collapsed)', () => rGroup(groupItems, { tools: allTools, verbose: false, isTranscriptMode: false, shouldAnimate: false }), [120, 44])
    await record('renderGroupedToolUse(expanded)', () => rGroup(groupItems, { tools: allTools, verbose: true, isTranscriptMode: true, shouldAnimate: false }), [120, 44])
  }

  const rComp = resolveMember(tool, view, 'renderCompactSummary') as ((...args: unknown[]) => unknown) | undefined
  if (typeof rComp === 'function' && parsedInputs[0]) {
    await record('renderCompactSummary(default)', () => rComp(parsedInputs[0]!.value, parsedOutputs[0]?.value), [120])
  }

  return sections.join('\n\n') + '\n'
}

async function dumpScreenWrappers(allTools: Array<Record<string, unknown>>): Promise<string> {
  const byName = new Map(allTools.map(t => [String(t.name), t]))
  const sections: string[] = ['### SCREEN WRAPPERS & PERMISSION CARDS']
  const fakeContext = {
    options: { tools: allTools, verbose: false, commands: [] },
    getAppState: () => getDefaultAppState(),
    setAppState: () => {},
  }
  const makeConfirm = (tool: Record<string, unknown>, input: Record<string, unknown>, id: string) => ({
    tool,
    input,
    toolUseID: id,
    description: `${String(tool.name)} permission check`,
    assistantMessage: { type: 'assistant', uuid: `a-${id}`, message: { id: `m-${id}`, role: 'assistant', content: [{ type: 'tool_use', id, name: String(tool.name), input }] } },
    permissionResult: { behavior: 'ask', message: 'Allow this tool?' },
    onAllow: () => {},
    onReject: () => {},
  })

  const emptyLookups = {
    resolvedToolUseIDs: new Set<string>(['tu-grep-1', 'tu-glob-1']),
    erroredToolUseIDs: new Set<string>(),
    deniedToolUseIDs: new Set<string>(),
    toolUseByToolUseID: new Map<string, { id: string; name: string; input: Record<string, unknown> }>([
      ['tu-grep-1', { id: 'tu-grep-1', name: 'Grep', input: { pattern: 'findToolView', path: '/workspace/demo-repo/src' } }],
      ['tu-glob-1', { id: 'tu-glob-1', name: 'Glob', input: { pattern: 'src/**/*.tsx', path: '/workspace/demo-repo/src' } }],
    ]),
    toolResultByToolUseID: new Map<string, unknown>([
      ['tu-grep-1', { type: 'user', uuid: 'r-grep-1', toolUseResult: { mode: 'files_with_matches', numFiles: 2, filenames: ['src/a.tsx', 'src/b.tsx'] }, message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'tu-grep-1', content: 'src/a.tsx\nsrc/b.tsx' }] } }],
      ['tu-glob-1', { type: 'user', uuid: 'r-glob-1', toolUseResult: { durationMs: 12, numFiles: 2, filenames: ['src/a.tsx', 'src/b.tsx'], truncated: false }, message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'tu-glob-1', content: 'src/a.tsx\nsrc/b.tsx' }] } }],
    ]),
    progressMessagesByToolUseID: new Map(),
    inProgressHookCounts: new Map(),
    resolvedHookCounts: new Map(),
  }

  const cases: Array<[string, () => React.ReactNode, number[]]> = []

  const grepTool = byName.get('Grep')!
  const globTool = byName.get('Glob')!
  const readTool = byName.get('Read')!
  const bashTool = byName.get('Bash')!

  cases.push(
    ['FilesystemPermissionRequest(Grep)', () => React.createElement(FilesystemPermissionRequest as any, { toolUseConfirm: makeConfirm(grepTool, { pattern: 'API_KEY', path: '/tmp/.env' }, 'p-grep'), toolUseContext: fakeContext, onDone: () => {}, onReject: () => {}, verbose: false }), [120, 44]],
    ['FilesystemPermissionRequest(Glob)', () => React.createElement(FilesystemPermissionRequest as any, { toolUseConfirm: makeConfirm(globTool, { pattern: '**/*.env', path: '/tmp/secret' }, 'p-glob'), toolUseContext: fakeContext, onDone: () => {}, onReject: () => {}, verbose: false }), [120, 44]],
    ['PermissionRequest(Grep)', () => React.createElement(PermissionRequest as any, { toolUseConfirm: makeConfirm(grepTool, { pattern: 'API_KEY', path: '/tmp/.env' }, 'pr-grep'), toolUseContext: fakeContext, onDone: () => {}, onReject: () => {}, verbose: false }), [120]],
    ['PermissionRequest(Glob)', () => React.createElement(PermissionRequest as any, { toolUseConfirm: makeConfirm(globTool, { pattern: '**/*.env', path: '/tmp/secret' }, 'pr-glob'), toolUseContext: fakeContext, onDone: () => {}, onReject: () => {}, verbose: false }), [120]],
    ['FallbackPermissionRequest(Grep)', () => React.createElement(FallbackPermissionRequest as any, { toolUseConfirm: makeConfirm(grepTool, { pattern: 'API_KEY', path: '/tmp/.env' }, 'fb-grep'), toolUseContext: fakeContext, onDone: () => {}, onReject: () => {}, verbose: false }), [120]],
    ['FallbackPermissionRequest(Glob)', () => React.createElement(FallbackPermissionRequest as any, { toolUseConfirm: makeConfirm(globTool, { pattern: '**/*.env' }, 'fb-glob'), toolUseContext: fakeContext, onDone: () => {}, onReject: () => {}, verbose: false }), [120]],
    ['AssistantToolUseMessage(Grep)', () => React.createElement(AssistantToolUseMessage as any, { param: { type: 'tool_use', id: 'tu-grep-1', name: 'Grep', input: { pattern: 'findToolView', path: '/workspace/demo-repo/src' } }, tools: allTools, lookups: emptyLookups, inProgressToolUseIDs: new Set(), verbose: false, isTranscriptMode: false, inProgressToolCallCount: 0 }), [120, 44]],
    ['AssistantToolUseMessage(Glob)', () => React.createElement(AssistantToolUseMessage as any, { param: { type: 'tool_use', id: 'tu-glob-1', name: 'Glob', input: { pattern: 'src/**/*.tsx', path: '/workspace/demo-repo/src' } }, tools: allTools, lookups: emptyLookups, inProgressToolUseIDs: new Set(), verbose: false, isTranscriptMode: false, inProgressToolCallCount: 0 }), [120, 44]],
    ['UserToolSuccessMessage(Grep,expanded)', () => React.createElement(UserToolSuccessMessage as any, { message: emptyLookups.toolResultByToolUseID.get('tu-grep-1'), toolUseID: 'tu-grep-1', tool: grepTool, tools: allTools, lookups: emptyLookups, progressMessagesForMessage: [], verbose: true, isTranscriptMode: true, width: 120 }), [120]],
    ['UserToolSuccessMessage(Glob,expanded)', () => React.createElement(UserToolSuccessMessage as any, { message: emptyLookups.toolResultByToolUseID.get('tu-glob-1'), toolUseID: 'tu-glob-1', tool: globTool, tools: allTools, lookups: emptyLookups, progressMessagesForMessage: [], verbose: true, isTranscriptMode: true, width: 120 }), [120]],
    ['UserToolErrorMessage(Grep)', () => React.createElement(UserToolErrorMessage as any, { param: { type: 'tool_result', tool_use_id: 'tu-grep-1', is_error: true, content: '<tool_use_error>Path does not exist: missing</tool_use_error>' }, tool: grepTool, tools: allTools, progressMessagesForMessage: [], verbose: false }), [120]],
    ['UserToolRejectMessage(Grep)', () => React.createElement(UserToolRejectMessage as any, { input: { pattern: 'API_KEY', path: '/tmp/.env' }, tool: grepTool, tools: allTools, lookups: emptyLookups, progressMessagesForMessage: [], verbose: false }), [120]],
    ['renderToolActivity(Grep)', () => renderToolActivity({ toolName: 'Grep', input: { pattern: 'findToolView', path: '/workspace/demo-repo/src' } } as any, allTools as any, getTheme('dark')), [120]],
    ['renderToolActivity(Glob)', () => renderToolActivity({ toolName: 'Glob', input: { pattern: 'src/**/*.tsx' } } as any, allTools as any, getTheme('dark')), [120]],
    ['renderToolActivity(Read)', () => renderToolActivity({ toolName: 'Read', input: { file_path: '/workspace/demo-repo/src/index.ts' } } as any, allTools as any, getTheme('dark')), [120]],
    ['renderToolActivity(Bash)', () => renderToolActivity({ toolName: 'Bash', input: { command: 'echo hi' } } as any, allTools as any, getTheme('dark')), [120]],
    ['verboseGroupView(Grep+Glob+Read)', () => verboseGroupView({
      message: {
        type: 'collapsed_read_search_group',
        uuid: 'cg-1',
        messages: [
          { type: 'assistant', uuid: 'a1', message: { content: [{ type: 'tool_use', id: 'tu-grep-1', name: 'Grep', input: { pattern: 'findToolView', path: '/workspace/demo-repo/src' } }] } },
          { type: 'assistant', uuid: 'a2', message: { content: [{ type: 'tool_use', id: 'tu-glob-1', name: 'Glob', input: { pattern: 'src/**/*.tsx', path: '/workspace/demo-repo/src' } }] } },
          { type: 'assistant', uuid: 'a3', message: { content: [{ type: 'tool_use', id: 'tu-read-1', name: 'Read', input: { file_path: '/workspace/demo-repo/src/index.ts' } }] } },
        ],
      } as any,
      tools: allTools as any,
      lookups: emptyLookups as any,
      verbose: true,
      shellId: null,
      selectedBg: undefined,
      memberResultText: () => '',
    }), [120]],
  )

  const crewmateTool = byName.get('Crewmate')
  if (crewmateTool && typeof crewmateTool.renderGroupedToolUse === 'function') {
    const mkProgress = (toolName: string, input: Record<string, unknown>) => ({
      data: {
        type: 'agent_progress',
        agentId: `a-${toolName}`,
        prompt: 'Check codebase',
        message: {
          type: 'assistant',
          uuid: `ap-${toolName}`,
          message: {
            id: `am-${toolName}`,
            role: 'assistant',
            type: 'message',
            model: 'claude-opus-5-5',
            content: [{ type: 'tool_use', id: `atu-${toolName}`, name: toolName, input }],
            stop_reason: null,
            stop_sequence: null,
            usage: { input_tokens: 10, output_tokens: 5 },
          },
        },
        normalizedMessages: [],
      },
    })
    const items = [
      { toolUse: { id: 'cm-1', name: 'Crewmate', input: { description: 'Search code', prompt: 'find refs' } }, isResolved: false, isErrored: false, isDenied: false, isInProgress: true, progressMessages: [mkProgress('Grep', { pattern: 'findToolView' })], rawResult: undefined },
      { toolUse: { id: 'cm-2', name: 'Crewmate', input: { description: 'Glob files', prompt: 'list files' } }, isResolved: false, isErrored: false, isDenied: false, isInProgress: true, progressMessages: [mkProgress('Glob', { pattern: 'src/**/*.tsx' })], rawResult: undefined },
    ]
    cases.push([
      'Crewmate.renderGroupedToolUse(Grep+Glob)',
      () => (crewmateTool.renderGroupedToolUse as (...a: unknown[]) => React.ReactNode)(items, { tools: allTools, shouldAnimate: false }),
      [120],
    ])
  }

  for (const [label, fn, colsList] of cases) {
    for (const cols of colsList) {
      try {
        const text = await renderNode(fn(), cols)
        if (text === '<null>') fatalErrors.push(`wrapper ${label} [cols=${cols}] rendered <null>`)
        if (text.includes('a part of this view could not be rendered')) {
          fatalErrors.push(`wrapper ${label} [cols=${cols}] hit RowErrorBoundary`)
        }
        sections.push(`== ${label} [cols=${cols}] ==\n${text}`)
      } catch (err) {
        const msg = `wrapper ${label} [cols=${cols}] THREW: ${err instanceof Error ? err.message : String(err)}`
        fatalErrors.push(msg)
        sections.push(`== ${label} [cols=${cols}] ==\n${msg}`)
      }
    }
  }
  return sections.join('\n\n') + '\n'
}

rmSync(outDir, { recursive: true, force: true })
mkdirSync(outDir, { recursive: true })

const allTools = getAllBaseTools() as unknown as Array<Record<string, unknown>>
const selected = onlyTools ? allTools.filter(t => onlyTools.has(String(t.name))) : allTools
const hashes: Record<string, { bytes: number; sha256: string; source: string }> = {}

await runWithCwdOverride('/workspace/demo-repo', async () => {
  for (const tool of selected) {
    const name = String(tool.name)
    const text = await dumpTool(tool, allTools)
    writeFileSync(join(outDir, `${name}.txt`), text)
    hashes[name] = {
      bytes: Buffer.byteLength(text),
      sha256: createHash('sha256').update(text).digest('hex'),
      source: findRegisteredToolViewFn?.(name) ? 'registry' : 'tool',
    }
  }
  if (!onlyTools) {
    const wrappers = await dumpScreenWrappers(allTools)
    writeFileSync(join(outDir, '_wrappers.txt'), wrappers)
    hashes['_wrappers'] = {
      bytes: Buffer.byteLength(wrappers),
      sha256: createHash('sha256').update(wrappers).digest('hex'),
      source: 'wrappers',
    }
  }
})

writeFileSync(join(outDir, '_summary.json'), JSON.stringify({ toolCount: selected.length, errorCount: fatalErrors.length, tools: hashes }, null, 2) + '\n')
console.log(`DUMPED ${selected.length} tool(s) + wrappers to ${outDir} (total ${Object.values(hashes).reduce((a, b) => a + b.bytes, 0).toLocaleString()} B, errors=${fatalErrors.length})`)
if (fatalErrors.length > 0) {
  console.error('DUMP ERRORS:\n  ' + fatalErrors.slice(0, 25).join('\n  '))
  process.exit(1)
}
process.exit(0)
