import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { TOOL_CARD_COVERAGE_EXCEPTIONS } from '../ui/toolCardCoverageExceptions.ts'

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

const MIGRATED_READ_ONLY_EXPECTATIONS: Readonly<Record<string, Array<{ input: Record<string, unknown>; expected: boolean }>>> = {
  Grep: [{ input: { pattern: 'findToolView' }, expected: true }],
  Glob: [{ input: { pattern: 'src/**/*.tsx' }, expected: true }],
  Read: [{ input: { file_path: '/workspace/demo-repo/src/index.ts' }, expected: true }],
  Edit: [{ input: { file_path: '/workspace/demo-repo/src/index.ts', old_string: 'a', new_string: 'b' }, expected: false }],
  Write: [{ input: { file_path: '/workspace/demo-repo/src/index.ts', content: 'x' }, expected: false }],
  NotebookEdit: [{ input: { notebook_path: '/workspace/demo-repo/nb.ipynb', new_source: 'x' }, expected: false }],
  Bash: [{ input: { command: 'rm -rf /tmp/demo' }, expected: false }],
  PowerShell: [{ input: { command: 'Remove-Item foo.txt' }, expected: false }],
  Monitor: [{ input: { command: 'tail -f app.log', description: 'logs' }, expected: false }],
  TaskStop: [{ input: { task_id: 'b1' }, expected: false }],
  WebFetch: [{ input: { url: 'https://example.com', prompt: 'summary' }, expected: true }],
  WebSearch: [{ input: { query: 'mercury cli' }, expected: true }],
  ProviderSearch: [{ input: { query: 'mercury cli' }, expected: true }],
  ListMcpResources: [{ input: { server: 'docs' }, expected: true }],
  ReadMcpResource: [{ input: { server: 'docs', uri: 'docs://index' }, expected: true }],
  EnterWorktree: [{ input: { name: 'demo' }, expected: false }],
  ExitWorktree: [{ input: { action: 'keep' }, expected: false }],
  ScheduleWakeup: [{ input: { delaySeconds: 60, prompt: 'check status' }, expected: false }],
  Debug: [
    { input: { op: 'status' }, expected: true },
    { input: { op: 'launch', program: '/workspace/demo-repo/src/index.ts' }, expected: false },
  ],
  Test: [
    { input: { op: 'report' }, expected: true },
    { input: { op: 'run', path: 'tests/unit.test.ts' }, expected: false },
  ],
  Launch: [
    { input: { op: 'list' }, expected: true },
    { input: { op: 'run', profile: 'dev' }, expected: false },
  ],
  Service: [
    { input: { op: 'list' }, expected: true },
    { input: { op: 'start', name: 'api', command: 'node' }, expected: false },
  ],
  Inspect: [{ input: { ref: 'mercury://seat' }, expected: true }],
  Journey: [
    { input: { op: 'list' }, expected: true },
    { input: { op: 'run', objective: 'check', steps: [] }, expected: false },
  ],
  Transaction: [
    { input: { op: 'status' }, expected: true },
    { input: { op: 'finish', verdict: 'completed' }, expected: false },
  ],
  Journal: [{ input: { entry: 'note' }, expected: false }],
  Structure: [
    { input: { op: 'query', select: 'function' }, expected: true },
    { input: { op: 'apply', previewId: 'sp-1' }, expected: false },
  ],
  AstEdit: [
    { input: { pattern: 'a($X)', rewrite: 'b($X)', apply: false }, expected: true },
    { input: { pattern: 'a($X)', rewrite: 'b($X)', apply: true }, expected: false },
  ],
  Git: [
    { input: { op: 'status' }, expected: true },
    { input: { op: 'apply', planId: 'gp-1' }, expected: false },
  ],
  Browser: [
    { input: { op: 'status' }, expected: true },
    { input: { op: 'open', url: 'https://example.com' }, expected: false },
  ],
  RecordConvention: [{ input: { rule: 'Keep views pure' }, expected: false }],
  Retain: [{ input: { items: [{ content: 'note' }] }, expected: false }],
  Recall: [{ input: { query: 'note' }, expected: true }],
  Reflect: [{ input: { query: 'note' }, expected: true }],
  Correct: [{ input: { op: 'retract', id: 'seq:1', reason: 'stale' }, expected: false }],
  CronCreate: [{ input: { delayMinutes: 10, prompt: 'ping' }, expected: false }],
  CronDelete: [{ input: { id: '01234567' }, expected: false }],
  CronList: [{ input: {}, expected: true }],
  Aseprite: [
    { input: { op: 'status' }, expected: true },
    { input: { op: 'export', file: 'a.ase', output: 'a.png' }, expected: false },
  ],
  Checkpoint: [{ input: { goal: 'explore' }, expected: true }],
  Rewind: [{ input: { report: 'done' }, expected: true }],
  Sleep: [{ input: { seconds: 5 }, expected: true }],
  TestingPermission: [{ input: {}, expected: true }],
  StructuredOutput: [{ input: { ok: true }, expected: true }],
  Video: [{ input: { prompt: 'sunrise' }, expected: false }],
  ApolloReview: [{ input: { summary: 'spec' }, expected: false }],
  AstSearch: [{ input: { pattern: 'foo($A)' }, expected: true }],
}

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

const MIGRATED_PERMISSION_CARD_SET: ReadonlySet<string> = new Set(MIGRATED_PERMISSION_CARDS)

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

const COVERAGE_WRAPPERS: ReadonlySet<string> = new Set([
  'src/screen/messages/AssistantToolUseMessage.tsx',
  'src/screen/messages/user-tool-result/UserToolSuccessMessage.tsx',
  'src/screen/messages/user-tool-result/UserToolErrorMessage.tsx',
  'src/screen/messages/user-tool-result/UserToolRejectMessage.tsx',
  'src/screen/tasks/renderToolActivity.tsx',
  'src/screen/messages/collapsed-read-search/views.tsx',
])

function isCoverageTarget(file: string): boolean {
  return (
    /^src\/screen\/tool-views\/.+\.tsx$/.test(file) ||
    /^src\/tools\/[^/]+\/rows\.tsx$/.test(file) ||
    /^src\/permissions\/cards\/.+\.tsx$/.test(file) ||
    COVERAGE_WRAPPERS.has(file)
  )
}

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
  const { ReadTool } = await import('../../src/tools/read/ReadTool.js')
  const { EditTool } = await import('../../src/tools/edit/EditTool.js')
  const { WriteTool } = await import('../../src/tools/write/WriteTool.js')
  const { NotebookEditTool } = await import('../../src/tools/notebook-edit/NotebookEditTool.js')
  const { BashTool } = await import('../../src/tools/shell/BashTool.js')
  const { PowerShellTool } = await import('../../src/tools/powershell/PowerShellTool.js')
  const { MonitorTool } = await import('../../src/tools/monitor/MonitorTool.js')
  const { TaskStopTool } = await import('../../src/tools/task-stop/TaskStopTool.js')
  const { WebFetchTool } = await import('../../src/tools/web-fetch/WebFetchTool.js')
  const { WebSearchTool } = await import('../../src/tools/web-search/WebSearchTool.js')
  const { ProviderSearchTool } = await import('../../src/tools/web-search/ProviderSearchTool.js')
  const { ListMcpResourcesTool } = await import('../../src/tools/list-mcp-resources/ListMcpResourcesTool.js')
  const { ReadMcpResourceTool } = await import('../../src/tools/read-mcp-resource/ReadMcpResourceTool.js')
  const { EnterWorktreeTool } = await import('../../src/tools/enter-worktree/EnterWorktreeTool.js')
  const { ExitWorktreeTool } = await import('../../src/tools/exit-worktree/ExitWorktreeTool.js')
  const { ScheduleWakeupTool } = await import('../../src/tools/schedule-wakeup/ScheduleWakeupTool.js')
  const { DebugTool } = await import('../../src/tools/debug/DebugTool.js')
  const { TestTool } = await import('../../src/tools/test/TestTool.js')
  const { LaunchTool } = await import('../../src/tools/launch/LaunchTool.js')
  const { ServiceTool } = await import('../../src/tools/service/ServiceTool.js')
  const { InspectTool } = await import('../../src/tools/inspect/InspectTool.js')
  const { JourneyTool } = await import('../../src/tools/journey/JourneyTool.js')
  const { TransactionTool } = await import('../../src/tools/transaction/TransactionTool.js')
  const { JournalTool } = await import('../../src/tools/journal/JournalTool.js')
  const { StructureTool } = await import('../../src/tools/structure/StructureTool.js')
  const { AstEditTool } = await import('../../src/tools/ast-edit/AstEditTool.js')
  const { GitTool } = await import('../../src/tools/git/GitTool.js')
  const { BrowserTool } = await import('../../src/tools/browser/BrowserTool.js')
  const { RecordConventionTool } = await import('../../src/tools/record-convention/RecordConventionTool.js')
  const { RetainTool, RecallTool, ReflectTool, CorrectTool } = await import('../../src/tools/memory/MemoryTools.js')
  const { CronCreateTool } = await import('../../src/tools/cron/CronCreateTool.js')
  const { CronDeleteTool } = await import('../../src/tools/cron/CronDeleteTool.js')
  const { CronListTool } = await import('../../src/tools/cron/CronListTool.js')
  const { AsepriteTool } = await import('../../src/tools/aseprite/AsepriteTool.js')
  const { CheckpointTool } = await import('../../src/tools/checkpoint/CheckpointTool.js')
  const { RewindTool } = await import('../../src/tools/rewind/RewindTool.js')
  const { SleepTool } = await import('../../src/tools/sleep/SleepTool.js')
  const { TestingPermissionTool } = await import('../../src/tools/testing-permission/TestingPermissionTool.js')
  const { StructuredOutputTool } = await import('../../src/tools/structured-output/StructuredOutputTool.js')
  const { VideoTool } = await import('../../src/tools/video/VideoTool.js')
  const { ApolloReviewTool } = await import('../../src/tools/apollo-review/ApolloReviewTool.js')
  const { AstSearchTool } = await import('../../src/tools/ast-search/AstSearchTool.js')

  const failures: string[] = []
  const declaredByName = new Map(getAllDeclaredTools().map(tool => [tool.name, tool]))
  const views = registeredToolViews()

  if (views.length < 47) {
    failures.push(`expected at least 47 registered tool views, got ${views.length}`)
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
    const meta = toolMetaOf(view.name)
    if (!meta) {
      failures.push(`registered ToolView "${view.name}" has no entry in src/tools/kit/toolMeta.ts`)
    }
    const live = declaredByName.get(view.name)
    if (!live) {
      failures.push(`registered ToolView "${view.name}" matches no declared tool in getAllDeclaredTools()`)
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
      const roCases = MIGRATED_READ_ONLY_EXPECTATIONS[view.name]
      if (!roCases || roCases.length === 0) {
        failures.push(`${view.name}: missing explicit isReadOnly truth expectation in MIGRATED_READ_ONLY_EXPECTATIONS`)
      } else {
        for (const ro of roCases) {
          if (meta.isReadOnly(ro.input) !== ro.expected || live.isReadOnly(ro.input) !== ro.expected) {
            failures.push(`${view.name}: isReadOnly(${JSON.stringify(ro.input)}) returned ${String(live.isReadOnly(ro.input))}, expected ${String(ro.expected)}`)
          }
        }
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
    const live = declaredByName.get(meta.name)
    if (!live) failures.push(`TOOL_META entry "${meta.name}" matches no declared tool`)
    if (!findRegisteredToolView(meta.name)) failures.push(`TOOL_META entry "${meta.name}" has no registered ToolView`)
  }

  for (const [label, tool, expectedName] of [
    ['GrepTool', GrepTool, 'Search'],
    ['GlobTool', GlobTool, 'Search'],
    ['ReadTool', ReadTool, 'Read'],
    ['EditTool', EditTool, 'Update'],
    ['WriteTool', WriteTool, 'Write'],
    ['NotebookEditTool', NotebookEditTool, 'Edit Notebook'],
    ['BashTool', BashTool, 'Bash'],
    ['PowerShellTool', PowerShellTool, 'PowerShell'],
    ['MonitorTool', MonitorTool, 'Monitor'],
    ['TaskStopTool', TaskStopTool, 'Stop Task'],
    ['WebFetchTool', WebFetchTool, 'Fetch'],
    ['WebSearchTool', WebSearchTool, 'Web Search'],
    ['ProviderSearchTool', ProviderSearchTool, 'Provider Search'],
    ['ListMcpResourcesTool', ListMcpResourcesTool, 'listMcpResources'],
    ['ReadMcpResourceTool', ReadMcpResourceTool, 'readMcpResource'],
    ['EnterWorktreeTool', EnterWorktreeTool, 'Creating worktree'],
    ['ExitWorktreeTool', ExitWorktreeTool, 'exiting worktree'],
    ['ScheduleWakeupTool', ScheduleWakeupTool, 'ScheduleWakeup'],
    ['DebugTool', DebugTool, 'Debug'],
    ['TestTool', TestTool, 'Test'],
    ['LaunchTool', LaunchTool, 'Launch'],
    ['ServiceTool', ServiceTool, 'Service'],
    ['InspectTool', InspectTool, 'Inspect'],
    ['JourneyTool', JourneyTool, 'Journey'],
    ['TransactionTool', TransactionTool, 'Transaction'],
    ['JournalTool', JournalTool, 'Journal'],
    ['StructureTool', StructureTool, 'Structure'],
    ['AstEditTool', AstEditTool, 'Structural edit'],
    ['GitTool', GitTool, 'Git'],
    ['BrowserTool', BrowserTool, 'Browser'],
    ['RecordConventionTool', RecordConventionTool, 'RecordConvention'],
    ['RetainTool', RetainTool, 'Retain'],
    ['RecallTool', RecallTool, 'Recall'],
    ['ReflectTool', ReflectTool, 'Reflect'],
    ['CorrectTool', CorrectTool, 'Correct'],
    ['CronCreateTool', CronCreateTool, 'CronCreate'],
    ['CronDeleteTool', CronDeleteTool, 'CronDelete'],
    ['CronListTool', CronListTool, 'CronList'],
    ['AsepriteTool', AsepriteTool, 'Aseprite'],
    ['CheckpointTool', CheckpointTool, 'Checkpoint'],
    ['RewindTool', RewindTool, 'Rewind'],
    ['SleepTool', SleepTool, 'Sleep'],
    ['TestingPermissionTool', TestingPermissionTool, 'TestingPermission'],
    ['StructuredOutputTool', StructuredOutputTool, 'StructuredOutput'],
    ['VideoTool', VideoTool, 'Video'],
    ['ApolloReviewTool', ApolloReviewTool, ''],
    ['AstSearchTool', AstSearchTool, 'Structural search'],
  ] as const) {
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
    if (tool.userFacingName({}) !== expectedName) {
      failures.push(`${label}.userFacingName({}) expected "${expectedName}", got "${tool.userFacingName({})}"`)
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
    const leakedTsx = isStrict
      ? toolGraph.inputs.filter(p => p.endsWith('.tsx'))
      : toolGraph.inputs.filter(p => p.endsWith('.tsx') && !STAGE0_TOOL_VIEW_RATCHET_BASELINE.has(p))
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

export function runToolCardCoverageGate(): {
  status: number
  targetFiles: number
  reachedLines: number
  totalLines: number
  unexplainedLines: string[]
  staleExceptions: string[]
  forbiddenUnmigratedInViews: string[]
  detail: string
} {
  const STAGE0_ACCEPTED_KIT_DEFERRALS = new Set([
    'src/screen/tool-views/kit/InlineChangeView.tsx',
    'src/screen/tool-views/kit/bridgeToolRows.tsx',
  ])
  const covDir = mkdtempSync(join(tmpdir(), 'prove-tool-cards-cov-'))
  try {
    const run = spawnSync(
      process.execPath,
      [
        'test',
        '--coverage',
        '--coverage-reporter=lcov',
        `--coverage-dir=${covDir}`,
        join(REPO_ROOT, 'scripts/ui/toolCardCoverage.test.mjs'),
      ],
      { cwd: REPO_ROOT, encoding: 'utf8', timeout: 120_000 },
    )
    if (run.status !== 0) {
      return {
        status: run.status ?? -1,
        targetFiles: 0,
        reachedLines: 0,
        totalLines: 0,
        unexplainedLines: [],
        staleExceptions: [],
        forbiddenUnmigratedInViews: [],
        detail: `bun test coverage rc=${run.status} out=${(run.stdout + run.stderr).trim().slice(0, 400)}`,
      }
    }
    const lcov = readFileSync(join(covDir, 'lcov.info'), 'utf8')
    const byFile = new Map<string, Map<number, number>>()
    let current: Map<number, number> | null = null
    for (const line of lcov.split('\n')) {
      if (line.startsWith('SF:')) {
        const file = line.slice(3).replace(/\\/g, '/')
        current = new Map<number, number>()
        byFile.set(file, current)
      } else if (line.startsWith('DA:') && current) {
        const [lnStr, cntStr] = line.slice(3).split(',')
        const ln = Number(lnStr)
        const cnt = Number(cntStr)
        if (!Number.isNaN(ln) && !Number.isNaN(cnt)) {
          current.set(ln, (current.get(ln) ?? 0) + cnt)
        }
      }
    }
    let targetFiles = 0
    let reachedLines = 0
    let totalLines = 0
    const unexplainedLines: string[] = []
    const staleExceptions: string[] = []
    const forbiddenUnmigratedInViews: string[] = []
    for (const [file, lines] of [...byFile.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
      if (!isCoverageTarget(file)) continue
      targetFiles++
      const exceptions = TOOL_CARD_COVERAGE_EXCEPTIONS[file] ?? []
      for (const [ln, hits] of [...lines.entries()].sort((a, b) => a[0] - b[0])) {
        totalLines++
        if (hits > 0) {
          reachedLines++
          continue
        }
        const coveredByException = exceptions.some(r => ln >= r.start && ln <= r.end)
        if (!coveredByException) {
          unexplainedLines.push(`${file}:${ln}`)
        }
      }
      for (const ex of exceptions) {
        if (ex.kind !== 'unrenderable' && ex.kind !== 'unmigrated') {
          forbiddenUnmigratedInViews.push(`${file}:${ex.start}-${ex.end} invalid kind=${String(ex.kind)}`)
        }
        if (ex.kind === 'unmigrated') {
          if (file.startsWith('src/screen/tool-views/') && !STAGE0_ACCEPTED_KIT_DEFERRALS.has(file)) {
            forbiddenUnmigratedInViews.push(`${file}:${ex.start}-${ex.end}`)
          }
          if (MIGRATED_PERMISSION_CARD_SET.has(file)) {
            forbiddenUnmigratedInViews.push(`${file}:${ex.start}-${ex.end}`)
          }
        }
        let anyMissed = false
        for (let ln = ex.start; ln <= ex.end; ln++) {
          if (lines.get(ln) === 0) {
            anyMissed = true
            break
          }
        }
        if (!anyMissed) {
          staleExceptions.push(`${file}:${ex.start}-${ex.end}`)
        }
      }
    }
    return {
      status: 0,
      targetFiles,
      reachedLines,
      totalLines,
      unexplainedLines,
      staleExceptions,
      forbiddenUnmigratedInViews,
      detail: `files=${targetFiles} reached=${reachedLines}/${totalLines}`,
    }
  } finally {
    rmSync(covDir, { recursive: true, force: true })
  }
}

export async function stageToolViewLintFixtures(rootDir: string): Promise<string[]> {
  for (const dir of [
    join(rootDir, 'src', 'tools', 'demo'),
    join(rootDir, 'src', 'tools', 'kit', 'meta'),
    join(rootDir, 'src', 'screen', 'tool-views'),
    join(rootDir, 'src', 'permissions', 'cards'),
    join(rootDir, 'src', 'engine', 'user-input'),
    join(rootDir, 'src', 'boot'),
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
    [join(rootDir, 'src', 'engine', 'user-input', 'badUi.tsx'), "import { GrepTool } from '../../tools/grep/GrepTool.js'\nexport const u = GrepTool\n"],
    [join(rootDir, 'src', 'boot', 'App.tsx'), "import { GrepTool } from '../tools/grep/GrepTool.js'\nexport const a = GrepTool\n"],
    [join(rootDir, 'src', 'tools', 'demo', 'cleanTool.ts'), "import type { Theme } from '../../screen/theme/theme.js'\nimport type * as React from 'react'\nexport type T = [Theme, React.ReactNode]\n"],
    [join(rootDir, 'src', 'tools', 'kit', 'meta', 'cleanLeaf.ts'), "import { GREP_TOOL_NAME } from '../names/grep.js'\nexport const cleanName = GREP_TOOL_NAME\n"],
    [join(rootDir, 'src', 'screen', 'tool-views', 'cleanView.ts'), "import type { Input } from '../../tools/grep/GrepTool.js'\nimport { GREP_TOOL_META } from '../../tools/kit/meta/grep.js'\nexport const ok: [string, Input | null] = [GREP_TOOL_META.name, null]\n"],
  ]
  for (const [path, body] of files) writeFileSync(path, body)
  return files.map(([path]) => path)
}

export const MIGRATED_TOOL_VIEW_PREFIXES: readonly string[] = [
  'src/tools/grep/',
  'src/tools/glob/',
  'src/tools/read/',
  'src/tools/edit/',
  'src/tools/write/',
  'src/tools/notebook-edit/',
  'src/tools/shell/',
  'src/tools/powershell/',
  'src/tools/monitor/',
  'src/tools/task-stop/',
  'src/tools/web-fetch/',
  'src/tools/web-search/',
  'src/tools/list-mcp-resources/',
  'src/tools/read-mcp-resource/',
  'src/tools/enter-worktree/',
  'src/tools/exit-worktree/',
  'src/tools/schedule-wakeup/',
  'src/tools/debug/',
  'src/tools/test/',
  'src/tools/launch/',
  'src/tools/service/',
  'src/tools/inspect/',
  'src/tools/journey/',
  'src/tools/transaction/',
  'src/tools/journal/',
  'src/tools/structure/',
  'src/tools/ast-edit/',
  'src/tools/git/',
  'src/tools/browser/',
  'src/tools/record-convention/',
  'src/tools/memory/',
  'src/tools/cron/',
  'src/tools/aseprite/',
  'src/tools/checkpoint/',
  'src/tools/rewind/',
  'src/tools/sleep/SleepTool.ts',
  'src/tools/testing-permission/',
  'src/tools/structured-output/',
  'src/tools/video/',
  'src/tools/apollo-review/',
  'src/tools/ast-search/',
  'src/screen/tool-views/',
  'src/tools/kit/meta/',
  ...MIGRATED_PERMISSION_CARDS,
  'src/permissions/cards/file-dialog/FilePermissionDialog.tsx',
  'src/permissions/cards/ConsentFileEditDiff.tsx',
  'src/screen/messages/UserBashOutputMessage.tsx',
  'src/screen/shell-output/ShellLiveTail.tsx',
  'src/screen/shell-output/ShellProgressMessage.tsx',
]

export const STAGE0_TOOL_VIEW_RATCHET_BASELINE: ReadonlySet<string> = new Set([
  "src/boot/main/interactiveLaunch.ts",
  "src/commands/agents/agents.tsx",
  "src/commands/copyedit/copyedit.tsx",
  "src/commands/hooks/hooks.tsx",
  "src/commands/sessions/sessions.tsx",
  "src/engine/tasks/local-agent/crewmateTask.tsx",
  "src/permissions/cards/FallbackPermissionRequest.tsx",
  "src/permissions/cards/PermissionRequest.tsx",
  "src/permissions/cards/ask-user-question/PreviewQuestionView.tsx",
  "src/permissions/cards/ask-user-question/QuestionPermissionRequest.tsx",
  "src/permissions/cards/ask-user-question/QuestionView.tsx",
  "src/permissions/cards/ask-user-question/askUserQuestionParts.tsx",
  "src/permissions/cards/ask-user-question/previewQuestionBody.tsx",
  "src/permissions/cards/change-set/ChangeSetPermissionRequest.tsx",
  "src/permissions/cards/computer/ComputerPermissionRequest.tsx",
  "src/permissions/cards/skill/SkillPermissionRequest.tsx",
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
  "src/screen/chat/interruptKeys.ts",
  "src/screen/chat/useChatTools.ts",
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
  "src/screen/tasks/CrewmateDetailDialog.tsx",
  "src/tools/ask-question/AskUserQuestionTool.tsx",
  "src/tools/change-set/rows.tsx",
  "src/tools/computer/operatorPause.ts",
  "src/tools/computer/rows.tsx",
  "src/tools/crewmate/CrewmateProgressLine.tsx",
  "src/tools/crewmate/CrewmateTool.tsx",
  "src/tools/crewmate/call/call.ts",
  "src/tools/crewmate/crewmateDoctrine.ts",
  "src/tools/crewmate/rows.tsx",
  "src/tools/eval/rows.tsx",
  "src/tools/kit/FallbackToolUseErrorMessage.tsx",
  "src/tools/kit/FallbackToolUseRejectedMessage.tsx",
  "src/tools/kit/FilePathLink.tsx",
  "src/tools/kit/InlineChangeView.tsx",
  "src/tools/kit/MessageResponse.tsx",
  "src/tools/kit/bridgeToolRows.tsx",
  "src/tools/kit/toolResultSummary.ts",
  "src/tools/kit/useMergedTools.ts",
  "src/tools/lsp/rows.tsx",
  "src/tools/mcp/rows.tsx",
  "src/tools/resume-crewmate/rows.tsx",
  "src/tools/skill/SkillTool.ts",
  "src/tools/skill/rows.tsx",
  "src/tools/sleep/newInputWatch.ts",
  "src/tools/tool-search/prompt.ts"
])
