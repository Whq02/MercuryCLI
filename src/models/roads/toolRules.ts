import type { CallModelRoute } from '../facts/providerRoute.js'
import { modelSupportsAdaptiveThinking, modelSupportsForcedToolChoice, modelSupportsThinking } from '../facts/capabilities.js'
import { kimiDisplayPin } from '../facts/pins/kimiPins.js'
import { declaredRouteOf } from './routeLaw.js'
import { resolveGeminiAccount } from './gemini/geminiAccounts.js'

export type ToolChoiceAsk = { type: 'auto' } | { type: 'none' } | { type: 'tool'; name: string }

export type NamedToolFacts = { model: string; thinking: boolean; engine?: string }

type NamedToolRule = { can: true; allowedTools?: true } | { can: false; why: string }

export type ToolChoiceVerdict = { forced: true; route: string } | { forced: false; route: string; why: string }

type RoadToolRule = {
  named(facts: NamedToolFacts): NamedToolRule
  none: boolean
  ownWords(block: { phase?: string }): boolean
  settlesOnCall(): boolean
}

const PLAIN: Pick<RoadToolRule, 'ownWords' | 'settlesOnCall'> = { ownWords: () => true, settlesOnCall: () => true }

const CAN: NamedToolRule = { can: true }
const cannot = (why: string): NamedToolRule => ({ can: false, why })
const always = (rule: NamedToolRule): RoadToolRule['named'] => () => rule
const unlessThinking = (who: string): RoadToolRule['named'] => facts =>
  facts.thinking ? cannot(`${who} rejects a named tool choice while the model is thinking`) : CAN

const ENGINES_THAT_FORCE: ReadonlySet<string> = new Set(['vllm', 'sglang', 'llamacpp'])

function selfHosted(facts: NamedToolFacts, hosted: NamedToolRule): NamedToolRule {
  if (facts.engine === undefined) return hosted
  return ENGINES_THAT_FORCE.has(facts.engine) ? CAN : cannot(`${facts.engine} documents no named tool choice`)
}

function anthropicNamed(facts: NamedToolFacts): NamedToolRule {
  if (!modelSupportsForcedToolChoice(facts.model)) return cannot('the model rejects a forced tool choice')
  const manualThinking = facts.thinking && modelSupportsThinking(facts.model) && !modelSupportsAdaptiveThinking(facts.model)
  return manualThinking ? cannot('a forced tool choice is rejected while manual thinking is on') : CAN
}

function moonshotNamed(facts: NamedToolFacts): NamedToolRule {
  const thinks = facts.thinking || kimiDisplayPin(facts.model)?.thinking === 'always-on'
  return thinks ? cannot('Kimi rejects a named tool choice while the model is thinking') : CAN
}

function openrouterNamed(facts: NamedToolFacts): NamedToolRule {
  const leaf = facts.model.slice(facts.model.lastIndexOf('/') + 1).replace(/:.*$/, '').replaceAll('.', '-').toLowerCase()
  return leaf.startsWith('claude-') ? anthropicNamed({ ...facts, model: leaf }) : CAN
}

export const ROAD_TOOL_RULES: Record<CallModelRoute, RoadToolRule> = {
  anthropic: { named: anthropicNamed, none: true, ...PLAIN },
  openai: { named: always(CAN), none: true, ownWords: block => block.phase !== 'commentary', settlesOnCall: () => true },
  zai: { named: always(cannot('Z.AI accepts only tool_choice auto')), none: false, ...PLAIN },
  moonshot: { named: moonshotNamed, none: true, ...PLAIN },
  deepseek: { named: unlessThinking('DeepSeek'), none: true, ...PLAIN },
  xai: { named: always(CAN), none: true, ...PLAIN },
  meta: { named: always(cannot('the Meta Model API accepts only tool_choice auto')), none: false, ...PLAIN },
  'openai-compat': { named: facts => selfHosted(facts, CAN), none: true, ...PLAIN },
  openrouter: { named: openrouterNamed, none: true, ...PLAIN },
  gemini: { named: always(CAN), none: true, ownWords: () => true, settlesOnCall: () => resolveGeminiAccount()?.kind !== 'plan' },
  huggingface: { named: always(cannot('Hugging Face providers differ on the named tool choice shape')), none: true, ...PLAIN },
  local: { named: facts => selfHosted(facts, cannot('the local server documents no named tool choice')), none: true, ...PLAIN },
  mistral: { named: always(CAN), none: true, ...PLAIN },
  nous: { named: always(cannot('Nous publishes no tool_choice contract')), none: true, ...PLAIN },
  zen: { named: always(cannot('OpenCode Zen publishes no tool_choice contract')), none: true, ...PLAIN },
  minimax: { named: always(cannot('MiniMax has no tool_choice field')), none: true, ...PLAIN },
  together: { named: always(CAN), none: true, ...PLAIN },
  cohere: { named: always(cannot('the Cohere compatibility API has no tool_choice field')), none: true, ...PLAIN },
  groq: { named: always(CAN), none: true, ...PLAIN },
  melious: { named: always(cannot('Melious publishes no tool_choice contract')), none: true, ...PLAIN },
  orcarouter: { named: always(cannot('OrcaRouter publishes no tool_choice contract')), none: true, ...PLAIN },
  cerebras: { named: always(CAN), none: true, ...PLAIN },
  fireworks: { named: always({ can: true, allowedTools: true }), none: true, ...PLAIN },
  qwen: { named: unlessThinking('Qwen'), none: true, ...PLAIN },
  devin: { named: always(cannot('the Devin road carries no tool choice')), none: false, ...PLAIN },
}

export function routeOfModel(model: string): CallModelRoute {
  return declaredRouteOf(model) ?? 'anthropic'
}

type ToolChoiceShapes<Wire> = {
  auto: Wire | undefined
  none: Wire | undefined
  named(name: string, allowedTools: boolean): Wire
}

export function settleToolChoice<Wire>(args: {
  route: CallModelRoute
  ask: ToolChoiceAsk | undefined
  facts: NamedToolFacts
  shapes: ToolChoiceShapes<Wire>
  cannotCarry?: string
  report?: (verdict: ToolChoiceVerdict) => void
}): Wire | undefined {
  const { route, ask, facts, shapes, cannotCarry, report } = args
  const rule = ROAD_TOOL_RULES[route]
  if (ask === undefined || ask.type === 'auto') return shapes.auto
  if (ask.type === 'none') return rule.none ? shapes.none : shapes.auto
  const named: NamedToolRule = cannotCarry !== undefined ? cannot(cannotCarry) : rule.named(facts)
  if (!named.can) {
    report?.({ forced: false, route, why: named.why })
    return shapes.auto
  }
  report?.({ forced: true, route })
  return shapes.named(ask.name, named.allowedTools === true)
}

type ChatFunctionChoice = { type: 'function'; function: { name: string } }
type ChatNamedToolChoice = ChatFunctionChoice | { type: 'allowed_tools'; allowed_tools: { mode: 'required'; tools: ChatFunctionChoice[] } }
type ResponsesFunctionChoice = { type: 'function'; name: string }
export type ResponsesNamedToolChoice = ResponsesFunctionChoice | { type: 'allowed_tools'; mode: 'required'; tools: ResponsesFunctionChoice[] }

export function chatNamedToolChoice(name: string, allowedTools: boolean): ChatNamedToolChoice {
  const tool: ChatFunctionChoice = { type: 'function', function: { name } }
  return allowedTools ? { type: 'allowed_tools', allowed_tools: { mode: 'required', tools: [tool] } } : tool
}

export function responsesNamedToolChoice(name: string, allowedTools: boolean): ResponsesNamedToolChoice {
  const tool: ResponsesFunctionChoice = { type: 'function', name }
  return allowedTools ? { type: 'allowed_tools', mode: 'required', tools: [tool] } : tool
}

export function responsesToolChoiceField(choice: 'auto' | 'none' | 'required' | { named: string; allowedTools: boolean } | undefined): { tool_choice?: 'none' | ResponsesNamedToolChoice } {
  if (choice === 'none') return { tool_choice: 'none' }
  if (typeof choice === 'object') return { tool_choice: responsesNamedToolChoice(choice.named, choice.allowedTools) }
  return {}
}
