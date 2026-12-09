import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..')

const ALLOWED_TOOL_LEAVES_RE =
  /^src\/tools\/kit\/(?:names\/[^/]+|meta\/[^/]+|toolMeta|toolLimits|tool|toolUseIds|toolErrors|toolTable|commandDisplay|truncatedOutput|shellTools|toolProgress)(?:\.[cm]?[jt]sx?)?$/

const REACT_OR_YOGA_SPEC_RE = /^(?:react|react-reconciler|yoga)(?:\/|$|-)/

const OPTIONAL_TOOL_UI_KEYS = [
  'renderGroupedToolUse',
  'renderToolUseTag',
  'settledToolUseHead',
  'renderCompactSummary',
  'userFacingNameBackgroundColor',
  'isResultTruncated',
] as const

function toRepoRel(path: string): string {
  const norm = path.replace(/\\/g, '/')
  const rootNorm = REPO_ROOT.replace(/\\/g, '/') + '/'
  if (norm.startsWith(rootNorm)) return norm.slice(rootNorm.length)
  const idx = norm.lastIndexOf('/src/')
  return idx >= 0 ? norm.slice(idx + 1) : norm
}

async function analyzeReachability(entrypointRel: string): Promise<{
  inputs: string[]
  directImportsByFile: Map<string, string[]>
  externalImports: Array<{ from: string; spec: string }>
  buildError?: string
}> {
  const result = await Bun.build({
    entrypoints: [join(REPO_ROOT, entrypointRel)],
    target: 'node',
    format: 'esm',
    packages: 'external',
    write: false,
    metafile: true,
    define: {
      'MACRO.VERSION': '"1.1.6"',
      'MACRO.PACKAGE_URL': '"https://github.com/Whq02/MercuryCLI"',
      'MACRO.NATIVE_PACKAGE_URL': '"https://github.com/Whq02/MercuryCLI/releases"',
      'MACRO.FEEDBACK_CHANNEL': '"/feedback"',
      'MACRO.BUILD_TIME': '"2026-01-01T00:00:00.000Z"',
      'MACRO.VERSION_CHANGELOG': '""',
      'MACRO.ISSUES_EXPLAINER': '"report"',
    },
  })
  if (!result.success) {
    const msgs = result.logs.map((l: { message: string }) => l.message).join('; ')
    return {
      inputs: [],
      directImportsByFile: new Map(),
      externalImports: [],
      buildError: `${entrypointRel}: Bun.build failed: ${msgs}`,
    }
  }
  const metafile = result.metafile as {
    inputs?: Record<string, { imports?: Array<{ path: string; external?: boolean }> }>
  } | undefined
  if (!metafile?.inputs) {
    return {
      inputs: [],
      directImportsByFile: new Map(),
      externalImports: [],
      buildError: `${entrypointRel}: Bun.build returned no metafile.inputs`,
    }
  }
  const inputs: string[] = []
  const directImportsByFile = new Map<string, string[]>()
  const externalImports: Array<{ from: string; spec: string }> = []
  for (const [rawPath, info] of Object.entries(metafile.inputs)) {
    const rel = toRepoRel(rawPath)
    inputs.push(rel)
    const edges: string[] = []
    for (const imp of info.imports ?? []) {
      if (imp.external) {
        externalImports.push({ from: rel, spec: imp.path })
      } else {
        edges.push(toRepoRel(imp.path))
      }
    }
    directImportsByFile.set(rel, edges)
  }
  return { inputs, directImportsByFile, externalImports }
}

export async function checkToolViewContract(): Promise<{
  checkedViews: number
  graphChecked: number
  failures: string[]
}> {
  ;(globalThis as Record<string, unknown>).MACRO ??= {
    VERSION: '1.1.6',
    PACKAGE_URL: 'https://github.com/Whq02/MercuryCLI',
    NATIVE_PACKAGE_URL: 'https://github.com/Whq02/MercuryCLI/releases',
    FEEDBACK_CHANNEL: '/feedback',
    BUILD_TIME: '2026-01-01T00:00:00.000Z',
    VERSION_CHANGELOG: '',
    ISSUES_EXPLAINER: 'report the issue with /feedback',
  }
  const { DEFAULT_TOOL_RENDERERS } = await import('../../src/tools/kit/tool.js')
  const { getAllBaseTools } = await import('../../src/tools/kit/toolList.js')
  const {
    buildToolMetaIndex,
    GREP_TOOL_META,
    TOOL_META_LIST,
    toolMetaOf,
  } = await import('../../src/tools/kit/toolMeta.js')
  const {
    buildToolViewIndex,
    findRegisteredToolView,
    findToolView,
    registeredToolViews,
    viewMethodOf,
    viewUserFacingName,
  } = await import('../../src/screen/tool-views/registry.js')
  const { grepToolView } = await import('../../src/screen/tool-views/grep.js')
  const { GrepTool } = await import('../../src/tools/grep/GrepTool.js')
  const { GlobTool } = await import('../../src/tools/glob/GlobTool.js')

  const failures: string[] = []
  const baseByName = new Map(getAllBaseTools().map(tool => [tool.name, tool]))
  const views = registeredToolViews()

  if (views.length < 2) {
    failures.push(`expected at least 2 registered tool views (Grep, Glob), got ${views.length}`)
  }

  for (const [label, fn] of [
    ['duplicate exact view name', () => buildToolViewIndex([grepToolView, { name: 'Grep' }])],
    ['case-folded view collision', () => buildToolViewIndex([grepToolView, { name: 'grep' }])],
    ['alias view collision', () => buildToolViewIndex([grepToolView, { name: 'Other', aliases: ['GREP'] }])],
    ['case-folded meta collision', () => buildToolMetaIndex([GREP_TOOL_META, { ...GREP_TOOL_META, name: 'grep' }])],
  ] as const) {
    let threw = false
    try {
      fn()
    } catch {
      threw = true
    }
    if (!threw) failures.push(`fail-fast registration did not throw on ${label}`)
  }

  const mcpFake = { name: 'mcp__github__search', isMcp: true, userFacingName: () => 'github - search (MCP)' }
  const mcpView = findToolView(mcpFake)
  if (!mcpView || mcpView.userFacingName?.({}, mcpFake) !== 'github - search (MCP)') {
    failures.push(`findToolView dynamic MCP fallback returned wrong label: ${String(mcpView?.userFacingName?.({}, mcpFake))}`)
  }
  const absentView = findToolView('absent_custom_tool')
  if (!absentView || absentView.userFacingName?.({}) !== 'absent_custom_tool') {
    failures.push(`findToolView dynamic absent-tool fallback returned wrong label: ${String(absentView?.userFacingName?.({}))}`)
  }
  if (findRegisteredToolView('mcp__github__search') !== undefined) {
    failures.push('findRegisteredToolView unexpectedly matched unregistered MCP tool')
  }

  for (const view of views) {
    const meta = toolMetaOf(view.name)
    if (!meta) {
      failures.push(`registered ToolView "${view.name}" has no entry in src/tools/kit/toolMeta.ts`)
    }
    const live = baseByName.get(view.name)
    if (!live) {
      failures.push(`registered ToolView "${view.name}" matches no base tool in getAllBaseTools()`)
      continue
    }
    if (meta) {
      if (live.userFacingName !== meta.userFacingName) {
        failures.push(`${view.name}: live tool userFacingName does not share reference with ToolMeta`)
      }
      if (view.userFacingName !== meta.userFacingName) {
        failures.push(`${view.name}: ToolView userFacingName does not share reference with ToolMeta`)
      }
      if (live.userFacingName({}) !== view.userFacingName?.({})) {
        failures.push(`${view.name}: live userFacingName ("${live.userFacingName({})}") differs from view ("${view.userFacingName?.({})}")`)
      }
      if (live.isReadOnly !== meta.isReadOnly) {
        failures.push(`${view.name}: live tool isReadOnly does not share reference with ToolMeta`)
      }
      if (live.isReadOnly({}) !== meta.isReadOnly({})) {
        failures.push(`${view.name}: live isReadOnly({}) differs from ToolMeta`)
      }
      if (meta.getToolUseSummary) {
        if (live.getToolUseSummary !== meta.getToolUseSummary) {
          failures.push(`${view.name}: live tool getToolUseSummary does not share reference with ToolMeta`)
        }
        if (view.getToolUseSummary !== meta.getToolUseSummary) {
          failures.push(`${view.name}: ToolView getToolUseSummary does not share reference with ToolMeta`)
        }
      }
      if (meta.getActivityDescription) {
        if (live.getActivityDescription !== meta.getActivityDescription) {
          failures.push(`${view.name}: live tool getActivityDescription does not share reference with ToolMeta`)
        }
        if (view.getActivityDescription !== meta.getActivityDescription) {
          failures.push(`${view.name}: ToolView getActivityDescription does not share reference with ToolMeta`)
        }
      }
      if (meta.isSearchOrReadCommand && live.isSearchOrReadCommand !== meta.isSearchOrReadCommand) {
        failures.push(`${view.name}: live tool isSearchOrReadCommand does not share reference with ToolMeta`)
      }
    }
    if (findToolView(view.name) !== view) {
      failures.push(`findToolView("${view.name}") did not return the registered view`)
    }
    if (findToolView(view.name.toLowerCase()) !== view) {
      failures.push(`case-folded findToolView("${view.name.toLowerCase()}") did not return the registered view`)
    }
    if (findToolView(live) !== view) {
      failures.push(`findToolView(live ${view.name}) did not return the registered view`)
    }
    if (viewUserFacingName(live, { pattern: 'x' }) !== live.userFacingName({ pattern: 'x' })) {
      failures.push(`viewUserFacingName(${view.name}) differed from live.userFacingName`)
    }
    if (viewMethodOf(live, 'renderToolUseMessage') !== view.renderToolUseMessage) {
      failures.push(`viewMethodOf(${view.name}, 'renderToolUseMessage') did not resolve to registered ToolView`)
    }
  }

  for (const meta of TOOL_META_LIST) {
    const live = baseByName.get(meta.name)
    if (!live) failures.push(`TOOL_META entry "${meta.name}" matches no base tool`)
    if (!findRegisteredToolView(meta.name)) failures.push(`TOOL_META entry "${meta.name}" has no registered ToolView`)
  }

  for (const [label, tool] of [['GrepTool', GrepTool], ['GlobTool', GlobTool]] as const) {
    for (const [key, sentinel] of Object.entries(DEFAULT_TOOL_RENDERERS)) {
      if ((tool as Record<string, unknown>)[key] !== sentinel) {
        failures.push(`${label}.${key} is not the buildTool default sentinel (migrated tool still attaches its own drawing method)`)
      }
    }
    for (const key of OPTIONAL_TOOL_UI_KEYS) {
      if ((tool as Record<string, unknown>)[key] !== undefined) {
        failures.push(`${label}.${key} is defined on a migrated tool instead of living only in ToolView`)
      }
    }
    if (tool.userFacingName({}) !== 'Search') {
      failures.push(`${label}.userFacingName({}) expected "Search", got "${tool.userFacingName({})}"`)
    }
  }

  const regGraph = await analyzeReachability('src/screen/tool-views/registry.ts')
  if (regGraph.buildError) {
    failures.push(regGraph.buildError)
  } else {
    const leakedToolFiles = regGraph.inputs.filter(
      p => p.startsWith('src/tools/') && !ALLOWED_TOOL_LEAVES_RE.test(p),
    )
    if (leakedToolFiles.length > 0) {
      failures.push(
        `src/screen/tool-views/registry.ts transitively reaches non-leaf tool files: ${leakedToolFiles.join(', ')}`,
      )
    }
  }

  const metaGraph = await analyzeReachability('src/tools/kit/toolMeta.ts')
  if (metaGraph.buildError) {
    failures.push(metaGraph.buildError)
  } else {
    const leakedMetaTools = metaGraph.inputs.filter(
      p => p.startsWith('src/tools/') && !ALLOWED_TOOL_LEAVES_RE.test(p),
    )
    const leakedMetaUi = metaGraph.inputs.filter(
      p => p.startsWith('src/screen/tool-views/') || p.startsWith('src/permissions/cards/') || p.endsWith('.tsx'),
    )
    const leakedMetaReact = metaGraph.externalImports.filter(e => REACT_OR_YOGA_SPEC_RE.test(e.spec))
    if (leakedMetaTools.length > 0) {
      failures.push(`src/tools/kit/toolMeta.ts reaches non-leaf tool files: ${leakedMetaTools.join(', ')}`)
    }
    if (leakedMetaUi.length > 0) {
      failures.push(`src/tools/kit/toolMeta.ts reaches UI/TSX files: ${leakedMetaUi.join(', ')}`)
    }
    if (leakedMetaReact.length > 0) {
      failures.push(`src/tools/kit/toolMeta.ts imports React/Yoga: ${leakedMetaReact.map(e => `${e.from}->${e.spec}`).join(', ')}`)
    }
  }

  for (const [toolEntry, familyPrefix] of [
    ['src/tools/grep/GrepTool.ts', 'src/tools/grep/'],
    ['src/tools/glob/GlobTool.ts', 'src/tools/glob/'],
  ] as const) {
    const toolGraph = await analyzeReachability(toolEntry)
    if (toolGraph.buildError) {
      failures.push(toolGraph.buildError)
      continue
    }
    const leakedToolViews = toolGraph.inputs.filter(
      p =>
        p.startsWith('src/screen/tool-views/') ||
        p.startsWith('src/permissions/cards/') ||
        (p.startsWith(familyPrefix) && p.endsWith('.tsx')),
    )
    if (leakedToolViews.length > 0) {
      failures.push(`${toolEntry} transitively reaches tool-views/permission-cards/family-TSX: ${leakedToolViews.join(', ')}`)
    }
    for (const [from, targets] of toolGraph.directImportsByFile.entries()) {
      if (!from.startsWith(familyPrefix)) continue
      const badDirect = targets.filter(
        t => t.startsWith('src/screen/') || t.startsWith('src/permissions/cards/') || t.endsWith('.tsx'),
      )
      if (badDirect.length > 0) {
        failures.push(`${from} directly imports UI/TSX modules: ${badDirect.join(', ')}`)
      }
    }
    const directReact = toolGraph.externalImports.filter(
      e => e.from.startsWith(familyPrefix) && REACT_OR_YOGA_SPEC_RE.test(e.spec),
    )
    if (directReact.length > 0) {
      failures.push(`${toolEntry} family directly imports React/Yoga: ${directReact.map(e => `${e.from}->${e.spec}`).join(', ')}`)
    }
  }

  const fsPermGraph = await analyzeReachability('src/permissions/cards/filesystem/FilesystemPermissionRequest.tsx')
  if (fsPermGraph.buildError) {
    failures.push(fsPermGraph.buildError)
  } else {
    const leakedMigrated = fsPermGraph.inputs.filter(
      p => p.startsWith('src/tools/grep/') || p.startsWith('src/tools/glob/'),
    )
    if (leakedMigrated.length > 0) {
      failures.push(
        `src/permissions/cards/filesystem/FilesystemPermissionRequest.tsx reaches migrated tools: ${leakedMigrated.join(', ')}`,
      )
    }
  }

  const permGraph = await analyzeReachability('src/permissions/cards/PermissionRequest.tsx')
  if (permGraph.buildError) {
    failures.push(permGraph.buildError)
  } else {
    const directPermImports = permGraph.directImportsByFile.get('src/permissions/cards/PermissionRequest.tsx') ?? []
    const leakedDirect = directPermImports.filter(
      p => p.startsWith('src/tools/grep/') || p.startsWith('src/tools/glob/'),
    )
    if (leakedDirect.length > 0) {
      failures.push(
        `src/permissions/cards/PermissionRequest.tsx directly imports migrated tools: ${leakedDirect.join(', ')}`,
      )
    }
  }

  return { checkedViews: views.length, graphChecked: 6, failures }
}

export function runToolCardDumpSmoke(): {
  status: number
  toolCount: number
  errorCount: number
  grepSource: string
  globSource: string
  wrappersBytes: number
  detail: string
} {
  const dumpDir = mkdtempSync(join(tmpdir(), 'prove-tool-cards-'))
  try {
    const run = spawnSync(
      process.execPath,
      [join(REPO_ROOT, 'scripts/ui/dump-tool-cards.ts'), '--out', dumpDir],
      { cwd: REPO_ROOT, encoding: 'utf8', timeout: 120_000 },
    )
    let summary: { toolCount?: number; errorCount?: number; tools?: Record<string, { source: string; bytes: number }> } = {}
    try {
      summary = JSON.parse(readFileSync(join(dumpDir, '_summary.json'), 'utf8'))
    } catch {
    }
    return {
      status: run.status ?? -1,
      toolCount: summary.toolCount ?? 0,
      errorCount: summary.errorCount ?? -1,
      grepSource: summary.tools?.Grep?.source ?? 'missing',
      globSource: summary.tools?.Glob?.source ?? 'missing',
      wrappersBytes: summary.tools?._wrappers?.bytes ?? 0,
      detail: `rc=${run.status} out=${(run.stdout + run.stderr).trim().slice(0, 320)}`,
    }
  } finally {
    rmSync(dumpDir, { recursive: true, force: true })
  }
}

export async function stageToolViewLintFixtures(rootDir: string): Promise<string[]> {
  for (const dir of [
    join(rootDir, 'src', 'tools', 'demo'),
    join(rootDir, 'src', 'tools', 'kit', 'meta'),
    join(rootDir, 'src', 'screen', 'tool-views'),
    join(rootDir, 'src', 'permissions', 'cards'),
  ]) {
    mkdirSync(dir, { recursive: true })
  }
  const files: Array<[string, string]> = [
    [join(rootDir, 'src', 'tools', 'demo', 'badReact.ts'), "import React from 'react'\nexport const x = React\n"],
    [join(rootDir, 'src', 'tools', 'demo', 'badScreen.ts'), "import { Box } from '../../screen/themedRenderer.js'\nexport const y = Box\n"],
    [join(rootDir, 'src', 'tools', 'demo', 'badPermImport.ts'), "import { PermissionRequest } from '../../permissions/cards/PermissionRequest.js'\nexport const p = PermissionRequest\n"],
    [join(rootDir, 'src', 'tools', 'demo', 'badJsx.tsx'), 'export const el = 1\n'],
    [join(rootDir, 'src', 'tools', 'demo', 'badCreateRequire.ts'), "import { createRequire } from 'node:module'\nconst req = createRequire(import.meta.url)\nexport const r = req('react')\n"],
    [join(rootDir, 'src', 'tools', 'demo', 'badDynamicImport.ts'), "export const load = () => import('react')\n"],
    [join(rootDir, 'src', 'tools', 'kit', 'meta', 'badLeaf.ts'), "import { GrepTool } from '../../grep/GrepTool.js'\nexport const g = GrepTool\n"],
    [join(rootDir, 'src', 'screen', 'tool-views', 'badExec.ts'), "import { GrepTool } from '../../tools/grep/GrepTool.js'\nexport const z = GrepTool\n"],
    [join(rootDir, 'src', 'screen', 'tool-views', 'badNotebook.ts'), "import { readNotebook } from '../../tools/kit/notebook.js'\nexport const n = readNotebook\n"],
    [join(rootDir, 'src', 'permissions', 'cards', 'badPermCard.tsx'), "import { GrepTool } from '../../tools/grep/GrepTool.js'\nexport const c = GrepTool\n"],
    [join(rootDir, 'src', 'tools', 'demo', 'cleanTool.ts'), "import type { Theme } from '../../screen/theme/theme.js'\nimport type * as React from 'react'\nexport type T = [Theme, React.ReactNode]\n"],
    [join(rootDir, 'src', 'tools', 'kit', 'meta', 'cleanLeaf.ts'), "import { GREP_TOOL_NAME } from '../names/grep.js'\nexport const cleanName = GREP_TOOL_NAME\n"],
    [join(rootDir, 'src', 'screen', 'tool-views', 'cleanView.ts'), "import type { Input } from '../../tools/grep/GrepTool.js'\nimport { GREP_TOOL_META } from '../../tools/kit/meta/grep.js'\nexport const ok: [string, Input | null] = [GREP_TOOL_META.name, null]\n"],
  ]
  for (const [path, body] of files) writeFileSync(path, body)
  return files.map(([path]) => path)
}

export const MIGRATED_TOOL_VIEW_PREFIXES: readonly string[] = [
  "src/tools/grep/",
  "src/tools/glob/",
  "src/screen/tool-views/",
  "src/tools/kit/meta/",
]

export const STAGE0_TOOL_VIEW_RATCHET_BASELINE: ReadonlySet<string> = new Set([
  "src/boot/main/interactiveLaunch.ts",
  "src/permissions/cards/ConsentFileEditDiff.tsx",
  "src/permissions/cards/FallbackPermissionRequest.tsx",
  "src/permissions/cards/PermissionRequest.tsx",
  "src/permissions/cards/apollo-review/ApolloReviewPermissionRequest.tsx",
  "src/permissions/cards/ask-user-question/PreviewQuestionView.tsx",
  "src/permissions/cards/ask-user-question/QuestionPermissionRequest.tsx",
  "src/permissions/cards/ask-user-question/QuestionView.tsx",
  "src/permissions/cards/ask-user-question/askUserQuestionParts.tsx",
  "src/permissions/cards/ask-user-question/previewQuestionBody.tsx",
  "src/permissions/cards/bash/ShellPermissionRequest.tsx",
  "src/permissions/cards/change-set/ChangeSetPermissionRequest.tsx",
  "src/permissions/cards/computer/ComputerPermissionRequest.tsx",
  "src/permissions/cards/file-dialog/FilePermissionDialog.tsx",
  "src/permissions/cards/file-edit/FileEditPermissionRequest.tsx",
  "src/permissions/cards/file-write/FileWritePermissionRequest.tsx",
  "src/permissions/cards/memory-rule/MemoryRulePermissionRequest.tsx",
  "src/permissions/cards/notebook-edit/NotebookEditDiff.tsx",
  "src/permissions/cards/notebook-edit/NotebookEditPermissionRequest.tsx",
  "src/permissions/cards/powershell/PowerShellPermissionRequest.tsx",
  "src/permissions/cards/rule-manager/PermissionRuleInput.tsx",
  "src/permissions/cards/sed-edit/SedEditPermissionRequest.tsx",
  "src/permissions/cards/skill/SkillPermissionRequest.tsx",
  "src/permissions/cards/web-fetch/WebFetchPermissionRequest.tsx",
  "src/screen/agents/ColorPicker.tsx",
  "src/screen/agents/ToolSelector.tsx",
  "src/screen/agents/studio/AgentStudio.tsx",
  "src/screen/agents/studio/StudioEditor.tsx",
  "src/screen/agents/studio/studioEditorView.tsx",
  "src/screen/agents/useAgentsChange.ts",
  "src/screen/boot-face/BootAgentsScreen.tsx",
  "src/screen/boot-face/agents/actions.ts",
  "src/screen/boot-face/agents/face.ts",
  "src/screen/boot-face/agents/useAgentDefinitions.ts",
  "src/screen/chat/ChatKeys.tsx",
  "src/screen/chat/MercuryTurnRollup.tsx",
  "src/screen/chat/interruptKeys.ts",
  "src/screen/chat/useChatTools.ts",
  "src/screen/cockpit-gauges/daemonSnapshot.ts",
  "src/screen/cockpit-gauges/substrateSnapshot.ts",
  "src/screen/composer/useCrewBanner.ts",
  "src/screen/concourse/SessionMirror.tsx",
  "src/screen/copyedit/CopyeditPanel.tsx",
  "src/screen/copyedit/copyeditFacts.ts",
  "src/screen/copyedit/copyeditRows.ts",
  "src/screen/messages-list/useRowExpansion.ts",
  "src/screen/messages/AssistantToolUseMessage.tsx",
  "src/screen/messages/AttachmentMessage.tsx",
  "src/screen/messages/DiagnosticsDisplay.tsx",
  "src/screen/messages/FoldStatusRow.tsx",
  "src/screen/messages/FoldSummary.tsx",
  "src/screen/messages/MercuryFoldSummary.tsx",
  "src/screen/messages/SystemAPIErrorMessage.tsx",
  "src/screen/messages/SystemTextMessage.tsx",
  "src/screen/messages/UserBashOutputMessage.tsx",
  "src/screen/messages/UserLocalCommandOutputMessage.tsx",
  "src/screen/messages/UserTextMessage.tsx",
  "src/screen/messages/collapseReadSearch.ts",
  "src/screen/messages/user-tool-result/RejectedToolUseMessage.tsx",
  "src/screen/messages/user-tool-result/UserToolResultMessage.tsx",
  "src/screen/messages/user-tool-result/UserToolSuccessMessage.tsx",
  "src/screen/messages/user-tool-result/useGetToolFromMessages.tsx",
  "src/screen/rewind-picker/stats.ts",
  "src/screen/session-chooser/SessionPreview.tsx",
  "src/screen/settings/config/configRowsCrew.tsx",
  "src/screen/settings/config/configRowsView.tsx",
  "src/screen/shell-output/OutputLine.tsx",
  "src/screen/shell-output/ShellLiveTail.tsx",
  "src/screen/shell-output/ShellProgressMessage.tsx",
  "src/screen/tasks/CrewmateDetailDialog.tsx",
  "src/tools/apollo-review/ApolloReviewTool.tsx",
  "src/tools/apollo-review/rows.tsx",
  "src/tools/aseprite/rows.tsx",
  "src/tools/ask-question/AskUserQuestionTool.tsx",
  "src/tools/ast-edit/rows.tsx",
  "src/tools/ast-search/rows.tsx",
  "src/tools/browser/rows.tsx",
  "src/tools/change-set/rows.tsx",
  "src/tools/checkpoint/CheckpointTool.tsx",
  "src/tools/checkpoint/contextOnlyTool.tsx",
  "src/tools/computer/operatorPause.ts",
  "src/tools/computer/rows.tsx",
  "src/tools/crewmate/CrewmateProgressLine.tsx",
  "src/tools/crewmate/CrewmateTool.tsx",
  "src/tools/crewmate/call/call.ts",
  "src/tools/crewmate/crewmateDoctrine.ts",
  "src/tools/crewmate/foregroundExecution.tsx",
  "src/tools/crewmate/rows.tsx",
  "src/tools/cron/rows.tsx",
  "src/tools/debug/rows.tsx",
  "src/tools/edit/EditDiff.tsx",
  "src/tools/edit/EditUpdatedMessage.tsx",
  "src/tools/edit/rows.tsx",
  "src/tools/enter-worktree/rows.tsx",
  "src/tools/eval/rows.tsx",
  "src/tools/exit-worktree/rows.tsx",
  "src/tools/git/rows.tsx",
  "src/tools/inspect/rows.tsx",
  "src/tools/journal/rows.tsx",
  "src/tools/journey/rows.tsx",
  "src/tools/kit/FallbackToolUseErrorMessage.tsx",
  "src/tools/kit/FallbackToolUseRejectedMessage.tsx",
  "src/tools/kit/FilePathLink.tsx",
  "src/tools/kit/InlineChangeView.tsx",
  "src/tools/kit/MessageResponse.tsx",
  "src/tools/kit/bridgeToolRows.tsx",
  "src/tools/kit/toolResultSummary.ts",
  "src/tools/kit/useMergedTools.ts",
  "src/tools/launch/rows.tsx",
  "src/tools/list-mcp-resources/rows.tsx",
  "src/tools/lsp/rows.tsx",
  "src/tools/mcp/rows.tsx",
  "src/tools/memory/rows.tsx",
  "src/tools/notebook-edit/NotebookEditRejectedMessage.tsx",
  "src/tools/notebook-edit/rows.tsx",
  "src/tools/powershell/PowerShellTool.tsx",
  "src/tools/powershell/rows.tsx",
  "src/tools/read-mcp-resource/rows.tsx",
  "src/tools/read/rows.tsx",
  "src/tools/record-convention/rows.tsx",
  "src/tools/resume-crewmate/rows.tsx",
  "src/tools/rewind/RewindTool.tsx",
  "src/tools/schedule-wakeup/rows.tsx",
  "src/tools/service/rows.tsx",
  "src/tools/shell/BashTool.tsx",
  "src/tools/shell/BashToolResultMessage.tsx",
  "src/tools/shell/rows.tsx",
  "src/tools/skill/SkillTool.ts",
  "src/tools/skill/rows.tsx",
  "src/tools/sleep/SleepTool.tsx",
  "src/tools/sleep/newInputWatch.ts",
  "src/tools/structure/rows.tsx",
  "src/tools/structured-output/StructuredOutputTool.ts",
  "src/tools/task-stop/rows.tsx",
  "src/tools/test/rows.tsx",
  "src/tools/testing-permission/TestingPermissionTool.tsx",
  "src/tools/tool-search/prompt.ts",
  "src/tools/transaction/rows.tsx",
  "src/tools/video/VideoTool.tsx",
  "src/tools/video/VideoToolResult.tsx",
  "src/tools/web-fetch/rows.tsx",
  "src/tools/web-search/rows.tsx",
  "src/tools/write/FileEditToolUseRejectedMessage.tsx",
  "src/tools/write/SqliteDeletePermissionRequest.tsx",
  "src/tools/write/rows.tsx"
])
