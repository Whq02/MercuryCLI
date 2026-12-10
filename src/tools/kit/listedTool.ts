import type { ZodType } from 'zod/v4'
import { buildTool, type ToolCall, type ToolDef, type ToolDefaults, type ToolProgressData } from './tool.js'

type ToolCalls = typeof import('./toolCalls.js')

export type ListedToolDef<
  TSchema extends ZodType = ZodType,
  TOutput = any,
  TProgress extends ToolProgressData = ToolProgressData,
> = Omit<ToolDef<TSchema, TOutput, TProgress>, 'call' | 'name'> & {
  name: keyof ToolCalls
  call?: never
}

export function listedTool<N extends keyof ToolCalls, D extends ListedToolDef<any, any, any>>(
  def: D & { name: N } & { [K in Exclude<keyof D, keyof ListedToolDef<any, any, any>>]: never },
): Omit<D, 'call'> & ToolDefaults & { call: ToolCalls[N] } {
  const call: ToolCall = (...args) => import('./toolCalls.js').then(calls => (calls[def.name] as ToolCall)(...args))
  return buildTool({ ...def, call }) as Omit<D, 'call'> & ToolDefaults & { call: ToolCalls[N] }
}
