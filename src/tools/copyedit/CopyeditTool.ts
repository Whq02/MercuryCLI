import { z } from 'zod/v4'
import { lazySchema } from '../../platform/primitives/lazySchema.js'
import { buildTool } from '../kit/tool.js'
import { renderToolResultMessage, renderToolUseMessage } from '../mcp/rows.js'
import { copyeditChecks } from './check.js'
import { COPYEDIT_DESCRIPTION, COPYEDIT_TOOL_NAME, getCopyeditPrompt } from './prompt.js'
import { copyeditRewrite } from './session.js'

const inputSchema = lazySchema(() =>
  z.strictObject({
    text: z.string().describe('One piece of user-facing prose to rewrite: plain prose, with no code and no markup around it'),
  }),
)

type SchemaType = ReturnType<typeof inputSchema>
type Input = z.infer<SchemaType>
type TextBlock = { type: 'text'; text: string }
type Output = [prose: TextBlock, check: TextBlock]

export const CopyeditTool = buildTool({
  name: COPYEDIT_TOOL_NAME,
  get searchHint() {
    return 'copyedit humanise humanize rewrite page copy UI text so it sounds less like AI, more natural, more human'
  },
  capability: {
    intents: ['make page copy sound less like AI', 'rewrite user-facing prose so it reads as a person wrote it'],
    units: ['prose-rewriting'],
    class: 'execution',
    execution: { kind: 'copyedit-engine', representation: 'child-execution' },
    cancellation: 'cooperative',
    latency: 'interactive',
    conditions: ['/copyedit has picked an engine for this session'],
    proof: 'scripts/copyedit/run-all.sh',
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
  isReadOnly() {
    return true
  },
  interruptBehavior() {
    return 'cancel' as const
  },
  async validateInput(input: Input) {
    if (input.text.trim() === '') return { result: false as const, message: 'Copyedit needs the prose to rewrite: pass it as text.', errorCode: 1 }
    return { result: true as const }
  },
  async call(input: Input, context) {
    const draft = input.text.trim()
    const reply = await copyeditRewrite(draft, context.abortController.signal)
    if (!reply.ok) throw new Error(reply.sentence)
    const prose = reply.text.trim()
    const slips = copyeditChecks(draft, prose)
    const check = slips.length === 0 ? 'Nothing to check: every name, number and link of the draft is in the prose.' : `Check against your draft, missing or changed: ${slips.join('; ')}.`
    const data: Output = [
      { type: 'text', text: prose },
      { type: 'text', text: check },
    ]
    return { data }
  },
  mapToolResultToToolResultBlockParam([prose, check]: Output, toolUseId: string) {
    return {
      tool_use_id: toolUseId,
      type: 'tool_result' as const,
      content: `<prose>\n${prose.text}\n</prose>\n${check.text}`,
    }
  },
  renderToolUseMessage,
  renderToolResultMessage,
  extractSearchText([prose]: Output) {
    return prose.text
  },
})
