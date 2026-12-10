import { z } from 'zod/v4'

import { getProjectRoot } from '../../boot/process-state/processState.js'
import type { Tool } from '../kit/tool.js'
import { listedCheck, listedTool, type ListedToolDef } from '../kit/listedTool.js'
import type { SkillToolProgress } from '../kit/toolProgress.js'
import { lazySchema } from '../../platform/primitives/lazySchema.js'
import { SKILL_TOOL_NAME } from '../kit/names/skill.js'
import { SKILL_TOOL_META } from '../kit/meta/skill.js'

const inputSchema = lazySchema(() =>
  z.object({
    skill: z.string().describe('The skill\'s name, or "<extension>:<skill>" for an extension skill'),
    args: z.string().optional().describe('Optional arguments passed to the skill'),
  }),
)
type InputSchema = ReturnType<typeof inputSchema>

const outputSchema = lazySchema(() =>
  z.union([
    z.object({
      success: z.boolean().describe('Whether the skill loaded'),
      commandName: z.string().describe('The resolved skill command name'),
      allowedTools: z.array(z.string()).optional().describe('Tools the skill grants for its run'),
      model: z.string().optional().describe('The model the skill pins'),
      status: z.literal('inline').optional().describe('The skill expanded inline into the conversation'),
      alreadyLoaded: z.literal(true).optional().describe('The same expansion is already in the conversation; the body was not sent again'),
    }),
    z.object({
      success: z.boolean().describe('Whether the skill run completed'),
      commandName: z.string().describe('The resolved skill command name'),
      status: z.literal('forked').describe('The skill ran in a forked crewmate'),
      agentId: z.string().describe("The forked runner's agent id"),
      result: z.string().describe("The forked run's result text"),
    }),
  ]),
)
type OutputSchema = ReturnType<typeof outputSchema>
export type Output = z.infer<OutputSchema>


export type Input = z.infer<InputSchema>

export const SkillTool: Tool<InputSchema, Output, SkillToolProgress> = listedTool({
  name: SKILL_TOOL_NAME,
  userFacingName: SKILL_TOOL_META.userFacingName,
  isReadOnly: SKILL_TOOL_META.isReadOnly,
  searchHint: 'invoke a slash-command skill by name',
  maxResultSizeChars: 100_000,
  get inputSchema(): InputSchema {
    return inputSchema()
  },
  get outputSchema(): OutputSchema {
    return outputSchema()
  },
  async description(input?: Partial<Input>) {
    return `Execute the ${input?.skill ?? ''} skill`
  },
  async prompt() {
    return (await import('./prompt.js')).getPrompt(getProjectRoot())
  },
  validateInput: listedCheck(SKILL_TOOL_NAME, 'validateInput'),
  checkPermissions: listedCheck(SKILL_TOOL_NAME, 'checkPermissions'),
  mapToolResultToToolResultBlockParam(output: Output, toolUseID: string) {
    if (output.status === 'forked') {
      return {
        tool_use_id: toolUseID,
        type: 'tool_result' as const,
        content: `Skill "${output.commandName}" completed as a forked execution.\n\n${output.result}`,
      }
    }
    if (output.alreadyLoaded) {
      return {
        tool_use_id: toolUseID,
        type: 'tool_result' as const,
        content: `Skill "${output.commandName}" is already loaded in this conversation; follow the instructions it gave above.`,
      }
    }
    return {
      tool_use_id: toolUseID,
      type: 'tool_result' as const,
      content: `Launching skill: ${output.commandName}`,
    }
  },
} satisfies ListedToolDef<InputSchema, Output, SkillToolProgress>)
