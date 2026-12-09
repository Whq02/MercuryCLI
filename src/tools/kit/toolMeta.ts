import { GLOB_TOOL_NAME } from './names/glob.js'
import { GREP_TOOL_NAME } from './names/grep.js'

export interface ToolMeta {
  readonly name: string
  readonly aliases?: readonly string[]
  readonly isReadOnly: boolean
  readonly groupable: boolean
}

export const GREP_TOOL_META: ToolMeta = {
  name: GREP_TOOL_NAME,
  isReadOnly: true,
  groupable: false,
}

export const GLOB_TOOL_META: ToolMeta = {
  name: GLOB_TOOL_NAME,
  isReadOnly: true,
  groupable: false,
}

export const TOOL_META_LIST: readonly ToolMeta[] = [
  GREP_TOOL_META,
  GLOB_TOOL_META,
]

export const TOOL_META_BY_NAME: ReadonlyMap<string, ToolMeta> = new Map(
  TOOL_META_LIST.flatMap(meta => [
    [meta.name, meta] as const,
    ...(meta.aliases ?? []).map(alias => [alias, meta] as const),
  ]),
)

export function toolMetaOf(name: string): ToolMeta | undefined {
  return TOOL_META_BY_NAME.get(name)
}
