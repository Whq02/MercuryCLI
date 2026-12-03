import { z } from 'zod/v4'
import { lazySchema } from '../../platform/primitives/lazySchema.js'
import { buildTool } from '../kit/tool.js'
import { renderToolResultMessage, renderToolUseMessage } from '../mcp/rows.js'
import { copyeditChecks, copyeditCompared } from './check.js'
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

function checkLine(draft: string, prose: string): string {
  const slips = copyeditChecks(draft, prose)
  if (slips.length > 0) return `Check against your draft, missing or changed: ${slips.join('; ')}.`
  const read = copyeditCompared(draft)
  const kinds = [[read.names, 'name'], [read.numbers, 'number'], [read.links, 'link']] as const
  const counted = kinds.filter(([count]) => count > 0).map(([count, kind]) => `${count} ${kind}${count === 1 ? '' : 's'}`)
  if (counted.length === 0) return 'This check read no name, number or link in your draft, so it compared nothing.'
  return `Of the ${counted.length > 1 ? `${counted.slice(0, -1).join(', ')} and ${counted.at(-1)}` : counted[0]} this check read in your draft, none is missing or changed.`
}

export const CopyeditTool = buildTool({
  name: COPYEDIT_TOOL_NAME,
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
    const data: Output = [
      { type: 'text', text: prose },
      { type: 'text', text: reply.asWritten ?? checkLine(draft, prose) },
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
