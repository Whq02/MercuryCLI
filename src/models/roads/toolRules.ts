import type { CallModelRoute } from '../facts/providerRoute.js'
import { modelSupportsAdaptiveThinking, modelSupportsForcedToolChoice, modelSupportsStructuredOutputs, modelSupportsThinking } from '../facts/capabilities.js'
import { kimiDisplayPin } from '../facts/pins/kimiPins.js'
import { declaredRouteOf } from './routeLaw.js'
import { resolveGeminiAccount } from './gemini/geminiAccounts.js'
import { toOpenaiStrictToolSchema } from '../../engine/message-shapes/toolSchemaDialect.js'
import { isRecord } from '../../platform/primitives/isRecord.js'

type ToolChoiceAsk = { type: 'auto' } | { type: 'none' } | { type: 'tool'; name: string }

type NamedToolFacts = { model: string; thinking: boolean; engine?: string }

type NamedToolRule = { can: true; allowedTools?: true } | { can: false; why: string }

export type ToolChoiceVerdict = { forced: true; route: string; model: string } | { forced: false; route: string; why: string }

type StrictFacts = { model: string; schema: unknown }

type StrictRule = { can: true } | { can: false; why: string }

export type StrictToolAsk = {
  name: string
  schema: unknown
  held?: { model: string; strict: boolean; why?: string }
  accepted?: boolean
  sent?: { flagged: number; plain: number }
  resend?: { outcome: 'accepted' | 'refused' | 'unrelated'; words: string }
  resendKind?: string
}

type RoadToolRule = {
  named(facts: NamedToolFacts): NamedToolRule
  none: boolean
  ownWords(block: { phase?: string }): boolean
  settlesOnCall(): boolean
  strict(facts: StrictFacts): StrictRule
}

const UNPROBED: StrictRule = { can: false, why: 'strict tool arguments are not sent on this road until its live probe passes; the call is checked here' }
const PLAIN: Pick<RoadToolRule, 'ownWords' | 'settlesOnCall' | 'strict'> = { ownWords: () => true, settlesOnCall: () => true, strict: () => UNPROBED }

const STRICT_NODE_KEYS: ReadonlySet<string> = new Set(['type', 'properties', 'required', 'additionalProperties', 'items', 'enum', 'description', 'title'])
const STRICT_LEAF_TYPES: ReadonlySet<string> = new Set(['string', 'number', 'integer', 'boolean'])
const STRICT_DEPTH = 5
const strictRefusals = new Map<string, string>()
const refusalKey = (model: string, schema?: unknown): string => (schema === undefined ? model : `${model}\n${JSON.stringify(schema)}`)

export function noteStrictRefusal(model: string, words: string, schema?: unknown): void {
  strictRefusals.set(refusalKey(model, schema), words)
}

function strictSubsetProblem(node: unknown, at: string, depth: number): string | null {
  if (!isRecord(node)) return `${at} is not a schema object`
  if (depth > STRICT_DEPTH) return `${at} nests deeper than ${STRICT_DEPTH} levels`
  const foreign = Object.keys(node).find(key => !STRICT_NODE_KEYS.has(key))
  if (foreign !== undefined) return `${at} uses ${foreign}`
  if (node.enum !== undefined) return node.type === 'string' && Array.isArray(node.enum) && node.enum.length > 0 && node.enum.every(value => typeof value === 'string') ? null : `${at} has an enum that is not a list of one or more strings`
  if (typeof node.type === 'string' && STRICT_LEAF_TYPES.has(node.type)) return null
  if (node.type === 'array') return strictSubsetProblem(node.items, `${at}/items`, depth + 1)
  if (node.type !== 'object') return `${at} has a type outside object, array, string, number, integer and boolean`
  if (!isRecord(node.properties)) return `${at} is an object with no properties`
  if (node.additionalProperties !== false) return `${at} is an open object`
  const required: unknown[] = Array.isArray(node.required) ? node.required : []
  const properties = node.properties
  const stray = required.find(key => typeof key !== 'string' || !Object.hasOwn(properties, key))
  if (stray !== undefined) return `${at} requires ${String(stray)}, which is missing from its properties`
  const optional = Object.keys(node.properties).find(key => !required.includes(key))
  if (optional !== undefined) return `${at}/${optional} is optional`
  for (const [key, child] of Object.entries(node.properties)) {
    const problem = strictSubsetProblem(child, `${at}/${key}`, depth + 1)
    if (problem !== null) return problem
  }
  return null
}

function anthropicStrict(facts: StrictFacts): StrictRule {
  const forModel = strictRefusals.get(refusalKey(facts.model))
  if (forModel !== undefined) return { can: false, why: `the provider refused the strict flag for ${facts.model} in this run of Mercury (${forModel})` }
  const forSchema = strictRefusals.get(refusalKey(facts.model, facts.schema))
  if (forSchema !== undefined) return { can: false, why: `the provider refused this schema with the strict flag for ${facts.model} in this run of Mercury (${forSchema})` }
  if (!modelSupportsStructuredOutputs(facts.model)) return { can: false, why: 'the model does not support structured outputs' }
  const problem = strictSubsetProblem(facts.schema, 'the schema', 0)
  return problem === null ? { can: true } : { can: false, why: `${problem}, which is outside the strict subset Mercury sends` }
}

function openaiStrict(facts: StrictFacts): StrictRule {
  const form = toOpenaiStrictToolSchema(facts.schema)
  return form.strict ? { can: true } : { can: false, why: `the schema cannot be made strict (${form.reason})` }
}

export function strictArgumentsOf(route: CallModelRoute, facts: StrictFacts): { strictArguments: boolean; unconstrainedWhy?: string } {
  const rule = ROAD_TOOL_RULES[route].strict(facts)
  return rule.can ? { strictArguments: true } : { strictArguments: false, unconstrainedWhy: rule.why }
}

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
  if (leaf.startsWith('claude-')) return anthropicNamed({ ...facts, model: leaf })
  return facts.thinking ? cannot('an OpenRouter upstream may reject a named tool choice while the model is thinking') : CAN
}

function orcarouterNamed(facts: NamedToolFacts): NamedToolRule {
  if (facts.model.startsWith('anthropic/')) return cannot('OrcaRouter sends the reasoning effort to Claude as manual thinking, which rejects a named tool choice')
  if (facts.model.startsWith('orcarouter/')) return cannot('an OrcaRouter router may answer with Claude, which rejects a named tool choice under the manual thinking OrcaRouter gives it')
  return facts.thinking ? cannot('an OrcaRouter upstream may reject a named tool choice while the model is thinking') : CAN
}

export const ROAD_TOOL_RULES: Record<CallModelRoute, RoadToolRule> = {
  anthropic: { named: anthropicNamed, none: true, ...PLAIN, strict: anthropicStrict },
  openai: { named: always(CAN), none: true, ownWords: block => block.phase !== 'commentary', settlesOnCall: () => true, strict: openaiStrict },
  zai: { named: always(cannot('Z.AI accepts only tool_choice auto')), none: false, ...PLAIN },
  moonshot: { named: moonshotNamed, none: true, ...PLAIN },
  deepseek: { named: unlessThinking('DeepSeek'), none: true, ...PLAIN },
  xai: { named: always(CAN), none: true, ...PLAIN },
  meta: { named: always(cannot('the Meta Model API accepts only tool_choice auto')), none: false, ...PLAIN },
  'openai-compat': { named: facts => selfHosted(facts, CAN), none: true, ...PLAIN },
  openrouter: { named: openrouterNamed, none: true, ...PLAIN },
  gemini: { named: always(CAN), none: true, ...PLAIN, settlesOnCall: () => resolveGeminiAccount()?.kind !== 'plan' },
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
  orcarouter: { named: orcarouterNamed, none: true, ...PLAIN },
  cerebras: { named: always(CAN), none: true, ...PLAIN },
  fireworks: { named: always({ can: true, allowedTools: true }), none: true, ...PLAIN },
  qwen: { named: unlessThinking('Qwen'), none: true, ...PLAIN },
  devin: { named: always(cannot('the Devin road carries no tool choice')), none: false, ...PLAIN },
  bedrock: { named: always(cannot('Amazon documents no tool_choice for this model')), none: false, ...PLAIN },
}

export function routeOfModel(model: string): CallModelRoute {
  return declaredRouteOf(model) ?? 'anthropic'
}

export function answeringRoute(answered: unknown, launched: string | undefined): CallModelRoute {
  const declared = typeof answered === 'string' && answered !== '' ? declaredRouteOf(answered) : null
  return declared ?? (launched === undefined ? 'anthropic' : routeOfModel(launched))
}

const namedRefusals = new Map<string, string>()

export function noteNamedRefusal(route: string, model: string, words: string): void {
  namedRefusals.set(`${route}\n${model}`, words)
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
  if (ask.type !== 'tool' || typeof ask.name !== 'string' || ask.name === '') return shapes.auto
  const refused = namedRefusals.get(`${route}\n${facts.model}`)
  const named: NamedToolRule =
    cannotCarry !== undefined
      ? cannot(cannotCarry)
      : refused !== undefined
        ? cannot(`the provider refused a named tool choice for ${facts.model} in this run of Mercury (${refused})`)
        : rule.named(facts)
  if (!named.can) {
    report?.({ forced: false, route, why: named.why })
    return shapes.auto
  }
  report?.({ forced: true, route, model: facts.model })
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

export function responsesToolChoiceField(choice: 'auto' | 'none' | 'required' | { named: string; allowedTools: boolean } | undefined): { tool_choice?: ResponsesNamedToolChoice } {
  if (typeof choice === 'object') return { tool_choice: responsesNamedToolChoice(choice.named, choice.allowedTools) }
  return {}
}
