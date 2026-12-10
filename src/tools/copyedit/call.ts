import type { ToolCall } from '../kit/tool.js'
import { copyeditChecks, copyeditCompared } from './check.js'
import { copyeditRewrite } from './session.js'
import type { Input, Output } from './CopyeditTool.js'

function checkLine(draft: string, prose: string): string {
  const slips = copyeditChecks(draft, prose)
  if (slips.length > 0) return `Check against your draft, missing or changed: ${slips.join('; ')}.`
  const read = copyeditCompared(draft)
  const kinds = [[read.names, 'name'], [read.numbers, 'number'], [read.links, 'link']] as const
  const counted = kinds.filter(([count]) => count > 0).map(([count, kind]) => `${count} ${kind}${count === 1 ? '' : 's'}`)
  if (counted.length === 0) return 'This check read no name, number or link in your draft, so it compared nothing.'
  return `Of the ${counted.length > 1 ? `${counted.slice(0, -1).join(', ')} and ${counted.at(-1)}` : counted[0]} this check read in your draft, none is missing or changed.`
}

export const copyeditCall: ToolCall<Input, Output> = async (input, context) => {
  const draft = input.text.trim()
  const reply = await copyeditRewrite(draft, context.abortController.signal)
  if (!reply.ok) throw new Error(reply.sentence)
  const prose = reply.text.trim()
  const data: Output = [
    { type: 'text', text: prose },
    { type: 'text', text: reply.asWritten ?? checkLine(draft, prose) },
  ]
  return { data }
}
