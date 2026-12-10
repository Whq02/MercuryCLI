import { statSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..')
const SRC_ROOT = resolve(REPO_ROOT, 'src')
const TOOL_LIST = 'src/tools/kit/toolList.ts'
const ROLE_ENTRIES = {
  daemon: 'src/daemon/control/main.ts',
  runner: 'src/daemon/runner/runLaunch.ts',
} as const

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
  }

  return { checkedViews: views.length, failures }
}

type ImportEdge = { path: string; kind: string; external: boolean }

async function importGraph(entries: readonly string[]): Promise<Map<string, ImportEdge[]> | string> {
  const result = await Bun.build({
    entrypoints: entries.map(entry => join(REPO_ROOT, entry)),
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
  })
  if (!result.success) {
    return `Bun.build of ${entries.join(', ')} failed: ${result.logs.map(log => log.message).join('; ')}`
  }
  const inputs = (result.metafile as { inputs?: Record<string, { imports?: Array<{ path: string; kind?: string; external?: boolean }> }> } | undefined)?.inputs
  if (!inputs) {
    return `Bun.build of ${entries.join(', ')} returned no metafile.inputs`
  }
  const graph = new Map<string, ImportEdge[]>()
  for (const [path, info] of Object.entries(inputs)) {
    graph.set(
      toRepoRel(path),
      (info.imports ?? []).map(edge => ({
        path: edge.external ? edge.path : toRepoRel(edge.path),
        kind: edge.kind ?? '',
        external: edge.external === true,
      })),
    )
  }
  return graph
}

function loadedFrom(
  graph: Map<string, ImportEdge[]>,
  entry: string,
  follows: (from: string, edge: ImportEdge) => boolean,
): { loaded: string[]; chainTo: (target: string) => string } {
  const parent = new Map<string, string | null>([[entry, null]])
  const loaded = [entry]
  for (let i = 0; i < loaded.length; i++) {
    for (const edge of graph.get(loaded[i]!) ?? []) {
      if (edge.external || parent.has(edge.path) || !follows(loaded[i]!, edge)) continue
      parent.set(edge.path, loaded[i]!)
      loaded.push(edge.path)
    }
  }
  const chainTo = (target: string): string => {
    const parts: string[] = []
    for (let cur: string | null | undefined = target; cur; cur = parent.get(cur)) parts.unshift(cur)
    return parts.join(' -> ')
  }
  return { loaded, chainTo }
}

export async function checkToolViewReachability(): Promise<{
  modulesLoaded: number
  failures: string[]
}> {
  const graph = await importGraph([TOOL_LIST])
  if (typeof graph === 'string') return { modulesLoaded: 0, failures: [graph] }
  const { loaded, chainTo } = loadedFrom(graph, TOOL_LIST, (_from, edge) => edge.kind === 'import-statement')
  const failures = loaded
    .filter(path => path.startsWith('src/screen/tool-views/') || path.startsWith('src/permissions/cards/'))
    .map(path => `loading the tool list loads drawing code: ${chainTo(path)}`)
  return { modulesLoaded: loaded.length, failures }
}

export async function checkRoleFilesHoldNoReact(): Promise<{
  modulesHeld: Record<keyof typeof ROLE_ENTRIES, number>
  failures: string[]
}> {
  const modulesHeld = { daemon: 0, runner: 0 }
  const graph = await importGraph(Object.values(ROLE_ENTRIES))
  if (typeof graph === 'string') return { modulesHeld, failures: [graph] }
  const failures: string[] = []
  for (const role of ['daemon', 'runner'] as const) {
    const entry = ROLE_ENTRIES[role]
    const { loaded, chainTo } = loadedFrom(graph, entry, (from, edge) => edge.kind !== 'dynamic-import' || from === entry)
    modulesHeld[role] = loaded.length
    for (const path of loaded) {
      const react = (graph.get(path) ?? []).find(edge => edge.external && /^react(?:-reconciler)?(?:\/|$)/.test(edge.path))
      if (react) failures.push(`the ${role}'s own file holds ${react.path}: ${chainTo(path)}`)
    }
  }
  return { modulesHeld, failures }
}
