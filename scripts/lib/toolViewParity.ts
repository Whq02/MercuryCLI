import { statSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..')
const SRC_ROOT = resolve(REPO_ROOT, 'src')

const ALLOWED_TOOL_LEAVES_RE =
  /^src\/tools\/kit\/(?:names\/[^/]+|meta\/[^/]+|toolMeta|toolLimits|tool|toolUseIds|toolErrors|toolErrorReason|toolTable|commandDisplay|truncatedOutput|shellTools|toolProgress|pathPrefix|readResolvedNames|sqliteRowTarget|waitCeiling)(?:\.[cm]?[jt]sx?)?$/

const REACT_OR_YOGA_SPEC_RE = /^(?:react|react-reconciler|ink|yoga)(?:\/|$|-)/

const OPTIONAL_TOOL_UI_KEYS = [
  'renderGroupedToolUse',
  'renderToolUseTag',
  'settledToolUseHead',
  'renderCompactSummary',
  'userFacingNameBackgroundColor',
  'isResultTruncated',
] as const

const MIGRATED_TOOL_DIRS_RE =
  /^src\/tools\/(?:grep|glob|read|edit|write|notebook-edit|shell|powershell|monitor|task-stop|web-fetch|web-search|list-mcp-resources|read-mcp-resource|enter-worktree|exit-worktree|schedule-wakeup|debug|test|launch|service|inspect|journey|transaction|journal|structure|ast-edit|git|browser|record-convention|memory|cron|aseprite|checkpoint|rewind|sleep|testing-permission|structured-output|video|apollo-review|ast-search)\//
const MIGRATED_PERMISSION_CARDS: readonly string[] = [
  'src/permissions/cards/filesystem/FilesystemPermissionRequest.tsx',
  'src/permissions/cards/file-edit/FileEditPermissionRequest.tsx',
  'src/permissions/cards/file-write/FileWritePermissionRequest.tsx',
  'src/permissions/cards/file-write/WriteDiff.tsx',
  'src/permissions/cards/file-write/SqliteDeletePermissionRequest.tsx',
  'src/permissions/cards/notebook-edit/NotebookEditPermissionRequest.tsx',
  'src/permissions/cards/notebook-edit/NotebookEditDiff.tsx',
  'src/permissions/cards/bash/ShellPermissionRequest.tsx',
  'src/permissions/cards/bash/shellAskOptions.tsx',
  'src/permissions/cards/powershell/PowerShellPermissionRequest.tsx',
  'src/permissions/cards/powershell/powershellAskOptions.tsx',
  'src/permissions/cards/sed-edit/SedEditPermissionRequest.tsx',
  'src/permissions/cards/web-fetch/WebFetchPermissionRequest.tsx',
  'src/permissions/cards/git/GitPermissionRequest.tsx',
  'src/permissions/cards/browser/BrowserPermissionRequest.tsx',
  'src/permissions/cards/record-convention/RecordConventionPermissionRequest.tsx',
  'src/permissions/cards/memory-rule/MemoryRulePermissionRequest.tsx',
  'src/permissions/cards/apollo-review/ApolloReviewPermissionRequest.tsx',
]

const MIGRATED_VIEW_FILES_RE =
  /^src\/screen\/tool-views\/(?:(?:grep|glob|read|edit|write|notebookEdit|bash|powershell|monitor|taskStop|webFetch|webSearch|listMcpResources|readMcpResource|enterWorktree|exitWorktree|scheduleWakeup|debug|test|launch|service|inspect|journey|transaction|journal|structure|astEdit|git|browser|recordConvention|memory|cron|aseprite|checkpoint|rewind|sleep|testingPermission|structuredOutput|video|apolloReview|astSearch)\.tsx|kit\/(?:EditDiff|EditUpdatedMessage|FileEditToolUseRejectedMessage|NotebookEditRejectedMessage|BashToolResultMessage)\.tsx)$/
const PRE_EXISTING_PLATFORM_SCREEN_UTILITIES: ReadonlySet<string> = new Set([
  'src/screen/cockpit/critterData.ts',
  'src/screen/cockpit/uiClock.ts',
  'src/screen/composer/input-core/command-queue.ts',
  'src/screen/messages/displayTags.ts',
  'src/screen/renderer/cell-grid.ts',
  'src/screen/renderer/colorize.ts',
  'src/screen/renderer/instances.ts',
  'src/screen/renderer/launcherAltHold.ts',
  'src/screen/renderer/line-width-cache.ts',
  'src/screen/renderer/recent-cache.ts',
  'src/screen/renderer/root/teardown.ts',
  'src/screen/renderer/root/terminalModeLedger.ts',
  'src/screen/renderer/stringWidth.ts',
  'src/screen/renderer/terminal-session/capabilities.ts',
  'src/screen/renderer/terminal-session/terminalTextCells.ts',
  'src/screen/renderer/termio/ansi.ts',
  'src/screen/renderer/termio/clipboardFile.ts',
  'src/screen/renderer/termio/csi.ts',
  'src/screen/renderer/termio/dec.ts',
  'src/screen/renderer/termio/osc.ts',
  'src/screen/renderer/warn.ts',
  'src/screen/renderer/wrap-text.ts',
  'src/screen/renderer/wrapAnsi.ts',
  'src/screen/theme/glyphs.ts',
  'src/screen/theme/mercuryPalette.ts',
  'src/screen/theme/mercuryTokens.ts',
  'src/screen/theme/storedThemeSetting.ts',
  'src/screen/theme/systemTheme.ts',
  'src/screen/theme/theme.ts',
  'src/screen/widgets/sessionAccentState.ts',
  'src/screen/widgets/signInPageLook.ts',
])

function toRepoRel(path: string): string {
  const norm = path.replace(/\\/g, '/')
  const rootNorm = REPO_ROOT.replace(/\\/g, '/') + '/'
  if (norm.startsWith(rootNorm)) return norm.slice(rootNorm.length)
  const idx = norm.lastIndexOf('/src/')
  return idx >= 0 ? norm.slice(idx + 1) : norm
}

function probeSrcFile(base: string): string | null {
  const candidates = [
    base,
    base + '.ts',
    base + '.tsx',
    base + '.js',
    base + '.mjs',
    base + '/index.ts',
    base + '/index.tsx',
    base + '/index.js',
    base.replace(/\.js$/, '.ts'),
    base.replace(/\.js$/, '.tsx'),
  ]
  for (const candidate of candidates) {
    try {
      if (statSync(candidate).isFile()) return candidate
    } catch {
    }
  }
  return null
}

export async function analyzeReachabilityGraph(entrypoints: readonly string[]): Promise<{
  reachableFrom: (entryRel: string) => {
    inputs: string[]
    externalImports: Array<{ from: string; spec: string }>
    chainTo: (targetRel: string) => string
  }
  directImportsByFile: Map<string, string[]>
  buildError?: string
}> {
  const result = await Bun.build({
    entrypoints: entrypoints.map(e => join(REPO_ROOT, e)),
    target: 'node',
    format: 'esm',
    packages: 'external',
    write: false,
    metafile: true,
    plugins: [
      {
        name: 'mercury-src-alias',
        setup(build) {
          build.onResolve({ filter: /^src\// }, args => {
            const found = probeSrcFile(resolve(SRC_ROOT, args.path.slice('src/'.length)))
            return found ? { path: found } : undefined
          })
        },
      },
    ],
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
  const emptyReachable = () => ({
    inputs: [] as string[],
    externalImports: [] as Array<{ from: string; spec: string }>,
    chainTo: (targetRel: string) => targetRel,
  })
  if (!result.success) {
    const msgs = result.logs.map((l: { message: string }) => l.message).join('; ')
    return {
      reachableFrom: emptyReachable,
      directImportsByFile: new Map(),
      buildError: `multi-entry Bun.build failed (${entrypoints.length} entries): ${msgs}`,
    }
  }
  const metafile = result.metafile as {
    inputs?: Record<string, { imports?: Array<{ path: string; external?: boolean }> }>
  } | undefined
  if (!metafile?.inputs) {
    return {
      reachableFrom: emptyReachable,
      directImportsByFile: new Map(),
      buildError: `multi-entry Bun.build returned no metafile.inputs`,
    }
  }
  const directImportsByFile = new Map<string, string[]>()
  const traversalEdgesByFile = new Map<string, string[]>()
  const externalImportsByFile = new Map<string, string[]>()
  const entrySet = new Set(entrypoints)
  const isStrictEdgeSource = (rel: string): boolean =>
    entrySet.has(rel) ||
    MIGRATED_TOOL_DIRS_RE.test(rel) ||
    rel.startsWith('src/screen/tool-views/') ||
    rel.startsWith('src/tools/kit/meta/')
  for (const [rawPath, info] of Object.entries(metafile.inputs)) {
    const rel = toRepoRel(rawPath)
    const allEdges: string[] = []
    const walkEdges: string[] = []
    const exts: string[] = []
    const strictSource = isStrictEdgeSource(rel)
    for (const imp of info.imports ?? []) {
      const kind = (imp as { kind?: string }).kind
      if (imp.external) {
        exts.push(imp.path)
      } else {
        const target = toRepoRel(imp.path)
        allEdges.push(target)
        if (strictSource || kind === 'import-statement') {
          walkEdges.push(target)
        }
      }
    }
    directImportsByFile.set(rel, allEdges)
    traversalEdgesByFile.set(rel, walkEdges)
    if (exts.length > 0) externalImportsByFile.set(rel, exts)
  }
  const reachableFrom = (entryRel: string) => {
    const parent = new Map<string, string | null>([[entryRel, null]])
    const queue = [entryRel]
    const externalImports: Array<{ from: string; spec: string }> = []
    for (let i = 0; i < queue.length; i++) {
      const cur = queue[i]!
      const exts = externalImportsByFile.get(cur)
      if (exts) {
        for (const spec of exts) externalImports.push({ from: cur, spec })
      }
      const nexts = traversalEdgesByFile.get(cur)
      if (!nexts) continue
      for (const next of nexts) {
        if (!parent.has(next)) {
          parent.set(next, cur)
          queue.push(next)
        }
      }
    }
    const chainTo = (targetRel: string): string => {
      if (!parent.has(targetRel)) return targetRel
      const parts: string[] = []
      let cur: string | null | undefined = targetRel
      while (cur) {
        parts.unshift(cur)
        cur = parent.get(cur)
      }
      return parts.join(' -> ')
    }
    return { inputs: [...parent.keys()], externalImports, chainTo }
  }
  return { reachableFrom, directImportsByFile }
}

export async function checkToolViewContract(): Promise<{
  checkedViews: number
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
  const { getAllDeclaredTools } = await import('../../src/tools/kit/toolList.js')
  const {
    buildToolViewIndex,
    findRegisteredToolView,
    findToolView,
    registeredToolViews,
    viewMethodOf,
    viewUserFacingName,
  } = await import('../../src/screen/tool-views/registry.js')
  const { grepToolView } = await import('../../src/screen/tool-views/grep.js')

  const failures: string[] = []
  const declaredByName = new Map(getAllDeclaredTools().map(tool => [tool.name, tool]))
  const views = registeredToolViews()

  for (const [label, fn] of [
    ['duplicate exact view name', () => buildToolViewIndex([grepToolView, { name: 'Grep' }])],
    ['case-folded view collision', () => buildToolViewIndex([grepToolView, { name: 'grep' }])],
    ['alias view collision', () => buildToolViewIndex([grepToolView, { name: 'Other', aliases: ['GREP'] }])],
  ] as const) {
    let threw = false
    try {
      fn()
    } catch {
      threw = true
    }
    if (!threw) failures.push(`fail-fast registration did not throw on ${label}`)
  }

  const strippedDynamicCases = [
    {
      label: 'dynamic MCP tool',
      tool: { name: 'mcp__github__search', isMcp: true, userFacingName: () => 'github - search (MCP)' },
      expectedName: 'github - search (MCP)',
      useInput: { query: 'mercury' },
      expectedUseContains: 'query: "mercury"',
      resultInput: 'ok result',
    },
    {
      label: 'absentToolShim',
      tool: { name: 'legacy_removed_tool', isMcp: true, userFacingName: () => 'legacy_removed_tool' },
      expectedName: 'legacy_removed_tool',
      useInput: { file: 'a.ts' },
      expectedUseContains: 'file: "a.ts"',
      resultInput: 'old output',
    },
    {
      label: 'agyStepTool',
      tool: { name: 'agy', isMcp: true, userFacingName: () => "Google's agy" },
      expectedName: "Google's agy",
      useInput: { title: 'Run step' },
      expectedUseContains: 'title: "Run step"',
      resultInput: 'done',
    },
    {
      label: 'CrewBoard',
      tool: { name: 'CrewBoard' },
      expectedName: 'CrewBoard',
      useInput: { op: 'read' },
      expectedUseContains: 'read',
      resultInput: { events: [] },
    },
  ]
  for (const c of strippedDynamicCases) {
    const v = findToolView(c.tool)
    if (viewUserFacingName(c.tool as never, c.useInput) !== c.expectedName) {
      failures.push(`${c.label}: viewUserFacingName returned "${viewUserFacingName(c.tool as never, c.useInput)}" expected "${c.expectedName}"`)
    }
    const rUse = viewMethodOf(c.tool as never, 'renderToolUseMessage')
    const rRes = viewMethodOf(c.tool as never, 'renderToolResultMessage')
    if (typeof rUse !== 'function' || typeof rRes !== 'function' || typeof v.renderToolUseMessage !== 'function' || typeof v.renderToolResultMessage !== 'function') {
      failures.push(`${c.label}: findToolView/viewMethodOf returned missing drawing methods on stripped tool`)
      continue
    }
    const renderedUse = String(rUse(c.useInput, { verbose: false }) ?? '')
    if (!renderedUse.includes(c.expectedUseContains)) {
      failures.push(`${c.label}: stripped renderToolUseMessage returned "${renderedUse}", expected to include "${c.expectedUseContains}"`)
    }
    const renderedRes = rRes(c.resultInput, [], { verbose: false })
    if (renderedRes === null || renderedRes === undefined) {
      failures.push(`${c.label}: stripped renderToolResultMessage returned null/undefined`)
    }
  }
  if (findRegisteredToolView('mcp__github__search') !== undefined) {
    failures.push('findRegisteredToolView unexpectedly matched unregistered MCP tool')
  }

  for (const view of views) {
    const live = declaredByName.get(view.name)
    if (!live) {
      failures.push(`registered ToolView "${view.name}" matches no declared tool in getAllDeclaredTools()`)
      continue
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
    const members = live as unknown as Record<string, unknown>
    for (const [key, sentinel] of Object.entries(DEFAULT_TOOL_RENDERERS)) {
      if (members[key] !== sentinel) {
        failures.push(`${view.name}.${key} is not the buildTool default: a tool with a registered view still attaches its own drawing member`)
      }
    }
    for (const key of OPTIONAL_TOOL_UI_KEYS) {
      if (members[key] !== undefined) {
        failures.push(`${view.name}.${key} is defined on the tool instead of living in its view`)
      }
    }
  }

  return { checkedViews: views.length, failures }
}

export async function checkToolViewReachability(): Promise<{
  graphChecked: number
  failures: string[]
}> {
  const failures: string[] = []
  const strictTools = [
    'src/tools/grep/GrepTool.ts',
    'src/tools/glob/GlobTool.ts',
    'src/tools/notebook-edit/NotebookEditTool.ts',
    'src/tools/list-mcp-resources/ListMcpResourcesTool.ts',
    'src/tools/read-mcp-resource/ReadMcpResourceTool.ts',
    'src/tools/enter-worktree/EnterWorktreeTool.ts',
    'src/tools/exit-worktree/ExitWorktreeTool.ts',
    'src/tools/schedule-wakeup/ScheduleWakeupTool.ts',
    'src/tools/debug/DebugTool.ts',
    'src/tools/test/TestTool.ts',
    'src/tools/service/ServiceTool.ts',
    'src/tools/journey/JourneyTool.ts',
    'src/tools/journal/JournalTool.ts',
    'src/tools/structure/StructureTool.ts',
    'src/tools/git/GitTool.ts',
    'src/tools/record-convention/RecordConventionTool.ts',
    'src/tools/cron/CronCreateTool.ts',
    'src/tools/cron/CronDeleteTool.ts',
    'src/tools/cron/CronListTool.ts',
    'src/tools/aseprite/AsepriteTool.ts',
    'src/tools/checkpoint/CheckpointTool.ts',
    'src/tools/rewind/RewindTool.ts',
    'src/tools/testing-permission/TestingPermissionTool.ts',
    'src/tools/structured-output/StructuredOutputTool.ts',
    'src/tools/apollo-review/ApolloReviewTool.ts',
    'src/tools/ast-search/AstSearchTool.ts',
  ] as const
  const ratchetedTools = [
    'src/tools/read/ReadTool.ts',
    'src/tools/edit/EditTool.ts',
    'src/tools/write/WriteTool.ts',
    'src/tools/shell/BashTool.ts',
    'src/tools/powershell/PowerShellTool.ts',
    'src/tools/monitor/MonitorTool.ts',
    'src/tools/task-stop/TaskStopTool.ts',
    'src/tools/web-fetch/WebFetchTool.ts',
    'src/tools/web-search/WebSearchTool.ts',
    'src/tools/web-search/ProviderSearchTool.ts',
    'src/tools/launch/LaunchTool.ts',
    'src/tools/inspect/InspectTool.ts',
    'src/tools/transaction/TransactionTool.ts',
    'src/tools/ast-edit/AstEditTool.ts',
    'src/tools/browser/BrowserTool.ts',
    'src/tools/memory/MemoryTools.ts',
    'src/tools/sleep/SleepTool.ts',
    'src/tools/video/VideoTool.ts',
  ] as const
  const cardEntries = [
    ...MIGRATED_PERMISSION_CARDS,
    'src/permissions/cards/file-dialog/FilePermissionDialog.tsx',
    'src/permissions/cards/ConsentFileEditDiff.tsx',
  ] as const
  const allGraphEntries = [
    'src/screen/tool-views/registry.ts',
    'src/tools/kit/toolMeta.ts',
    ...strictTools,
    ...ratchetedTools,
    ...cardEntries,
    'src/permissions/cards/PermissionRequest.tsx',
  ] as const

  const graph = await analyzeReachabilityGraph(allGraphEntries)
  if (graph.buildError) {
    failures.push(graph.buildError)
    return { graphChecked: allGraphEntries.length, failures }
  }

  const regGraph = graph.reachableFrom('src/screen/tool-views/registry.ts')
  const leakedToolFiles = regGraph.inputs.filter(
    p => p.startsWith('src/tools/') && !ALLOWED_TOOL_LEAVES_RE.test(p),
  )
  if (leakedToolFiles.length > 0) {
    failures.push(
      `src/screen/tool-views/registry.ts transitively reaches non-leaf tool files: ${leakedToolFiles.join(', ')}`,
    )
  }

  const metaGraph = graph.reachableFrom('src/tools/kit/toolMeta.ts')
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

  const MIGRATED_TOOL_SCREEN_EXCEPTIONS: Readonly<Record<string, readonly string[]>> = {
    'src/tools/read/ReadTool.ts': [
      'src/screen/app-state/AppStateStore.ts',
      'src/screen/cockpit-gauges/quota.ts',
      'src/screen/cockpit/crewmateWords.ts',
      'src/screen/cockpit/gitSnapshot.ts',
      'src/screen/cockpit/runtimePosture.ts',
      'src/screen/cockpit/types.ts',
      'src/screen/messages-list/chatRowOrder.ts',
      'src/screen/messages-list/streamToScreen.ts',
      'src/screen/messages/savedCloseNote.ts',
      'src/screen/prompt-suggestion/speculation.ts',
    ],
    'src/tools/edit/EditTool.ts': [
      'src/screen/app-state/AppStateStore.ts',
      'src/screen/cockpit/crewmateWords.ts',
      'src/screen/cockpit/runtimePosture.ts',
      'src/screen/messages-list/chatRowOrder.ts',
      'src/screen/messages-list/streamToScreen.ts',
      'src/screen/prompt-suggestion/speculation.ts',
    ],
    'src/tools/write/WriteTool.ts': [
      'src/screen/app-state/AppStateStore.ts',
      'src/screen/cockpit/crewmateWords.ts',
      'src/screen/cockpit/runtimePosture.ts',
      'src/screen/messages-list/chatRowOrder.ts',
      'src/screen/messages-list/streamToScreen.ts',
      'src/screen/prompt-suggestion/speculation.ts',
    ],
    'src/tools/shell/BashTool.ts': [
      'src/screen/app-state/AppStateStore.ts',
      'src/screen/cockpit/crewmateWords.ts',
      'src/screen/prompt-suggestion/speculation.ts',
    ],
    'src/tools/powershell/PowerShellTool.ts': [
      'src/screen/app-state/AppStateStore.ts',
      'src/screen/cockpit/crewmateWords.ts',
      'src/screen/prompt-suggestion/speculation.ts',
    ],
    'src/tools/monitor/MonitorTool.ts': [
      'src/screen/app-state/AppStateStore.ts',
      'src/screen/cockpit/crewmateWords.ts',
      'src/screen/cockpit/runtimePosture.ts',
      'src/screen/messages-list/chatRowOrder.ts',
      'src/screen/messages-list/streamToScreen.ts',
      'src/screen/messages/savedCloseNote.ts',
      'src/screen/prompt-suggestion/speculation.ts',
    ],
    'src/tools/task-stop/TaskStopTool.ts': [
      'src/screen/app-state/AppStateStore.ts',
      'src/screen/cockpit/crewmateWords.ts',
      'src/screen/cockpit/runtimePosture.ts',
      'src/screen/messages-list/chatRowOrder.ts',
      'src/screen/messages-list/streamToScreen.ts',
      'src/screen/messages/savedCloseNote.ts',
      'src/screen/prompt-suggestion/speculation.ts',
    ],
    'src/tools/web-fetch/WebFetchTool.ts': [
      'src/screen/cockpit-gauges/quota.ts',
      'src/screen/cockpit/runtimePosture.ts',
      'src/screen/messages-list/chatRowOrder.ts',
      'src/screen/messages-list/streamToScreen.ts',
    ],
    'src/tools/web-search/WebSearchTool.ts': [
      'src/screen/cockpit/runtimePosture.ts',
      'src/screen/messages-list/chatRowOrder.ts',
      'src/screen/messages-list/streamToScreen.ts',
    ],
    'src/tools/web-search/ProviderSearchTool.ts': [
      'src/screen/cockpit/runtimePosture.ts',
      'src/screen/messages-list/chatRowOrder.ts',
      'src/screen/messages-list/streamToScreen.ts',
    ],
    'src/tools/launch/LaunchTool.ts': [
      'src/screen/cockpit/runtimePosture.ts',
    ],
    'src/tools/inspect/InspectTool.ts': [
      'src/screen/cockpit-gauges/quota.ts',
      'src/screen/cockpit/gitSnapshot.ts',
      'src/screen/cockpit/runtimePosture.ts',
      'src/screen/cockpit/types.ts',
      'src/screen/messages-list/chatRowOrder.ts',
      'src/screen/messages-list/streamToScreen.ts',
      'src/screen/messages/savedCloseNote.ts',
    ],
    'src/tools/transaction/TransactionTool.ts': [
      'src/screen/cockpit-gauges/quota.ts',
      'src/screen/cockpit/gitSnapshot.ts',
      'src/screen/cockpit/runtimePosture.ts',
      'src/screen/cockpit/types.ts',
      'src/screen/messages-list/chatRowOrder.ts',
      'src/screen/messages-list/streamToScreen.ts',
      'src/screen/messages/savedCloseNote.ts',
    ],
    'src/tools/ast-edit/AstEditTool.ts': [
      'src/screen/app-state/AppStateStore.ts',
      'src/screen/cockpit/crewmateWords.ts',
      'src/screen/cockpit/runtimePosture.ts',
      'src/screen/messages-list/chatRowOrder.ts',
      'src/screen/messages-list/streamToScreen.ts',
      'src/screen/prompt-suggestion/speculation.ts',
    ],
    'src/tools/browser/BrowserTool.ts': [
      'src/screen/app-state/AppStateStore.ts',
      'src/screen/cockpit-gauges/quota.ts',
      'src/screen/cockpit/crewmateWords.ts',
      'src/screen/cockpit/gitSnapshot.ts',
      'src/screen/cockpit/runtimePosture.ts',
      'src/screen/cockpit/types.ts',
      'src/screen/messages-list/chatRowOrder.ts',
      'src/screen/messages-list/streamToScreen.ts',
      'src/screen/messages/savedCloseNote.ts',
      'src/screen/prompt-suggestion/speculation.ts',
    ],
    'src/tools/memory/MemoryTools.ts': [
      'src/screen/cockpit/runtimePosture.ts',
      'src/screen/messages-list/chatRowOrder.ts',
      'src/screen/messages-list/streamToScreen.ts',
    ],
    'src/tools/sleep/SleepTool.ts': [
      'src/screen/cockpit/runtimePosture.ts',
    ],
    'src/tools/video/VideoTool.ts': [
      'src/screen/app-state/AppStateStore.ts',
      'src/screen/cockpit-gauges/quota.ts',
      'src/screen/cockpit/crewmateWords.ts',
      'src/screen/cockpit/gitSnapshot.ts',
      'src/screen/cockpit/runtimePosture.ts',
      'src/screen/cockpit/types.ts',
      'src/screen/messages-list/chatRowOrder.ts',
      'src/screen/messages-list/streamToScreen.ts',
      'src/screen/messages/savedCloseNote.ts',
      'src/screen/prompt-suggestion/speculation.ts',
    ],
  }

  for (const toolEntry of [...strictTools, ...ratchetedTools] as const) {
    const isStrict = (strictTools as readonly string[]).includes(toolEntry)
    const toolGraph = graph.reachableFrom(toolEntry)
    const reachedSet = new Set(toolGraph.inputs)
    const leakedReact = toolGraph.externalImports.filter(e => REACT_OR_YOGA_SPEC_RE.test(e.spec))
    if (leakedReact.length > 0) {
      failures.push(
        `${toolEntry} transitively imports React/Ink/Yoga: ${leakedReact.map(e => `${toolGraph.chainTo(e.from)} -> ${e.spec}`).join('; ')}`,
      )
    }
    const leakedPermCards = toolGraph.inputs.filter(p => p.startsWith('src/permissions/cards/'))
    if (leakedPermCards.length > 0) {
      failures.push(
        `${toolEntry} transitively reaches permission cards: ${leakedPermCards.map(p => toolGraph.chainTo(p)).join('; ')}`,
      )
    }
    const leakedMigratedViews = toolGraph.inputs.filter(p => MIGRATED_VIEW_FILES_RE.test(p))
    if (leakedMigratedViews.length > 0) {
      failures.push(
        `${toolEntry} transitively reaches migrated view files: ${leakedMigratedViews.map(p => toolGraph.chainTo(p)).join('; ')}`,
      )
    }
    const leakedTsx = isStrict ? toolGraph.inputs.filter(p => p.endsWith('.tsx')) : []
    if (leakedTsx.length > 0) {
      failures.push(
        `${toolEntry} transitively reaches forbidden .tsx files: ${leakedTsx.map(p => toolGraph.chainTo(p)).join('; ')}`,
      )
    }
    const allowedScreen = new Set(MIGRATED_TOOL_SCREEN_EXCEPTIONS[toolEntry] ?? [])
    const leakedScreen = toolGraph.inputs.filter(
      p => p.startsWith('src/screen/') && !PRE_EXISTING_PLATFORM_SCREEN_UTILITIES.has(p) && !allowedScreen.has(p),
    )
    if (leakedScreen.length > 0) {
      failures.push(
        `${toolEntry} transitively reaches forbidden src/screen/ modules: ${leakedScreen.map(p => toolGraph.chainTo(p)).join('; ')}`,
      )
    }
    const staleScreen = [...allowedScreen].filter(p => !reachedSet.has(p))
    if (staleScreen.length > 0) {
      failures.push(
        `${toolEntry} has stale MIGRATED_TOOL_SCREEN_EXCEPTIONS entries (remove cured edges): ${staleScreen.join(', ')}`,
      )
    }
  }

  for (const cardEntry of cardEntries) {
    const cardGraph = graph.reachableFrom(cardEntry)
    const leakedMigrated = cardGraph.inputs.filter(p => MIGRATED_TOOL_DIRS_RE.test(p))
    if (leakedMigrated.length > 0) {
      failures.push(`${cardEntry} transitively reaches migrated tools: ${leakedMigrated.join(', ')}`)
    }
  }

  const directPermImports = graph.directImportsByFile.get('src/permissions/cards/PermissionRequest.tsx') ?? []
  const leakedDirect = directPermImports.filter(p => MIGRATED_TOOL_DIRS_RE.test(p))
  if (leakedDirect.length > 0) {
    failures.push(
      `src/permissions/cards/PermissionRequest.tsx directly imports migrated tools: ${leakedDirect.join(', ')}`,
    )
  }

  return { graphChecked: allGraphEntries.length, failures }
}
