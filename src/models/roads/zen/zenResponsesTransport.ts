import type { AssistantMessage, Message } from '../../../engine/message-shapes/message.js'
import { gptDisplayPin } from '../../facts/pins/gptPins.js'
import type { CompatPromptSections } from '../openaicompat/chat-call-model/lane.js'
import { responsesPrefix } from '../openai/responsesBridge.js'
import type { CompatStreamOptions } from '../openaicompat/compatChatClient.js'
import { openrouterResponsesInput, replayableOpenrouterItems, streamOpenrouterResponses } from '../openrouter/openrouterResponsesTransport.js'
import { xaiProxyToolOutputs } from '../xai/xaiResponsesTransport.js'

function buildZenResponsesBody(options: CompatStreamOptions, messages: readonly Message[], sections: CompatPromptSections): Record<string, unknown> {
  const request = options.request
  const system = request.messages.find(message => message.role === 'system')
  const inInput = gptDisplayPin(request.model)?.promptCache?.instructions === 'after-input'
  const prefix = inInput ? responsesPrefix({ developer: sections.shared || sections.session, sessionText: sections.shared ? sections.session : '', sessionRole: 'user' }) : []
  const instructions = inInput ? sections.turn || undefined : system && 'content' in system && typeof system.content === 'string' ? system.content : undefined
  const extra = request.extra ?? {}
  const history = messages.map(message => message.type === 'assistant' ? { ...message, openrouterProviderTurn: message.zenProviderTurn } : message)
  return {
    model: request.model,
    ...(instructions !== undefined ? { instructions } : {}),
    input: xaiProxyToolOutputs([...prefix, ...openrouterResponsesInput(history, request.model, options.deferral?.imagesSupported ?? true)]),
    tools: (request.tools ?? []).map(tool => ({ type: 'function', name: tool.function.name, description: tool.function.description, parameters: tool.function.parameters })),
    ...(typeof extra.reasoning_effort === 'string' ? { reasoning: { effort: extra.reasoning_effort } } : {}),
    ...(typeof extra.max_completion_tokens === 'number' ? { max_output_tokens: extra.max_completion_tokens } : {}),
    include: ['reasoning.encrypted_content'],
    store: false,
    stream: true,
  }
}

export function zenResponsesTransport(options: CompatStreamOptions, messages: readonly Message[], sections: CompatPromptSections) {
  const state: { model: string; items: unknown[]; responseId?: string } = { model: options.request.model, items: [] }
  return {
    events: streamOpenrouterResponses(options, JSON.stringify(buildZenResponsesBody(options, messages, sections)), state, 'zen'),
    settle: (minted: readonly AssistantMessage[]): void => {
      const last = minted.at(-1)
      if (!last) return
      const ids = new Set<string>()
      for (const message of minted) for (const block of message.message.content) if (block.type === 'tool_use') ids.add(block.id)
      const items = replayableOpenrouterItems(state.items, ids)
      if (items.length) last.zenProviderTurn = { ...state, items }
    },
  }
}
