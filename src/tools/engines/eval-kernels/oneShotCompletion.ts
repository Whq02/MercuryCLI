import type { Message } from '../../../engine/message-shapes/message.js'
import { createUserMessage } from '../../../engine/messages/messages.js'
import { asSystemPrompt } from '../../../engine/system-prompt/systemPromptType.js'
import type { EffortValue } from '../../../models/effort/effort.js'
import type { ThinkingConfig } from '../../../models/effort/thinking.js'
import { routedCallModel } from '../../../models/roads/callModelRouter.js'

export type CompletionCall = {
  model: string
  effortValue?: EffortValue
  effortPinned?: boolean
  thinkingConfig?: ThinkingConfig
}

export async function oneShotCompletion(
  args: CompletionCall & {
    prompt: string
    system?: string
    signal: AbortSignal
  },
): Promise<string> {
  const messages: Message[] = [createUserMessage({ content: args.prompt })]
  const stream = routedCallModel({
    messages,
    systemPrompt: asSystemPrompt(args.system ? [args.system] : []),
    thinkingConfig: args.thinkingConfig ?? { type: 'disabled' },
    tools: [],
    signal: args.signal,
    options: {
      model: args.model,
      effortValue: args.effortValue,
      effortPinned: args.effortPinned,
      querySource: 'eval_completion',
      agents: [],
      isNonInteractiveSession: true,
      hasAppendSystemPrompt: false,
      mcpTools: [],
      enablePromptCaching: false,
      async getToolPermissionContext() {
        const { getEmptyToolPermissionContext } = await import('../../kit/tool.js')
        return getEmptyToolPermissionContext()
      },
    },
  })
  let final: string | null = null
  let apiError: string | null = null
  for await (const event of stream) {
    const e = event as {
      type?: string
      isApiErrorMessage?: boolean
      message?: { content?: unknown }
    }
    if (e.type === 'assistant' && e.message) {
      const content = e.message.content
      let text: string | null = null
      if (typeof content === 'string') text = content
      else if (Array.isArray(content)) {
        text = content
          .map(b => ((b as { type?: string; text?: string }).type === 'text' ? (b as { text?: string }).text ?? '' : ''))
          .join('')
      }
      if (e.isApiErrorMessage) apiError = text ?? 'provider error'
      else if (text !== null && text !== '') final = (final ?? '') + text
    }
  }
  if (apiError !== null && (final === null || final.trim() === '')) {
    throw new Error(apiError.trim() || 'the provider refused the completion')
  }
  if (final === null || final.trim() === '') {
    throw new Error('the completion returned no text (is a provider signed in for this model?)')
  }
  return final.trim()
}
