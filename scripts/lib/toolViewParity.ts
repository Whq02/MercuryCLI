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
  const { getAllBaseTools } = await import('../../src/tools/kit/toolList.js')
  const { TOOL_META_LIST, toolMetaOf } = await import('../../src/tools/kit/toolMeta.js')
  const { findToolView, registeredToolViews } = await import('../../src/screen/tool-views/registry.js')
  const { GrepTool } = await import('../../src/tools/grep/GrepTool.js')
  const { GlobTool } = await import('../../src/tools/glob/GlobTool.js')

  const failures: string[] = []
  const baseByName = new Map(getAllBaseTools().map(tool => [tool.name, tool]))
  const views = registeredToolViews()

  if (views.length < 2) {
    failures.push(`expected at least 2 registered tool views (Grep, Glob), got ${views.length}`)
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
    if (meta && live.isReadOnly({}) !== meta.isReadOnly) {
      failures.push(`toolMeta.isReadOnly for "${view.name}" (${meta.isReadOnly}) differs from live tool (${live.isReadOnly({})})`)
    }
    if (findToolView(view.name) !== view) {
      failures.push(`findToolView("${view.name}") did not return the registered view`)
    }
    if (findToolView(view.name.toLowerCase()) !== view) {
      failures.push(`case-folded findToolView("${view.name.toLowerCase()}") did not return the registered view`)
    }
  }

  for (const meta of TOOL_META_LIST) {
    const live = baseByName.get(meta.name)
    if (!live) failures.push(`TOOL_META entry "${meta.name}" matches no base tool`)
    if (!findToolView(meta.name)) failures.push(`TOOL_META entry "${meta.name}" has no registered ToolView`)
  }

  for (const [label, tool] of [['GrepTool', GrepTool], ['GlobTool', GlobTool]] as const) {
    const ownRenderResult = tool.renderToolResultMessage({ mode: 'files_with_matches', numFiles: 1, filenames: ['a.ts'], durationMs: 1, truncated: false } as never, [], { verbose: false })
    const ownRenderUse = tool.renderToolUseMessage({ pattern: 'x' } as never, { verbose: false })
    if (ownRenderResult !== null) failures.push(`${label} still carries its own renderToolResultMessage instead of delegating to ToolView`)
    if (ownRenderUse !== null) failures.push(`${label} still carries its own renderToolUseMessage instead of delegating to ToolView`)
    if ('isResultTruncated' in tool && (tool as Record<string, unknown>).isResultTruncated !== undefined) {
      failures.push(`${label} still carries its own isResultTruncated`)
    }
  }

  return { checkedViews: views.length, failures }
}

export async function stageToolViewLintFixtures(rootDir: string): Promise<string[]> {
  const { mkdirSync, writeFileSync } = await import('node:fs')
  const { join } = await import('node:path')
  for (const dir of [join(rootDir, 'src', 'tools', 'demo'), join(rootDir, 'src', 'screen', 'tool-views')]) {
    mkdirSync(dir, { recursive: true })
  }
  const files: Array<[string, string]> = [
    [join(rootDir, 'src', 'tools', 'demo', 'badReact.ts'), "import React from 'react'\nexport const x = React\n"],
    [join(rootDir, 'src', 'tools', 'demo', 'badScreen.ts'), "import { Box } from '../../screen/themedRenderer.js'\nexport const y = Box\n"],
    [join(rootDir, 'src', 'tools', 'demo', 'badJsx.tsx'), 'export const el = 1\n'],
    [join(rootDir, 'src', 'screen', 'tool-views', 'badExec.ts'), "import { GrepTool } from '../../tools/grep/GrepTool.js'\nexport const z = GrepTool\n"],
    [join(rootDir, 'src', 'tools', 'demo', 'cleanTool.ts'), "import type { Theme } from '../../screen/theme/theme.js'\nimport type * as React from 'react'\nexport type T = [Theme, React.ReactNode]\n"],
    [join(rootDir, 'src', 'screen', 'tool-views', 'cleanView.ts'), "import type { Input } from '../../tools/grep/GrepTool.js'\nimport { GREP_TOOL_META } from '../../tools/kit/toolMeta.js'\nexport const ok: [string, Input | null] = [GREP_TOOL_META.name, null]\n"],
  ]
  for (const [path, body] of files) writeFileSync(path, body)
  return files.map(([path]) => path)
}
