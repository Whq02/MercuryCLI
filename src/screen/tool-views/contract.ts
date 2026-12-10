import type * as React from 'react'
import type { SettledToolUseHead, ToolProgressData } from '../../tools/kit/tool.js'

type ViewInput<TInput> = unknown extends TInput ? any : Partial<TInput>

export interface ToolViewTarget {
  readonly name: string
  readonly aliases?: readonly string[]
  readonly isMcp?: boolean
  readonly mcpInfo?: { readonly serverName: string; readonly signIn?: boolean }
  readonly userFacingName?: (input?: any) => string
}

export interface ToolView<
  TInput = any,
  TOutput = any,
  TProgress extends ToolProgressData = ToolProgressData,
> {
  readonly name: string
  readonly aliases?: readonly string[]
  userFacingName?(input?: ViewInput<TInput>, tool?: ToolViewTarget): string
  userFacingNameBackgroundColor?(input?: ViewInput<TInput>): string | undefined
  getToolUseSummary?(input?: ViewInput<TInput>): string | null
  getActivityDescription?(input?: ViewInput<TInput>): string | null
  isResultTruncated?(output?: TOutput): boolean
  settledToolUseHead?(input?: ViewInput<TInput>, output?: TOutput): SettledToolUseHead | null
  renderToolUseMessage?(input?: ViewInput<TInput>, options?: any): React.ReactNode | string | null
  renderToolUseProgressMessage?(progress?: readonly TProgress[] | any, options?: any): React.ReactNode
  renderToolUseQueuedMessage?(input?: ViewInput<TInput>, options?: any): React.ReactNode
  renderToolUseRejectedMessage?(input?: ViewInput<TInput>, options?: any): React.ReactNode
  renderToolUseErrorMessage?(error?: any, options?: any): React.ReactNode
  renderToolResultMessage?(output?: TOutput, progressMessages?: any, options?: any): React.ReactNode
  renderGroupedToolUse?(...args: any[]): React.ReactNode
  renderToolUseTag?(input?: ViewInput<TInput>, options?: any): React.ReactNode | string | null
  renderCompactSummary?(...args: any[]): React.ReactNode
}
