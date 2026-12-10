import { z } from 'zod/v4'
import { lazySchema } from '../../platform/primitives/lazySchema.js'
import { listedTool } from '../kit/listedTool.js'
import { COPYEDIT_TOOL_META } from '../kit/meta/copyedit.js'
import { COPYEDIT_TOOL_NAME } from '../kit/names/copyedit.js'
import { COPYEDIT_DESCRIPTION, getCopyeditPrompt } from './prompt.js'

const inputSchema = lazySchema(() =>
  z.strictObject({
    text: z.string().describe('One piece of user-facing prose to rewrite: plain prose, with no code and no markup around it'),
  }),
)

type SchemaType = ReturnType<typeof inputSchema>
export type Input = z.infer<SchemaType>
type TextBlock = { type: 'text'; text: string }
export type Output = [prose: TextBlock, check: TextBlock]

export const CopyeditTool = listedTool({
  name: COPYEDIT_TOOL_NAME,
  userFacingName: COPYEDIT_TOOL_META.userFacingName,
  get searchHint() {
    return 'copyedit humanise humanize rewrite page copy prose paragraphs so they sound less like AI, more natural, more human'
  },
  capability: {
    intents: ['make page copy sound less like AI', 'rewrite user-facing prose so it reads as a person wrote it'],
    units: ['prose-rewriting'],
    class: 'execution',
    execution: { kind: 'service', representation: 'full-execution-owner' },
    cancellation: 'cooperative',
    latency: 'interactive',
    conditions: ['/copyedit has picked an engine for this session'],
  },
  maxResultSizeChars: 100_000,
  async description() {
    return COPYEDIT_DESCRIPTION
  },
  async prompt() {
    return getCopyeditPrompt()
  },
  get inputSchema(): SchemaType {
    return inputSchema()
  },
  isReadOnly: COPYEDIT_TOOL_META.isReadOnly,
  interruptBehavior() {
    return 'cancel' as const
  },
  async validateInput(input: Input) {
    if (input.text.trim() === '') return { result: false as const, message: 'Copyedit needs the prose to rewrite: pass it as text.', errorCode: 1 }
    return { result: true as const }
  },
  mapToolResultToToolResultBlockParam([prose, check]: Output, toolUseId: string) {
    return {
      tool_use_id: toolUseId,
      type: 'tool_result' as const,
      content: `<prose>\n${prose.text}\n</prose>\n${check.text}`,
    }
  },
  extractSearchText([prose]: Output) {
    return prose.text
  },
})
