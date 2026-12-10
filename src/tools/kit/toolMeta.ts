import type { SearchOrReadClassification } from './tool.js'

export interface ToolMeta<TInput = any> {
  readonly name: string
  readonly aliases?: readonly string[]
  readonly userFacingName: (input?: Partial<TInput>) => string
  readonly getToolUseSummary?: (input?: Partial<TInput>) => string | null
  readonly getActivityDescription?: (input?: Partial<TInput>) => string | null
  readonly isReadOnly: (input?: Partial<TInput>) => boolean
  readonly isSearchOrReadCommand?: (input?: unknown) => SearchOrReadClassification
}
