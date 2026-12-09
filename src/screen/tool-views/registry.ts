import type { Tool } from '../../tools/kit/tool.js'
import { safeUserFacingName } from '../../tools/kit/tool.js'
import type { ToolView } from './contract.js'
import { globToolView } from './glob.js'
import { grepToolView } from './grep.js'

const REGISTERED_VIEWS: readonly ToolView[] = [
  grepToolView,
  globToolView,
]

export const TOOL_VIEWS: ReadonlyMap<string, ToolView> = new Map(
  REGISTERED_VIEWS.flatMap(view => [
    [view.name, view] as const,
    ...(view.aliases ?? []).map(alias => [alias, view] as const),
  ]),
)

const TOOL_VIEWS_FOLDED: ReadonlyMap<string, ToolView> = new Map(
  REGISTERED_VIEWS.flatMap(view => [
    [view.name.toLowerCase(), view] as const,
    ...(view.aliases ?? []).map(alias => [alias.toLowerCase(), view] as const),
  ]),
)

export function registeredToolViews(): readonly ToolView[] {
  return REGISTERED_VIEWS
}

export function findToolView(name: string): ToolView | undefined {
  return TOOL_VIEWS.get(name) ?? TOOL_VIEWS_FOLDED.get(name.toLowerCase())
}

export function viewMethodOf<K extends keyof ToolView>(
  tool: Tool | undefined,
  key: K,
): ToolView[K] | undefined {
  if (!tool) return undefined
  const view = findToolView(tool.name)
  if (view && view[key] !== undefined) return view[key]
  return (tool as unknown as ToolView)[key]
}

export function viewUserFacingName(
  tool: Tool | undefined,
  input?: unknown,
  fallback?: string,
): string {
  if (!tool) return fallback ?? ''
  const view = findToolView(tool.name)
  if (view && typeof view.userFacingName === 'function') {
    try {
      const value = view.userFacingName(input as never)
      if (typeof value === 'string') return value
    } catch {
      return fallback ?? tool.name
    }
  }
  return safeUserFacingName(tool, input, fallback)
}
