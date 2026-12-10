#!/usr/bin/env bun
import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import React from 'react'
import { STD_REJECTED_WITH_REASON, TOOL_CARD_FIXTURES } from './toolCardFixtures.ts'

;(globalThis as Record<string, unknown>).MACRO = {
  VERSION: '1.1.6',
  PACKAGE_URL: 'https://github.com/Whq02/MercuryCLI',
  NATIVE_PACKAGE_URL: 'https://github.com/Whq02/MercuryCLI/releases',
  FEEDBACK_CHANNEL: '/feedback',
  BUILD_TIME: '2026-01-01T00:00:00.000Z',
  VERSION_CHANGELOG: '',
  ISSUES_EXPLAINER: 'report the issue with /feedback',
}

const SCRIPT_DIR = dirname(fileURLToPath(import.meta.url))

export type DumpRunResult = {
  toolCount: number
  errorCount: number
  fatalErrors: string[]
  hashes: Record<string, { bytes: number; sha256: string; source: string }>
}

export async function runToolCardDump(options: {
  outDir: string
  onlyTools?: Set<string> | null
  declaredAll?: boolean
}): Promise<DumpRunResult> {
  const dumpRoot = mkdtempSync(join(tmpdir(), 'dump-cards-root-'))
  const dumpHome = join(dumpRoot, 'home')
  mkdirSync(dumpHome, { recursive: true })
  const prevConfigDir = process.env.MERCURY_CONFIG_DIR
  const prevHome = process.env.HOME
  process.env.MERCURY_CONFIG_DIR = dumpHome
  process.env.HOME = dumpHome

  const fatalErrors: string[] = []
  try {
    const { enableConfigs } = await import('../../src/platform/settings/config.js')
    enableConfigs()
    try {
      const { registerBootDoors } = await import('../../src/boot/doors/registerDoors.js')
      registerBootDoors()
    } catch {
    }
    const { runWithCwdOverride } = await import('../../src/platform/files/cwd.js')
    const toolListMod = await import('../../src/tools/kit/toolList.js')
    const { parseForSecurity } = await import('../../src/permissions/rules/decision/commandAnalysis.js')
    const { isSedInPlaceEdit } = await import('../../src/tools/shell/sedEditParser.js')
    const staticRenderMod = await import('../../src/screen/renderer/staticRender.js')
    const renderStatic =
      typeof (staticRenderMod as Record<string, unknown>).renderToAnsiStringSettled === 'function'
        ? (staticRenderMod as { renderToAnsiStringSettled: (node: React.ReactNode, cols?: number, rows?: number) => Promise<string> }).renderToAnsiStringSettled
        : (node: React.ReactNode, cols?: number) => staticRenderMod.renderToAnsiString(node, cols)
    const { getCliHighlightPromise } = await import('../../src/screen/highlighted-code/cliHighlight.js')
    await getCliHighlightPromise()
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
    const { MessageResponse } = await import('../../src/tools/kit/MessageResponse.js')
    const { FileEditToolUseRejectedMessage } = await import('../../src/screen/tool-views/kit/FileEditToolUseRejectedMessage.js')
    const { EditDiff } = await import('../../src/screen/tool-views/kit/EditDiff.js')
    const { setIsInteractive, getIsInteractive } = await import('../../src/boot/process-state/processState.js')
    const { setFocusedSessionConnector, releaseFocusedSessionConnector } = await import('../../src/engine/connector/focusedConnector.js')
    const { noSessionConnector } = await import('../../src/engine/connector/noSessionConnector.js')
    const { getTaskOutputDir } = await import('../../src/engine/task-framework/diskOutput.js')
    const { findToolForRender } = await import('../../src/tools/mcp/absentToolShim.js')
    const { MCPTool } = await import('../../src/tools/mcp/MCPTool.js')
    const { getTheme } = await import('../../src/screen/theme/theme.js')
    const baseConnector = noSessionConnector()
    const fixedWorkspace = { ...baseConnector.workspace(), cwd: '/workspace/demo-repo', originalCwd: '/workspace/demo-repo' }
    const fixedConnector = new Proxy(baseConnector, {
      get(target, prop) {
        if (prop === 'workspace') return () => fixedWorkspace
        const value = Reflect.get(target, prop, target)
        return typeof value === 'function' ? value.bind(target) : value
      },
    })
    setFocusedSessionConnector(fixedConnector)
    let viewMethodOfFn: ((tool: unknown, key: string) => unknown) | undefined
    let viewUserFacingNameFn: ((tool: unknown, input?: unknown) => string) | undefined
    let findRegisteredToolViewFn: ((name: string) => unknown) | undefined
    try {
      const regPath = resolve(SCRIPT_DIR, '../../src/screen/tool-views/registry.ts')
      const reg = await import(regPath)
      if (typeof reg.viewMethodOf === 'function') viewMethodOfFn = reg.viewMethodOf
      if (typeof reg.viewUserFacingName === 'function') viewUserFacingNameFn = reg.viewUserFacingName
      if (typeof reg.findRegisteredToolView === 'function') findRegisteredToolViewFn = reg.findRegisteredToolView
    } catch {
    }

    const bashSedFixture = TOOL_CARD_FIXTURES.Bash?.inputs.find(i => i.label === 'sed-inplace')
    const sedCmd = typeof bashSedFixture?.value.command === 'string' ? bashSedFixture.value.command : ''
    if (!sedCmd) {
      fatalErrors.push('Bash sed-inplace fixture missing')
    } else {
      await parseForSecurity(sedCmd)
      if (!isSedInPlaceEdit(sedCmd)) {
        fatalErrors.push(`Bash sed-inplace fixture ("${sedCmd}") is not recognized by isSedInPlaceEdit()`)
      }
    }

    async function renderNode(node: unknown, cols: number, rows?: number): Promise<string> {
      if (node === null || node === undefined || node === false) return '<null>'
      if (typeof node === 'string' || typeof node === 'number') return `STR:${JSON.stringify(String(node))}`
      const wrapped = React.createElement(
        AppStateProvider,
        { initialState: getDefaultAppState(), children: React.createElement(ThemeProvider, { initialState: 'dark', children: node as React.ReactElement }) },
      )
      const repoCwd = process.cwd()
      const repoCwdRel = repoCwd.replace(/^\/+/, '')
      return (await renderStatic(wrapped, cols, rows))
        .split(dumpHome)
        .join('<DUMP_HOME>')
        .split(dumpRoot)
        .join('<DUMP_ROOT>')
        .split(repoCwd)
        .join('<REPO_CWD>')
        .split(repoCwdRel)
        .join('<REPO_CWD_REL>')
    }

    function resolveMember(tool: Record<string, unknown>, key: string): unknown {
      if (key === 'userFacingName' && viewUserFacingNameFn) {
        return (input?: unknown) => viewUserFacingNameFn!(tool, input)
      }
      if (viewMethodOfFn) return viewMethodOfFn(tool, key) ?? tool[key]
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

      const sections: string[] = [`### TOOL: ${name}`]

      const record = async (
        label: string,
        fn: () => unknown,
        renderCols?: number[],
        nullPolicy: 'forbid' | 'expect' | 'any' = 'any',
      ) => {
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
            if (nullPolicy === 'forbid' && text === '<null>') {
              fatalErrors.push(`${name}.${label} [cols=${cols}] unexpectedly rendered <null>`)
            }
            if (nullPolicy === 'expect' && text !== '<null>') {
              fatalErrors.push(`${name}.${label} [cols=${cols}] marked allowNull* but rendered non-null output`)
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

      const ufn = resolveMember(tool, 'userFacingName') as ((input?: unknown) => string) | undefined
      if (typeof ufn === 'function') {
        for (const inp of parsedInputs) await record(`userFacingName(${inp.label})`, () => ufn(inp.value))
        await record('userFacingName(undefined)', () => ufn(undefined))
      }

      const bgColor = resolveMember(tool, 'userFacingNameBackgroundColor') as ((input?: unknown) => string | undefined) | undefined
      if (typeof bgColor === 'function') {
        for (const inp of parsedInputs) await record(`userFacingNameBackgroundColor(${inp.label})`, () => bgColor(inp.value))
      }

      const sum = resolveMember(tool, 'getToolUseSummary') as ((input?: unknown) => string | null) | undefined
      if (typeof sum === 'function') {
        for (const inp of parsedInputs) await record(`getToolUseSummary(${inp.label})`, () => sum(inp.value))
        await record('getToolUseSummary(undefined)', () => sum(undefined))
      }

      const act = resolveMember(tool, 'getActivityDescription') as ((input?: unknown) => string | null) | undefined
      if (typeof act === 'function') {
        for (const inp of parsedInputs) await record(`getActivityDescription(${inp.label})`, () => act(inp.value))
      }

      const trunc = resolveMember(tool, 'isResultTruncated') as ((out?: unknown) => boolean) | undefined
      if (typeof trunc === 'function') {
        for (const out of parsedOutputs) await record(`isResultTruncated(${out.label})`, () => trunc(out.value))
      }

      const head = resolveMember(tool, 'settledToolUseHead') as ((inp?: unknown, out?: unknown) => unknown) | undefined
      if (typeof head === 'function') {
        for (const inp of parsedInputs) {
          for (const out of parsedOutputs) {
            await record(`settledToolUseHead(${inp.label},${out.label})`, () => head(inp.value, out.value))
          }
        }
      }

      const rUse = resolveMember(tool, 'renderToolUseMessage') as ((inp?: unknown, opts?: unknown) => unknown) | undefined
      if (typeof rUse === 'function') {
        for (const inp of parsedInputs) {
          const policy = inp.allowNullUse ? 'expect' : 'forbid'
          await record(`renderToolUseMessage(${inp.label},collapsed)`, () => rUse(inp.value, { verbose: false, theme: 'dark', commands: [] }), [120, 44], policy)
          await record(`renderToolUseMessage(${inp.label},expanded)`, () => rUse(inp.value, { verbose: true, theme: 'dark', commands: [] }), [120, 44], policy)
        }
      }

      const rTag = resolveMember(tool, 'renderToolUseTag') as ((inp?: unknown, opts?: unknown) => unknown) | undefined
      if (typeof rTag === 'function') {
        for (const inp of parsedInputs) {
          await record(`renderToolUseTag(${inp.label},collapsed)`, () => rTag(inp.value, { verbose: false }), [120])
          await record(`renderToolUseTag(${inp.label},expanded)`, () => rTag(inp.value, { verbose: true }), [120])
        }
      }

      const firstProg = fix.progress?.[0]?.items ?? []
      const rRes = resolveMember(tool, 'renderToolResultMessage') as ((out?: unknown, prog?: unknown, opts?: unknown) => unknown) | undefined
      if (typeof rRes === 'function') {
        for (const out of parsedOutputs) {
          const inp = parsedInputs[0]?.value
          const policy = out.allowNullResult ? 'expect' : 'forbid'
          await record(`renderToolResultMessage(${out.label},collapsed)`, () => rRes(out.value, firstProg, { verbose: false, isTranscriptMode: false, theme: 'dark', tools: allTools, input: inp, width: 120 }), [120, 44], policy)
          await record(`renderToolResultMessage(${out.label},transcript)`, () => rRes(out.value, firstProg, { verbose: false, isTranscriptMode: true, theme: 'dark', tools: allTools, input: inp, width: 120 }), [120], policy)
          await record(`renderToolResultMessage(${out.label},expanded)`, () => rRes(out.value, firstProg, { verbose: true, isTranscriptMode: true, theme: 'dark', tools: allTools, input: inp, width: 120 }), [120, 44], policy)
        }
      }

      const rErr = resolveMember(tool, 'renderToolUseErrorMessage') as ((err?: unknown, opts?: unknown) => unknown) | undefined
      if (typeof rErr === 'function') {
        const progVariants: Array<[string, unknown[]]> = firstProg.length > 0 ? [['empty-prog', []], ['with-prog', firstProg]] : [['empty-prog', []]]
        for (const [pLabel, pItems] of progVariants) {
          for (const err of fix.errors) {
            await record(`renderToolUseErrorMessage(${err.label},${pLabel},collapsed)`, () => rErr(err.value, { verbose: false, progressMessagesForMessage: pItems, tools: allTools }), [120, 44])
            await record(`renderToolUseErrorMessage(${err.label},${pLabel},expanded)`, () => rErr(err.value, { verbose: true, progressMessagesForMessage: pItems, tools: allTools }), [120, 44])
          }
        }
      }

      const rRej = resolveMember(tool, 'renderToolUseRejectedMessage') as ((inp?: unknown, opts?: unknown) => unknown) | undefined
      if (typeof rRej === 'function') {
        const progVariants: Array<[string, unknown[]]> = firstProg.length > 0 ? [['empty-prog', []], ['with-prog', firstProg]] : [['empty-prog', []]]
        for (const inp of parsedInputs) {
          for (const [pLabel, pItems] of progVariants) {
            for (const cols of [120, 44]) {
              await record(`renderToolUseRejectedMessage(${inp.label},${pLabel},cols=${cols})`, () => rRej(inp.value, { columns: cols, width: cols, verbose: false, progressMessagesForMessage: pItems, tools: allTools, style: 'condensed' }), [cols])
            }
          }
        }
      }

      const rProg = resolveMember(tool, 'renderToolUseProgressMessage') as ((prog?: unknown, opts?: unknown) => unknown) | undefined
      if (typeof rProg === 'function') {
        await record('renderToolUseProgressMessage(empty)', () => rProg([], { verbose: false, tools: allTools, terminalSize: { columns: 120, rows: 40 } }), [120])
        for (const prog of fix.progress ?? []) {
          await record(`renderToolUseProgressMessage(${prog.label},collapsed)`, () => rProg(prog.items, { verbose: false, tools: allTools, terminalSize: { columns: 120, rows: 40 } }), [120])
          await record(`renderToolUseProgressMessage(${prog.label},expanded)`, () => rProg(prog.items, { verbose: true, tools: allTools, terminalSize: { columns: 120, rows: 40 } }), [120])
        }
      }

      const rQueue = resolveMember(tool, 'renderToolUseQueuedMessage') as ((inp?: unknown, opts?: unknown) => unknown) | undefined
      if (typeof rQueue === 'function') {
        for (const inp of parsedInputs) {
          await record(`renderToolUseQueuedMessage(${inp.label})`, () => rQueue(inp.value, { verbose: false }), [120])
        }
      }

      const rGroup = resolveMember(tool, 'renderGroupedToolUse') as ((items?: unknown, opts?: unknown) => unknown) | undefined
      if (typeof rGroup === 'function' && parsedInputs[0]) {
        const secondInp = parsedInputs[1]?.value ?? parsedInputs[0]!.value
        const groupItems = [
          { toolUse: { id: 'u1', name, input: parsedInputs[0]!.value }, isResolved: true, isErrored: false, isDenied: false, isInProgress: false, progressMessages: firstProg, rawResult: parsedOutputs[0]?.value },
          { toolUse: { id: 'u2', name, input: secondInp }, isResolved: false, isErrored: false, isDenied: false, isInProgress: true, progressMessages: firstProg, rawResult: undefined },
        ]
        await record('renderGroupedToolUse(collapsed)', () => rGroup(groupItems, { tools: allTools, verbose: false, isTranscriptMode: false, shouldAnimate: false }), [120, 44])
        await record('renderGroupedToolUse(expanded)', () => rGroup(groupItems, { tools: allTools, verbose: true, isTranscriptMode: true, shouldAnimate: false }), [120, 44])
      }

      const rComp = resolveMember(tool, 'renderCompactSummary') as ((...args: unknown[]) => unknown) | undefined
      if (typeof rComp === 'function' && parsedInputs[0]) {
        await record('renderCompactSummary(default)', () => rComp(parsedInputs[0]!.value, parsedOutputs[0]?.value), [120])
      }

      return sections.join('\n\n') + '\n'
    }

    async function dumpScreenWrappers(allTools: Array<Record<string, unknown>>): Promise<string> {
      const byName = new Map(allTools.map(t => [String(t.name), t]))
      const sections: string[] = ['### SCREEN WRAPPERS, DYNAMIC VIEWS & PERMISSION CARDS']
      const { DatabaseSync } = await import('node:sqlite')
      const { markRemoteRead, remoteIdentity } = await import('../../src/platform/remote-file-target/target.js')
      const liveScratchFile = join(dumpHome, 'existing.ts')
      writeFileSync(
        liveScratchFile,
        Array.from({ length: 24 }, (_, i) => `export const v${i + 1} = ${i + 1}`).join('\n') + '\n',
      )
      const liveDocFile = join(dumpHome, 'doc.md')
      writeFileSync(liveDocFile, '# Notes\nhello\n\n## Details\nbody\n')
      const liveNbFile = join(dumpHome, 'demo.ipynb')
      writeFileSync(
        liveNbFile,
        JSON.stringify({
          nbformat: 4,
          nbformat_minor: 5,
          metadata: { kernelspec: { language: 'python', name: 'python3', display_name: 'Python 3' } },
          cells: [
            { id: 'cell-1', cell_type: 'code', source: Array.from({ length: 24 }, (_, i) => `x_${i} = ${i}\n`), metadata: {}, outputs: [] },
            { id: 'cell-2', cell_type: 'markdown', source: '# Cell two\n', metadata: {} },
          ],
        }),
      )
      const badNbFile = join(dumpHome, 'broken.ipynb')
      writeFileSync(badNbFile, '{"not_a_notebook": true}')
      const liveUnreadableDir = join(dumpRoot, 'unreadable-dir')
      mkdirSync(liveUnreadableDir, { recursive: true })
      const liveDbFile = join(dumpHome, 'app.db')
      const db = new DatabaseSync(liveDbFile)
      db.exec('CREATE TABLE users (id INTEGER PRIMARY KEY, name TEXT)')
      db.exec("INSERT INTO users (id, name) VALUES (1, 'Ada')")
      db.close()

      const remoteDemoKey = remoteIdentity('ssh://box/tmp/demo.md')
      const fakeReadState = new Map<string, { content: string; timestamp: number }>([
        [remoteDemoKey, { content: '# Notes\nhello\nline2\nline3\n', timestamp: 1 }],
      ])
      markRemoteRead(fakeReadState, remoteDemoKey, true)
      const fakeContext = {
        options: { tools: allTools, verbose: false, commands: [] },
        readFileState: fakeReadState,
        getAppState: () => getDefaultAppState(),
        setAppState: () => {},
      }
      const makeConfirm = (
        tool: Record<string, unknown>,
        input: Record<string, unknown>,
        id: string,
        extra?: {
          suggestions?: unknown[]
          decisionReason?: Record<string, unknown>
          crewmate?: string
          debug?: boolean
          cwd?: string
        },
      ) => ({
        tool,
        input,
        toolUseID: id,
        description: `${String(tool.name)} permission check`,
        assistantMessage: { type: 'assistant', uuid: `a-${id}`, message: { id: `m-${id}`, role: 'assistant', content: [{ type: 'tool_use', id, name: String(tool.name), input }] } },
        permissionResult: {
          behavior: 'ask',
          message: 'Allow this tool?',
          ...(extra?.suggestions ? { suggestions: extra.suggestions } : {}),
          ...(extra?.decisionReason ? { decisionReason: extra.decisionReason } : {}),
        },
        permissionPromptStartTimeMs: 0,
        toolUseContext: extra?.debug
          ? { ...fakeContext, options: { ...fakeContext.options, debug: true } }
          : fakeContext,
        ...(extra?.crewmate ? { crewmate: extra.crewmate } : {}),
        ...(extra?.cwd ? { cwd: extra.cwd } : {}),
        onUserInteraction: () => {},
        onAbort: () => {},
        onAllow: () => {},
        onReject: () => {},
        recheckPermission: async () => {},
      })

      const dynamicMcpTool: Record<string, unknown> = {
        ...(MCPTool as unknown as Record<string, unknown>),
        name: 'mcp__github__search',
        isMcp: true,
        userFacingName: () => 'github - search (MCP)',
      }
      const absentShimTool = findToolForRender([], 'legacy_removed_tool') as unknown as Record<string, unknown>
      const agyStepMock: Record<string, unknown> = {
        ...(MCPTool as unknown as Record<string, unknown>),
        name: 'agy',
        userFacingName: () => "Google's agy",
      }
      const crewBoardTool = byName.get('CrewBoard')

      const wrapperTools = [...allTools, dynamicMcpTool, absentShimTool, agyStepMock]

      const emptyLookups = {
        resolvedToolUseIDs: new Set<string>(['tu-grep-1', 'tu-glob-1', 'tu-mcp-1', 'tu-cb-1']),
        erroredToolUseIDs: new Set<string>(),
        deniedToolUseIDs: new Set<string>(),
        toolUseByToolUseID: new Map<string, { id: string; name: string; input: Record<string, unknown> }>([
          ['tu-grep-1', { id: 'tu-grep-1', name: 'Grep', input: { pattern: 'findToolView', path: '/workspace/demo-repo/src' } }],
          ['tu-glob-1', { id: 'tu-glob-1', name: 'Glob', input: { pattern: 'src/**/*.tsx', path: '/workspace/demo-repo/src' } }],
          ['tu-mcp-1', { id: 'tu-mcp-1', name: 'mcp__github__search', input: { query: 'mercury' } }],
          ['tu-cb-1', { id: 'tu-cb-1', name: 'CrewBoard', input: { op: 'read' } }],
        ]),
        toolResultByToolUseID: new Map<string, unknown>([
          ['tu-grep-1', { type: 'user', uuid: 'r-grep-1', toolUseResult: { mode: 'files_with_matches', numFiles: 2, filenames: ['src/a.tsx', 'src/b.tsx'] }, message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'tu-grep-1', content: 'src/a.tsx\nsrc/b.tsx' }] } }],
          ['tu-glob-1', { type: 'user', uuid: 'r-glob-1', toolUseResult: { durationMs: 12, numFiles: 2, filenames: ['src/a.tsx', 'src/b.tsx'], truncated: false }, message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'tu-glob-1', content: 'src/a.tsx\nsrc/b.tsx' }] } }],
          ['tu-mcp-1', { type: 'user', uuid: 'r-mcp-1', toolUseResult: 'match: repo/mercury', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'tu-mcp-1', content: 'match: repo/mercury' }] } }],
          ['tu-cb-1', { type: 'user', uuid: 'r-cb-1', toolUseResult: { events: [] }, message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'tu-cb-1', content: '{"events":[]}' }] } }],
        ]),
        progressMessagesByToolUseID: new Map(),
        inProgressHookCounts: new Map(),
        resolvedHookCounts: new Map(),
      }

      const cases: Array<[string, () => React.ReactNode, number[], number?, (() => Promise<void>)?]> = []
      const grepTool = byName.get('Grep')!
      const globTool = byName.get('Glob')!
      const readTool = byName.get('Read')!
      const editTool = byName.get('Edit')!
      const writeTool = byName.get('Write')!
      const nbEditTool = byName.get('NotebookEdit')!
      const bashTool = byName.get('Bash')!
      const monitorTool = byName.get('Monitor')!
      const psTool = byName.get('PowerShell')!
      const taskOutPath = join(getTaskOutputDir(), 'task123.output')
      const sedMatchCmd = `sed -i '' 's/v1 = 1/v1 = 100/g' ${liveScratchFile}`
      const sedNomatchCmd = `sed -i '' 's/NO_SUCH_TOKEN/x/g' ${liveScratchFile}`
      const sedMissCmd = `sed -i '' 's/a/b/g' ${join(dumpHome, 'missing-sed.ts')}`
      const sedUnprevCmd = `sed -i '' 's/[unclosed/x/g' ${liveScratchFile}`
      cases.push(
        ['AssistantToolUseMessage(Read,crewmate-output)', () => React.createElement(AssistantToolUseMessage as any, { param: { type: 'tool_use', id: 'tu-read-task', name: 'Read', input: { file_path: taskOutPath } }, tools: wrapperTools, lookups: emptyLookups, inProgressToolUseIDs: new Set(), verbose: false, isTranscriptMode: false, inProgressToolCallCount: 0 }), [120]],
        ['Read.getToolUseSummary(crewmate-output)', () => String((resolveMember(readTool, 'getToolUseSummary') as ((i: unknown) => string | null))?.({ file_path: taskOutPath }) ?? ''), [120]],
        ['Edit.renderToolUseRejectedMessage(missing-path)', () => (resolveMember(editTool, 'renderToolUseRejectedMessage') as ((i: unknown, o: unknown) => React.ReactNode))?.({}, { verbose: false, width: 120 }) ?? null, [120]],
        ['Edit.renderToolResultMessage(condensed-empty)', () => (resolveMember(editTool, 'renderToolResultMessage') as ((o: unknown, p: unknown, opts: unknown) => React.ReactNode))?.({ filePath: '/workspace/demo-repo/src/index.ts', oldString: '', newString: '', originalFile: '', structuredPatch: [], userModified: false, replaceAll: false }, [], { verbose: false, style: 'condensed', isTranscriptMode: false }) ?? null, [120]],
        ['FileEditToolUseRejectedMessage(update-patch)', () => React.createElement(FileEditToolUseRejectedMessage as any, { file_path: '/workspace/demo-repo/src/index.ts', operation: 'update', patch: [{ oldStart: 1, oldLines: 1, newStart: 1, newLines: 1, lines: ['-const a = 1', '+const a = 2'] }], firstLine: 'const a = 1', fileContent: 'const a = 1\n', verbose: true }), [120]],
        ['FileEditToolUseRejectedMessage(update-empty)', () => React.createElement(FileEditToolUseRejectedMessage as any, { file_path: '/workspace/demo-repo/src/index.ts', operation: 'update', patch: [], firstLine: null, verbose: true }), [120]],
        ['Write.renderToolUseRejectedMessage(remote)', () => (resolveMember(writeTool, 'renderToolUseRejectedMessage') as ((i: unknown, o: unknown) => React.ReactNode))?.({ file_path: 'ssh://box/tmp/demo.ts', content: 'export const remote = 1\n' }, { verbose: false }) ?? null, [120]],
        ['Write.renderToolUseRejectedMessage(existing-file)', () => (resolveMember(writeTool, 'renderToolUseRejectedMessage') as ((i: unknown, o: unknown) => React.ReactNode))?.({ file_path: liveScratchFile, content: 'export const v1 = 99\nexport const v2 = 2\n' }, { verbose: true }) ?? null, [120]],
        ['Write.renderToolUseRejectedMessage(read-error-dir)', () => (resolveMember(writeTool, 'renderToolUseRejectedMessage') as ((i: unknown, o: unknown) => React.ReactNode))?.({ file_path: dumpHome, content: 'fail\n' }, { verbose: false }) ?? null, [120]],
        ['Edit.renderToolUseRejectedMessage(existing-file)', () => (resolveMember(editTool, 'renderToolUseRejectedMessage') as ((i: unknown, o: unknown) => React.ReactNode))?.({ file_path: liveScratchFile, old_string: 'export const v2 = 2', new_string: 'export const v2 = 22' }, { verbose: false, width: 120 }) ?? null, [120]],
        ['Edit.renderToolUseRejectedMessage(remote)', () => (resolveMember(editTool, 'renderToolUseRejectedMessage') as ((i: unknown, o: unknown) => React.ReactNode))?.({ file_path: 'ssh://box/tmp/demo.ts', old_string: 'const a = 1', new_string: 'const a = 2' }, { verbose: false, width: 120 }) ?? null, [120]],
        ['Edit.renderToolUseRejectedMessage(no-change)', () => (resolveMember(editTool, 'renderToolUseRejectedMessage') as ((i: unknown, o: unknown) => React.ReactNode))?.({ file_path: liveScratchFile, old_string: 'export const v1 = 1', new_string: 'export const v1 = 1' }, { verbose: false, width: 120 }) ?? null, [120]],
        ['EditDiff(multi-edit-budget)', () => React.createElement(EditDiff as any, { file_path: liveScratchFile, edits: [{ old_string: 'export const v1 = 1', new_string: 'export const v1 = 10' }, { old_string: 'export const v20 = 20', new_string: 'export const v20 = 200' }], availableWidth: 80, consentBudget: 1 }), [120]],
        ['EditDiff(expanded-budget-null)', () => React.createElement(EditDiff as any, { file_path: liveScratchFile, edits: [{ old_string: 'export const v1 = 1', new_string: 'export const v1 = 10' }], availableWidth: 80, consentBudget: null }), [120]],
        ['FilesystemPermissionRequest(Grep)', () => React.createElement(FilesystemPermissionRequest as any, { toolUseConfirm: makeConfirm(grepTool, { pattern: 'API_KEY', path: '/tmp/.env' }, 'p-grep'), toolUseContext: fakeContext, onDone: () => {}, onReject: () => {}, verbose: false }), [120, 44]],
        ['FilesystemPermissionRequest(Grep,no-path)', () => React.createElement(FilesystemPermissionRequest as any, { toolUseConfirm: makeConfirm(grepTool, { pattern: 'API_KEY' }, 'p-grep-nopath'), toolUseContext: fakeContext, onDone: () => {}, onReject: () => {}, verbose: false }), [120]],
        ['FilesystemPermissionRequest(no-getPath-fallback)', () => React.createElement(FilesystemPermissionRequest as any, { toolUseConfirm: makeConfirm({ ...grepTool, getPath: undefined }, { pattern: 'API_KEY' }, 'p-grep-nogetpath'), toolUseContext: fakeContext, onDone: () => {}, onReject: () => {}, verbose: false }), [120]],
        ['FilesystemPermissionRequest(Glob)', () => React.createElement(FilesystemPermissionRequest as any, { toolUseConfirm: makeConfirm(globTool, { pattern: '**/*.env', path: '/tmp/secret' }, 'p-glob'), toolUseContext: fakeContext, onDone: () => {}, onReject: () => {}, verbose: false }), [120, 44]],
        ['PermissionRequest(Edit,append-local)', () => React.createElement(PermissionRequest as any, { toolUseConfirm: makeConfirm(editTool, { file_path: liveScratchFile, append: 'export const v25 = 25\n' }, 'pr-edit-append'), toolUseContext: fakeContext, onDone: () => {}, onReject: () => {}, verbose: false }), [120]],
        ['PermissionRequest(Edit,section-local)', () => React.createElement(PermissionRequest as any, { toolUseConfirm: makeConfirm(editTool, { file_path: liveDocFile, section: '# Notes', new_string: '# Notes\nupdated\n' }, 'pr-edit-section'), toolUseContext: fakeContext, onDone: () => {}, onReject: () => {}, verbose: false }), [120]],
        ['PermissionRequest(Edit,section-unreadable)', () => React.createElement(PermissionRequest as any, { toolUseConfirm: makeConfirm(editTool, { file_path: liveUnreadableDir, append: 'nope\n' }, 'pr-edit-unreadable'), toolUseContext: fakeContext, onDone: () => {}, onReject: () => {}, verbose: false }), [120]],
        ['PermissionRequest(Edit,hunks-local)', () => React.createElement(PermissionRequest as any, { toolUseConfirm: makeConfirm(editTool, { file_path: liveScratchFile, hunks: [{ lines: '1-2', replace: 'export const v1 = 100\nexport const v2 = 200' }] }, 'pr-edit-hunks'), toolUseContext: fakeContext, onDone: () => {}, onReject: () => {}, verbose: false }), [120]],
        ['PermissionRequest(Edit,hunks-missing-file)', () => React.createElement(PermissionRequest as any, { toolUseConfirm: makeConfirm(editTool, { file_path: join(dumpHome, 'missing.ts'), hunks: [{ lines: '1', replace: 'x = 1' }] }, 'pr-edit-hunks-miss'), toolUseContext: fakeContext, onDone: () => {}, onReject: () => {}, verbose: false }), [120]],
        ['PermissionRequest(Edit,remote-uncached-old)', () => React.createElement(PermissionRequest as any, { toolUseConfirm: makeConfirm(editTool, { file_path: 'ssh://box/tmp/other.ts', old_string: 'a', new_string: 'b' }, 'pr-edit-rem-old'), toolUseContext: fakeContext, onDone: () => {}, onReject: () => {}, verbose: false }), [120]],
        ['PermissionRequest(Edit,remote-uncached-append)', () => React.createElement(PermissionRequest as any, { toolUseConfirm: makeConfirm(editTool, { file_path: 'ssh://box/tmp/other.ts', append: 'tail\n' }, 'pr-edit-rem-app'), toolUseContext: fakeContext, onDone: () => {}, onReject: () => {}, verbose: false }), [120]],
        ['PermissionRequest(Edit,remote-uncached-section)', () => React.createElement(PermissionRequest as any, { toolUseConfirm: makeConfirm(editTool, { file_path: 'ssh://box/tmp/other.md', section: '# Top', new_string: '# Top\nnext\n' }, 'pr-edit-rem-sec'), toolUseContext: fakeContext, onDone: () => {}, onReject: () => {}, verbose: false }), [120]],
        ['PermissionRequest(Edit,remote-uncached-hunks)', () => React.createElement(PermissionRequest as any, { toolUseConfirm: makeConfirm(editTool, { file_path: 'ssh://box/tmp/other.ts', hunks: [{ lines: '1', replace: 'hi', insert: 'before' }, { lines: '2', replace: 'bye', insert: 'after' }] }, 'pr-edit-rem-hunk'), toolUseContext: fakeContext, onDone: () => {}, onReject: () => {}, verbose: false }), [120]],
        ['PermissionRequest(Edit,remote-cached-section)', () => React.createElement(PermissionRequest as any, { toolUseConfirm: makeConfirm(editTool, { file_path: 'ssh://box/tmp/demo.md', section: '# Notes', new_string: '# Notes\nchanged\n' }, 'pr-edit-rc-sec'), toolUseContext: fakeContext, onDone: () => {}, onReject: () => {}, verbose: false }), [120]],
        ['PermissionRequest(Edit,remote-cached-append)', () => React.createElement(PermissionRequest as any, { toolUseConfirm: makeConfirm(editTool, { file_path: 'ssh://box/tmp/demo.md', append: 'more\n' }, 'pr-edit-rc-app'), toolUseContext: fakeContext, onDone: () => {}, onReject: () => {}, verbose: false }), [120]],
        ['PermissionRequest(Edit,remote-cached-hunks)', () => React.createElement(PermissionRequest as any, { toolUseConfirm: makeConfirm(editTool, { file_path: 'ssh://box/tmp/demo.md', hunks: [{ lines: '2', replace: 'world' }] }, 'pr-edit-rc-hunk'), toolUseContext: fakeContext, onDone: () => {}, onReject: () => {}, verbose: false }), [120]],
        ['PermissionRequest(Edit,remote-cached-replace)', () => React.createElement(PermissionRequest as any, { toolUseConfirm: makeConfirm(editTool, { file_path: 'ssh://box/tmp/demo.md', old_string: 'hello', new_string: 'hi' }, 'pr-edit-rc-rep'), toolUseContext: fakeContext, onDone: () => {}, onReject: () => {}, verbose: false }), [120]],
        ['PermissionRequest(Write,existing-long-diff)', () => React.createElement(PermissionRequest as any, { toolUseConfirm: makeConfirm(writeTool, { file_path: liveScratchFile, content: Array.from({ length: 24 }, (_, i) => `export const v${i + 1} = ${(i + 1) * 10}`).join('\n') + '\n' }, 'pr-write-diff'), toolUseContext: fakeContext, onDone: () => {}, onReject: () => {}, verbose: false }), [120]],
        ['PermissionRequest(Write,existing-multi-hunk)', () => React.createElement(PermissionRequest as any, { toolUseConfirm: makeConfirm(writeTool, { file_path: liveScratchFile, content: Array.from({ length: 24 }, (_, i) => (i === 0 || i === 12 ? `export const v${i + 1} = 999` : `export const v${i + 1} = ${i + 1}`)).join('\n') + '\n' }, 'pr-write-mhunk'), toolUseContext: fakeContext, onDone: () => {}, onReject: () => {}, verbose: false }), [120], 40],
        ['PermissionRequest(Write,sqlite-delete-hit)', () => React.createElement(PermissionRequest as any, { toolUseConfirm: makeConfirm(writeTool, { file_path: `${liveDbFile}:users/1#delete`, content: '' }, 'pr-write-sqldel'), toolUseContext: fakeContext, onDone: () => {}, onReject: () => {}, verbose: false }), [120]],
        ['PermissionRequest(Write,sqlite-delete-miss)', () => React.createElement(PermissionRequest as any, { toolUseConfirm: makeConfirm(writeTool, { file_path: `${liveDbFile}:users/999#delete`, content: '' }, 'pr-write-sqlmiss'), toolUseContext: fakeContext, onDone: () => {}, onReject: () => {}, verbose: false }), [120]],
        ['PermissionRequest(Write,sqlite-delete-err)', () => React.createElement(PermissionRequest as any, { toolUseConfirm: makeConfirm(writeTool, { file_path: `${liveDbFile}:no_such_table/1#delete`, content: '' }, 'pr-write-sqlerr'), toolUseContext: fakeContext, onDone: () => {}, onReject: () => {}, verbose: false }), [120]],
        ['PermissionRequest(NotebookEdit,existing-replace)', () => React.createElement(PermissionRequest as any, { toolUseConfirm: makeConfirm(nbEditTool, { notebook_path: liveNbFile, cell_id: 'cell-1', new_source: Array.from({ length: 24 }, (_, i) => `y_${i} = ${i * 2}`).join('\n'), cell_type: 'code', edit_mode: 'replace' }, 'pr-nb-rep'), toolUseContext: fakeContext, onDone: () => {}, onReject: () => {}, verbose: true }), [120]],
        ['PermissionRequest(NotebookEdit,existing-multi-hunk)', () => React.createElement(PermissionRequest as any, { toolUseConfirm: makeConfirm(nbEditTool, { notebook_path: liveNbFile, cell_id: 'cell-1', new_source: Array.from({ length: 24 }, (_, i) => (i === 0 || i === 12 ? `x_${i} = 999` : `x_${i} = ${i}`)).join('\n'), cell_type: 'code', edit_mode: 'replace' }, 'pr-nb-mhunk'), toolUseContext: fakeContext, onDone: () => {}, onReject: () => {}, verbose: false }), [120], 40],
        ['PermissionRequest(NotebookEdit,broken-json)', () => React.createElement(PermissionRequest as any, { toolUseConfirm: makeConfirm(nbEditTool, { notebook_path: badNbFile, cell_id: 'cell-1', new_source: 'x = 1', cell_type: 'code', edit_mode: 'replace' }, 'pr-nb-broken'), toolUseContext: fakeContext, onDone: () => {}, onReject: () => {}, verbose: false }), [120]],
        ['PermissionRequest(NotebookEdit,existing-index-cell)', () => React.createElement(PermissionRequest as any, { toolUseConfirm: makeConfirm(nbEditTool, { notebook_path: liveNbFile, cell_id: 'cell-0', new_source: 'z = 1', cell_type: 'code', edit_mode: 'replace' }, 'pr-nb-idx'), toolUseContext: fakeContext, onDone: () => {}, onReject: () => {}, verbose: false }), [120]],
        ['PermissionRequest(NotebookEdit,insert)', () => React.createElement(PermissionRequest as any, { toolUseConfirm: makeConfirm(nbEditTool, { notebook_path: liveNbFile, cell_id: 'cell-1', new_source: 'new_cell = True', cell_type: 'code', edit_mode: 'insert' }, 'pr-nb-ins'), toolUseContext: fakeContext, onDone: () => {}, onReject: () => {}, verbose: false }), [120]],
        ['PermissionRequest(NotebookEdit,delete)', () => React.createElement(PermissionRequest as any, { toolUseConfirm: makeConfirm(nbEditTool, { notebook_path: liveNbFile, cell_id: 'cell-2', new_source: '', cell_type: 'markdown', edit_mode: 'delete' }, 'pr-nb-del'), toolUseContext: fakeContext, onDone: () => {}, onReject: () => {}, verbose: false }), [120]],
        ['PermissionRequest(NotebookEdit,invalid-input)', () => React.createElement(PermissionRequest as any, { toolUseConfirm: makeConfirm(nbEditTool, {}, 'pr-nb-bad'), toolUseContext: fakeContext, onDone: () => {}, onReject: () => {}, verbose: false }), [120]],
        ['Bash.renderToolUseMessage(fullscreen-comment-short)', () => {
          const prevInteractive = getIsInteractive()
          const prevFs = process.env.MERCURY_FULLSCREEN
          setIsInteractive(true)
          process.env.MERCURY_FULLSCREEN = '1'
          try {
            return (resolveMember(bashTool, 'renderToolUseMessage') as ((i: unknown, o: unknown) => React.ReactNode))?.({ command: '# Build project\ncargo build --release' }, { verbose: false }) ?? null
          } finally {
            setIsInteractive(prevInteractive)
            if (prevFs === undefined) delete process.env.MERCURY_FULLSCREEN
            else process.env.MERCURY_FULLSCREEN = prevFs
          }
        }, [120]],
        ['Bash.renderToolUseMessage(fullscreen-comment-long)', () => {
          const prevInteractive = getIsInteractive()
          const prevFs = process.env.MERCURY_FULLSCREEN
          setIsInteractive(true)
          process.env.MERCURY_FULLSCREEN = '1'
          try {
            return (resolveMember(bashTool, 'renderToolUseMessage') as ((i: unknown, o: unknown) => React.ReactNode))?.({ command: `# ${'Build release artifacts '.repeat(12)}\ncargo build` }, { verbose: false }) ?? null
          } finally {
            setIsInteractive(prevInteractive)
            if (prevFs === undefined) delete process.env.MERCURY_FULLSCREEN
            else process.env.MERCURY_FULLSCREEN = prevFs
          }
        }, [120]],
        ['PermissionRequest(Bash,sed-match)', () => React.createElement(PermissionRequest as any, { toolUseConfirm: makeConfirm(bashTool, { command: sedMatchCmd }, 'pr-bash-sed-match'), toolUseContext: fakeContext, onDone: () => {}, onReject: () => {}, verbose: false }), [120], undefined, async () => { await parseForSecurity(sedMatchCmd) }],
        ['PermissionRequest(Bash,sed-nomatch)', () => React.createElement(PermissionRequest as any, { toolUseConfirm: makeConfirm(bashTool, { command: sedNomatchCmd }, 'pr-bash-sed-nomatch'), toolUseContext: fakeContext, onDone: () => {}, onReject: () => {}, verbose: false }), [120], undefined, async () => { await parseForSecurity(sedNomatchCmd) }],
        ['PermissionRequest(Bash,sed-missing)', () => React.createElement(PermissionRequest as any, { toolUseConfirm: makeConfirm(bashTool, { command: sedMissCmd }, 'pr-bash-sed-miss'), toolUseContext: fakeContext, onDone: () => {}, onReject: () => {}, verbose: false }), [120], undefined, async () => { await parseForSecurity(sedMissCmd) }],
        ['PermissionRequest(Bash,sed-unpreviewable)', () => React.createElement(PermissionRequest as any, { toolUseConfirm: makeConfirm(bashTool, { command: sedUnprevCmd }, 'pr-bash-sed-unprev'), toolUseContext: fakeContext, onDone: () => {}, onReject: () => {}, verbose: false }), [120], undefined, async () => { await parseForSecurity(sedUnprevCmd) }],
        ['PermissionRequest(Bash,editable-prefix-suggestion)', () => React.createElement(PermissionRequest as any, { toolUseConfirm: makeConfirm(bashTool, { command: 'npm test -- --watch', cwd: 'packages/app' }, 'pr-bash-edit-sug', { suggestions: [{ type: 'addRules', rules: [{ toolName: 'Bash', ruleContent: 'npm test *' }], behavior: 'allow', destination: 'localSettings' }], crewmate: 'scout-1', debug: true }), toolUseContext: { ...fakeContext, options: { ...fakeContext.options, debug: true } }, onDone: () => {}, onReject: () => {}, verbose: false }), [120]],
        ['PermissionRequest(Bash,compound-prefix-static)', () => React.createElement(PermissionRequest as any, { toolUseConfirm: makeConfirm(bashTool, { command: 'ls && npm run build' }, 'pr-bash-comp', { suggestions: [{ type: 'addRules', rules: [{ toolName: 'Bash', ruleContent: 'npm run build *' }], behavior: 'allow', destination: 'localSettings' }] }), toolUseContext: fakeContext, onDone: () => {}, onReject: () => {}, verbose: false }), [120]],
        ['PermissionRequest(Bash,subcommand-single-rule)', () => React.createElement(PermissionRequest as any, { toolUseConfirm: makeConfirm(bashTool, { command: 'git status && npm run lint' }, 'pr-bash-sub-1', { suggestions: [{ type: 'addRules', rules: [{ toolName: 'Bash', ruleContent: 'npm run lint *' }], behavior: 'allow', destination: 'localSettings' }], decisionReason: { type: 'subcommandResults', reasons: [] } }), toolUseContext: fakeContext, onDone: () => {}, onReject: () => {}, verbose: false }), [120]],
        ['PermissionRequest(Bash,multi-rule-label-redirect)', () => React.createElement(PermissionRequest as any, { toolUseConfirm: makeConfirm(bashTool, { command: 'echo hi > out.txt && npm test' }, 'pr-bash-multi', { suggestions: [{ type: 'addRules', rules: [{ toolName: 'Bash', ruleContent: 'echo hi > out.txt' }, { toolName: 'Bash', ruleContent: 'npm test *' }], behavior: 'allow', destination: 'localSettings' }], decisionReason: { type: 'subcommandResults', reasons: [] } }), toolUseContext: fakeContext, onDone: () => {}, onReject: () => {}, verbose: false }), [120]],
        ['PermissionRequest(Bash,single-word-first-prefix)', () => React.createElement(PermissionRequest as any, { toolUseConfirm: makeConfirm(bashTool, { command: 'echo hello' }, 'pr-bash-1word', { suggestions: [{ type: 'addRules', rules: [{ toolName: 'Bash', ruleContent: 'echo *' }], behavior: 'allow', destination: 'localSettings' }] }), toolUseContext: fakeContext, onDone: () => {}, onReject: () => {}, verbose: false }), [120]],
        ['PermissionRequest(Monitor,non-string-cmd)', () => React.createElement(PermissionRequest as any, { toolUseConfirm: makeConfirm(monitorTool, { command: 42 as unknown as string, description: 'Watch status' }, 'pr-mon-bad', { crewmate: 'mon-1' }), toolUseContext: fakeContext, onDone: () => {}, onReject: () => {}, verbose: false }), [120]],
        ['PermissionRequest(PowerShell,editable-suggestion)', () => React.createElement(PermissionRequest as any, { toolUseConfirm: makeConfirm(psTool, { command: 'Invoke-Expression "Get-Process"', description: 'Inspect processes' }, 'pr-ps-sug', { suggestions: [{ type: 'addRules', rules: [{ toolName: 'PowerShell', ruleContent: 'Invoke-Expression *' }], behavior: 'allow', destination: 'localSettings' }], crewmate: 'ps-1', debug: true }), toolUseContext: { ...fakeContext, options: { ...fakeContext.options, debug: true } }, onDone: () => {}, onReject: () => {}, verbose: false }), [120]],
        ['PermissionRequest(PowerShell,mixed-suggestion-label)', () => React.createElement(PermissionRequest as any, { toolUseConfirm: makeConfirm(psTool, { command: 'Invoke-Expression "dir"', description: 'List dir' }, 'pr-ps-dir', { suggestions: [{ type: 'addRules', rules: [{ toolName: 'PowerShell', ruleContent: 'Get-Process *' }], behavior: 'allow', destination: 'localSettings' }, { type: 'addDirectories', directories: ['/tmp/ps-demo'], destination: 'session' }] }), toolUseContext: fakeContext, onDone: () => {}, onReject: () => {}, verbose: false }), [120]],
        ['PermissionRequest(WebFetch,no-url)', () => React.createElement(PermissionRequest as any, { toolUseConfirm: makeConfirm(byName.get('WebFetch')!, { prompt: 'Summarize' }, 'pr-webfetch-nourl'), toolUseContext: fakeContext, onDone: () => {}, onReject: () => {}, verbose: false }), [120]],
        ['PermissionRequest(Grep)', () => React.createElement(PermissionRequest as any, { toolUseConfirm: makeConfirm(grepTool, { pattern: 'API_KEY', path: '/tmp/.env' }, 'pr-grep'), toolUseContext: fakeContext, onDone: () => {}, onReject: () => {}, verbose: false }), [120]],
        ['PermissionRequest(Glob)', () => React.createElement(PermissionRequest as any, { toolUseConfirm: makeConfirm(globTool, { pattern: '**/*.env', path: '/tmp/secret' }, 'pr-glob'), toolUseContext: fakeContext, onDone: () => {}, onReject: () => {}, verbose: false }), [120]],
        ['FallbackPermissionRequest(Grep)', () => React.createElement(FallbackPermissionRequest as any, { toolUseConfirm: makeConfirm(grepTool, { pattern: 'API_KEY', path: '/tmp/.env' }, 'fb-grep'), toolUseContext: fakeContext, onDone: () => {}, onReject: () => {}, verbose: false }), [120]],
        ['FallbackPermissionRequest(Glob)', () => React.createElement(FallbackPermissionRequest as any, { toolUseConfirm: makeConfirm(globTool, { pattern: '**/*.env' }, 'fb-glob'), toolUseContext: fakeContext, onDone: () => {}, onReject: () => {}, verbose: false }), [120]],
        ['AssistantToolUseMessage(Grep)', () => React.createElement(AssistantToolUseMessage as any, { param: { type: 'tool_use', id: 'tu-grep-1', name: 'Grep', input: { pattern: 'findToolView', path: '/workspace/demo-repo/src' } }, tools: wrapperTools, lookups: emptyLookups, inProgressToolUseIDs: new Set(), verbose: false, isTranscriptMode: false, inProgressToolCallCount: 0 }), [120, 44]],
        ['AssistantToolUseMessage(Glob)', () => React.createElement(AssistantToolUseMessage as any, { param: { type: 'tool_use', id: 'tu-glob-1', name: 'Glob', input: { pattern: 'src/**/*.tsx', path: '/workspace/demo-repo/src' } }, tools: wrapperTools, lookups: emptyLookups, inProgressToolUseIDs: new Set(), verbose: false, isTranscriptMode: false, inProgressToolCallCount: 0 }), [120, 44]],
        ['AssistantToolUseMessage(Bash,queued)', () => React.createElement(AssistantToolUseMessage as any, { param: { type: 'tool_use', id: 'tu-bash-queued', name: 'Bash', input: { command: 'echo queued' } }, tools: wrapperTools, lookups: emptyLookups, inProgressToolUseIDs: new Set(), verbose: false, isTranscriptMode: false, inProgressToolCallCount: 0 }), [120]],
        ['AssistantToolUseMessage(dynamic-mcp)', () => React.createElement(AssistantToolUseMessage as any, { param: { type: 'tool_use', id: 'tu-mcp-1', name: 'mcp__github__search', input: { query: 'mercury' } }, tools: wrapperTools, lookups: emptyLookups, inProgressToolUseIDs: new Set(), verbose: false, isTranscriptMode: false, inProgressToolCallCount: 0 }), [120]],
        ['UserToolSuccessMessage(dynamic-mcp)', () => React.createElement(UserToolSuccessMessage as any, { message: emptyLookups.toolResultByToolUseID.get('tu-mcp-1'), toolUseID: 'tu-mcp-1', tool: dynamicMcpTool, tools: wrapperTools, lookups: emptyLookups, progressMessagesForMessage: [], verbose: false, isTranscriptMode: false, width: 120 }), [120]],
        ['FallbackPermissionRequest(dynamic-mcp)', () => React.createElement(FallbackPermissionRequest as any, { toolUseConfirm: makeConfirm(dynamicMcpTool, { query: 'mercury' }, 'fb-mcp'), toolUseContext: fakeContext, onDone: () => {}, onReject: () => {}, verbose: false }), [120]],
        ['AssistantToolUseMessage(absentToolShim)', () => React.createElement(AssistantToolUseMessage as any, { param: { type: 'tool_use', id: 'tu-absent-1', name: 'legacy_removed_tool', input: { file: 'a.ts' } }, tools: allTools, lookups: emptyLookups, inProgressToolUseIDs: new Set(), verbose: false, isTranscriptMode: false, inProgressToolCallCount: 0 }), [120]],
        ['FallbackPermissionRequest(agyStepTool)', () => React.createElement(FallbackPermissionRequest as any, { toolUseConfirm: makeConfirm(agyStepMock, { title: 'Run agy check' }, 'fb-agy'), toolUseContext: fakeContext, onDone: () => {}, onReject: () => {}, verbose: false }), [120]],
        ['UserToolSuccessMessage(Grep,expanded)', () => React.createElement(UserToolSuccessMessage as any, { message: emptyLookups.toolResultByToolUseID.get('tu-grep-1'), toolUseID: 'tu-grep-1', tool: grepTool, tools: wrapperTools, lookups: emptyLookups, progressMessagesForMessage: [], verbose: true, isTranscriptMode: true, width: 120 }), [120]],
        ['UserToolSuccessMessage(Glob,expanded)', () => React.createElement(UserToolSuccessMessage as any, { message: emptyLookups.toolResultByToolUseID.get('tu-glob-1'), toolUseID: 'tu-glob-1', tool: globTool, tools: wrapperTools, lookups: emptyLookups, progressMessagesForMessage: [], verbose: true, isTranscriptMode: true, width: 120 }), [120]],
        ['UserToolErrorMessage(Grep)', () => React.createElement(UserToolErrorMessage as any, { param: { type: 'tool_result', tool_use_id: 'tu-grep-1', is_error: true, content: '<tool_use_error>Path does not exist: missing</tool_use_error>' }, tool: grepTool, tools: wrapperTools, progressMessagesForMessage: [], verbose: false }), [120]],
        ['UserToolErrorMessage(Grep,array-blocks)', () => React.createElement(UserToolErrorMessage as any, { param: { type: 'tool_result', tool_use_id: 'tu-grep-1', is_error: true, content: [{ type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'AA==' } }, { type: 'text', text: 'array block failure' }] }, tool: grepTool, tools: wrapperTools, progressMessagesForMessage: [], verbose: false }), [120]],
        ['UserToolErrorMessage(Grep,empty-array)', () => React.createElement(UserToolErrorMessage as any, { param: { type: 'tool_result', tool_use_id: 'tu-grep-1', is_error: true, content: [] }, tool: grepTool, tools: wrapperTools, progressMessagesForMessage: [], verbose: false }), [120]],
        ['UserToolErrorMessage(Grep,rejected-with-reason)', () => React.createElement(UserToolErrorMessage as any, { param: { type: 'tool_result', tool_use_id: 'tu-grep-1', is_error: true, content: STD_REJECTED_WITH_REASON }, tool: grepTool, tools: wrapperTools, progressMessagesForMessage: [], verbose: false }), [120]],
        ['UserToolRejectMessage(Grep)', () => React.createElement(UserToolRejectMessage as any, { input: { pattern: 'API_KEY', path: '/tmp/.env' }, tool: grepTool, tools: wrapperTools, lookups: emptyLookups, progressMessagesForMessage: [], verbose: false }), [120]],
        ['MessageResponse(primitive-child)', () => React.createElement(MessageResponse as any, null, 'plain text child'), [120]],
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

      if (crewBoardTool) {
        cases.push(
          ['AssistantToolUseMessage(CrewBoard)', () => React.createElement(AssistantToolUseMessage as any, { param: { type: 'tool_use', id: 'tu-cb-1', name: 'CrewBoard', input: { op: 'read' } }, tools: wrapperTools, lookups: emptyLookups, inProgressToolUseIDs: new Set(), verbose: false, isTranscriptMode: false, inProgressToolCallCount: 0 }), [120]],
          ['UserToolSuccessMessage(CrewBoard)', () => React.createElement(UserToolSuccessMessage as any, { message: emptyLookups.toolResultByToolUseID.get('tu-cb-1'), toolUseID: 'tu-cb-1', tool: crewBoardTool, tools: wrapperTools, lookups: emptyLookups, progressMessagesForMessage: [], verbose: false, isTranscriptMode: false, width: 120 }), [120]],
        )
      }

      const permCardSpecs: Array<[string, Record<string, unknown>]> = [
        ['Read', { file_path: '/tmp/secret.txt' }],
        ['Bash', { command: 'rm -rf /tmp/demo', description: 'Clean temp dir' }],
        ['Monitor', { description: 'Tail log', command: 'tail -f /tmp/app.log' }],
        ['PowerShell', { command: 'Invoke-Expression "Get-ChildItem"', description: 'Run expression' }],
        ['Edit', { file_path: '/workspace/demo-repo/src/index.ts', old_string: 'a', new_string: 'b' }],
        ['Write', { file_path: '/workspace/demo-repo/src/new.ts', content: 'export const x = 1\n' }],
        ['WebFetch', { url: 'https://example.com/docs', prompt: 'Summarize' }],
        ['Browser', { op: 'navigate', url: 'https://example.com' }],
        ['Computer', { action: 'screenshot' }],
        ['Skill', { skill: 'code-review' }],
        ['NotebookEdit', { notebook_path: '/workspace/demo-repo/nb.ipynb', new_source: 'print(1)' }],
        ['ChangeSet', { op: 'apply', changes: [{ file_path: '/workspace/demo-repo/src/index.ts', expected_anchor: 'fa:000000000001', edits: [{ old_string: 'a', new_string: 'b' }] }] }],
        ['Git', { op: 'commit', message: 'chore: demo' }],
        ['ApolloReview', { op: 'submit', files: ['src/index.ts'] }],
        ['AskUserQuestion', { questions: [{ question: 'Continue?', header: 'Step', options: [{ label: 'Yes', description: 'Proceed' }, { label: 'No', description: 'Stop' }], multiSelect: false }] }],
        ['RecordConvention', { rule: 'Keep tool views pure' }],
      ]
      for (const [toolName, input] of permCardSpecs) {
        const t = byName.get(toolName)
        if (!t) continue
        cases.push([
          `PermissionRequest(${toolName})`,
          () => React.createElement(PermissionRequest as any, { toolUseConfirm: makeConfirm(t, input, `pr-${toolName}`), toolUseContext: fakeContext, onDone: () => {}, onReject: () => {}, verbose: false }),
          [120],
        ])
      }
      const gitTool = byName.get('Git')
      if (gitTool) {
        cases.push(
          [
            'PermissionRequest(Git,apply-preview)',
            () =>
              React.createElement(PermissionRequest as any, {
                toolUseConfirm: makeConfirm(
                  gitTool,
                  {
                    op: 'apply',
                    planId: 'gp-1',
                    preview: {
                      groups: [
                        { files: ['src/a.ts'], message: 'First commit\nBody detail', hunks: { 'src/a.ts': ['h1', 'h2'] } },
                        { files: ['src/b.ts'], message: 'Second commit' },
                      ],
                      exclusions: ['README.md'],
                    },
                  },
                  'pr-git-preview',
                ),
                toolUseContext: fakeContext,
                onDone: () => {},
                onReject: () => {},
                verbose: false,
              }),
            [120],
          ],
          [
            'PermissionRequest(Git,apply-preview-no-exclusions)',
            () =>
              React.createElement(PermissionRequest as any, {
                toolUseConfirm: makeConfirm(
                  gitTool,
                  {
                    op: 'apply',
                    planId: 'gp-2',
                    preview: {
                      groups: [{ files: ['src/a.ts'], message: 'Single commit' }],
                      exclusions: [],
                    },
                  },
                  'pr-git-preview-single',
                ),
                toolUseContext: fakeContext,
                onDone: () => {},
                onReject: () => {},
                verbose: false,
              }),
            [120],
          ],
          [
            'Git.renderToolUseMessage(resolve-preview)',
            () =>
              (resolveMember(gitTool, 'renderToolUseMessage') as ((i: unknown, o: unknown) => React.ReactNode))?.(
                { op: 'resolve', resolutions: [{ region: 'r1', take: 'ours' }], resolutionPreview: '{"r1":"ok"}' },
                { verbose: false },
              ) ?? null,
            [120],
          ],
        )
      }
      const browserTool = byName.get('Browser')
      if (browserTool) {
        cases.push(
          [
            'PermissionRequest(Browser,provision)',
            () =>
              React.createElement(PermissionRequest as any, {
                toolUseConfirm: makeConfirm(browserTool, { op: 'provision' }, 'pr-browser-prov', {
                  decisionReason: { type: 'other', reason: 'Downloads Chromium 130\nInto ~/.mercury/cache' },
                }),
                toolUseContext: fakeContext,
                onDone: () => {},
                onReject: () => {},
                verbose: false,
              }),
            [120],
          ],
          [
            'PermissionRequest(Browser,attach)',
            () =>
              React.createElement(PermissionRequest as any, {
                toolUseConfirm: makeConfirm(browserTool, { op: 'attach', endpoint: 'ws://127.0.0.1:9222' }, 'pr-browser-attach'),
                toolUseContext: fakeContext,
                onDone: () => {},
                onReject: () => {},
                verbose: false,
              }),
            [120],
          ],
          [
            'PermissionRequest(Browser,open-origin)',
            () =>
              React.createElement(PermissionRequest as any, {
                toolUseConfirm: makeConfirm(browserTool, { op: 'open', url: 'https://example.com/app' }, 'pr-browser-open-origin', {
                  suggestions: [
                    {
                      type: 'addRules',
                      rules: [{ toolName: 'Browser', ruleContent: 'origin:https://example.com' }],
                      behavior: 'allow',
                      destination: 'localSettings',
                    },
                  ],
                }),
                toolUseContext: fakeContext,
                onDone: () => {},
                onReject: () => {},
                verbose: false,
              }),
            [120],
          ],
          [
            'PermissionRequest(Browser,crossing-origin)',
            () =>
              React.createElement(PermissionRequest as any, {
                toolUseConfirm: makeConfirm(browserTool, { op: 'click', selector: '#go' }, 'pr-browser-crossing', {
                  decisionReason: { type: 'safetyCheck', reason: 'Page reached by navigation to https://other.example' },
                  suggestions: [
                    {
                      type: 'addRules',
                      rules: [{ toolName: 'Browser', ruleContent: 'origin:https://other.example' }],
                      behavior: 'allow',
                      destination: 'localSettings',
                    },
                  ],
                }),
                toolUseContext: fakeContext,
                onDone: () => {},
                onReject: () => {},
                verbose: false,
              }),
            [120],
          ],
          [
            'PermissionRequest(Browser,click-origin-noscope)',
            () =>
              React.createElement(PermissionRequest as any, {
                toolUseConfirm: makeConfirm(browserTool, { op: 'click', selector: '#ok' }, 'pr-browser-click-origin', {
                  suggestions: [
                    {
                      type: 'addRules',
                      rules: [{ toolName: 'Browser', ruleContent: 'origin:https://example.com' }],
                      behavior: 'allow',
                      destination: 'localSettings',
                    },
                  ],
                }),
                toolUseContext: fakeContext,
                onDone: () => {},
                onReject: () => {},
                verbose: false,
              }),
            [120],
          ],
          [
            'PermissionRequest(Browser,null-use)',
            () =>
              React.createElement(PermissionRequest as any, {
                toolUseConfirm: makeConfirm(browserTool, {}, 'pr-browser-empty'),
                toolUseContext: fakeContext,
                onDone: () => {},
                onReject: () => {},
                verbose: false,
              }),
            [120],
          ],
        )
      }
      const recordConvTool = byName.get('RecordConvention')
      if (recordConvTool) {
        cases.push([
          'PermissionRequest(RecordConvention,empty-refusal)',
          () =>
            React.createElement(PermissionRequest as any, {
              toolUseConfirm: makeConfirm(recordConvTool, { rule: '   ' }, 'pr-rec-empty'),
              toolUseContext: fakeContext,
              onDone: () => {},
              onReject: () => {},
              verbose: false,
            }),
          [120],
        ])
      }
      const correctTool = byName.get('Correct')
      if (correctTool) {
        cases.push([
          'PermissionRequest(Correct,memory-rule-card)',
          () =>
            React.createElement(PermissionRequest as any, {
              toolUseConfirm: makeConfirm(correctTool, { op: 'supersede', id: 'seq:1', content: 'Updated rule' }, 'pr-mem-rule', {
                decisionReason: { type: 'safetyCheck', reason: 'Correct asks to change seq 1: "Keep views pure"' },
              }),
              toolUseContext: fakeContext,
              onDone: () => {},
              onReject: () => {},
              verbose: false,
            }),
          [120],
        ])
      }
      const apolloTool = byName.get('ApolloReview')
      if (apolloTool) {
        cases.push([
          'PermissionRequest(ApolloReview,overflow-summary)',
          () =>
            React.createElement(PermissionRequest as any, {
              toolUseConfirm: makeConfirm(
                apolloTool,
                {
                  summary: Array.from({ length: 30 }, (_, i) => `Spec detail line ${i + 1}: describing architecture and deliverables`).join('\n'),
                  blockers: [],
                  specFiles: ['docs/spec.md'],
                  runNote: 'npm run dev',
                },
                'pr-apollo-overflow',
              ),
              toolUseContext: fakeContext,
              onDone: () => {},
              onReject: () => {},
              verbose: false,
            }),
          [120],
          16,
        ])
      }
      const cronCreateTool = byName.get('CronCreate')
      if (cronCreateTool) {
        cases.push([
          'CronCreate.renderToolUseMessage(empty)',
          () => (resolveMember(cronCreateTool, 'renderToolUseMessage') as ((i: unknown) => React.ReactNode))?.({}) ?? null,
          [120],
        ])
      }
      const crewmateTool = byName.get('Crewmate')
      const renderGroupedCrewmates = crewmateTool ? resolveMember(crewmateTool, 'renderGroupedToolUse') : undefined
      if (typeof renderGroupedCrewmates === 'function') {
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
          () => (renderGroupedCrewmates as (...a: unknown[]) => React.ReactNode)(items, { tools: allTools, shouldAnimate: false }),
          [120],
        ])
      }

      for (const [label, fn, colsList, rows, prepare] of cases) {
        if (prepare) await prepare()
        for (const cols of colsList) {
          try {
            const text = await renderNode(fn(), cols, rows)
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

    rmSync(options.outDir, { recursive: true, force: true })
    mkdirSync(options.outDir, { recursive: true })

    const rawTools =
      options.declaredAll !== false && typeof (toolListMod as Record<string, unknown>).getAllDeclaredTools === 'function'
        ? ((toolListMod as unknown as { getAllDeclaredTools: () => readonly unknown[] }).getAllDeclaredTools() as Array<Record<string, unknown>>)
        : (toolListMod.getAllBaseTools() as unknown as Array<Record<string, unknown>>)
    const seenNames = new Set<string>()
    const allTools: Array<Record<string, unknown>> = []
    for (const t of rawTools) {
      const n = String(t.name)
      if (!seenNames.has(n)) {
        seenNames.add(n)
        allTools.push(t)
      }
    }
    const selected = options.onlyTools ? allTools.filter(t => options.onlyTools!.has(String(t.name))) : allTools
    const hashes: Record<string, { bytes: number; sha256: string; source: string }> = {}

    await runWithCwdOverride('/workspace/demo-repo', async () => {
      for (const tool of selected) {
        const name = String(tool.name)
        const text = await dumpTool(tool, allTools)
        writeFileSync(join(options.outDir, `${name}.txt`), text)
        hashes[name] = {
          bytes: Buffer.byteLength(text),
          sha256: createHash('sha256').update(text).digest('hex'),
          source: findRegisteredToolViewFn?.(name) ? 'registry' : 'tool',
        }
      }
      if (!options.onlyTools) {
        const wrappers = await dumpScreenWrappers(allTools)
        writeFileSync(join(options.outDir, '_wrappers.txt'), wrappers)
        hashes['_wrappers'] = {
          bytes: Buffer.byteLength(wrappers),
          sha256: createHash('sha256').update(wrappers).digest('hex'),
          source: 'wrappers',
        }
      }
    })

    writeFileSync(
      join(options.outDir, '_summary.json'),
      JSON.stringify({ toolCount: selected.length, errorCount: fatalErrors.length, tools: hashes }, null, 2) + '\n',
    )
    return { toolCount: selected.length, errorCount: fatalErrors.length, fatalErrors, hashes }
  } finally {
    try {
      const { releaseFocusedSessionConnector } = await import('../../src/engine/connector/focusedConnector.js')
      releaseFocusedSessionConnector()
    } catch {
    }
    if (prevConfigDir === undefined) delete process.env.MERCURY_CONFIG_DIR
    else process.env.MERCURY_CONFIG_DIR = prevConfigDir
    if (prevHome === undefined) delete process.env.HOME
    else process.env.HOME = prevHome
    try {
      rmSync(dumpRoot, { recursive: true, force: true })
    } catch {
    }
  }
}

if (import.meta.main) {
  const args = process.argv.slice(2)
  const outIdx = args.indexOf('--out')
  const outDir = outIdx >= 0 && args[outIdx + 1] ? resolve(args[outIdx + 1]!) : '/private/tmp/mw/tool-cards-dump'
  const toolsIdx = args.indexOf('--tools')
  const onlyTools = toolsIdx >= 0 && args[toolsIdx + 1] ? new Set(args[toolsIdx + 1]!.split(',').map(s => s.trim()).filter(Boolean)) : null
  const baseOnly = args.includes('--base-only')
  const result = await runToolCardDump({ outDir, onlyTools, declaredAll: !baseOnly })
  console.log(
    `DUMPED ${result.toolCount} tool(s) + wrappers to ${outDir} (total ${Object.values(result.hashes).reduce((a, b) => a + b.bytes, 0).toLocaleString()} B, errors=${result.errorCount})`,
  )
  if (result.errorCount > 0) {
    console.error('DUMP ERRORS:\n  ' + result.fatalErrors.slice(0, 35).join('\n  '))
    process.exit(1)
  }
  process.exit(0)
}
