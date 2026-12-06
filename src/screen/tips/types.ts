import type { FileStateCache } from '../../platform/files/fileStateCache.js'
import type { ThemeName } from '../theme/theme.js'

export type TipContext = {
  theme: ThemeName
  readFileState?: FileStateCache
  bashTools?: Set<string>
  model?: string
  localServersCount?: number
  llmHostConfigured?: boolean
  helperEnabled?: boolean
}

export type Tip = {
  id: string
  content(ctx: { theme: ThemeName }): Promise<string>
  cooldownSessions: number
  isRelevant(context?: TipContext): Promise<boolean>
}
