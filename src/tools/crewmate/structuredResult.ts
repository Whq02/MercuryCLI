import { STRUCTURED_OUTPUT_TOOL_NAME } from '../kit/names/structuredOutput.js'
import { STRUCTURED_TAG } from '../../engine/message-shapes/messageTags.js'
import type { AssistantMessage, Message, UserMessage } from '../../engine/message-shapes/message.js'
import { createUserMessage, extractTextContent } from '../../engine/messages/messages.js'
import { isSyntheticApiErrorMessage } from '../../engine/message-shapes/factories.js'
import type { SchemaMode } from '../../crew/agents/agentDefinition.js'
import type { ContractSource, ResultStatus, StructuredContract } from '../structured-output/contract.js'
import { crewmateOutcomeOf, type CrewmateOutcome } from '../structured-output/crewmateOutcome.js'
import { ROAD_TOOL_RULES, answeringRoute } from '../../models/roads/toolRules.js'
import { isRecord } from '../../platform/primitives/isRecord.js'

const NO_STRUCTURED_YIELD = `no structured yield: the crewmate never called ${STRUCTURED_OUTPUT_TOOL_NAME} with a conforming payload`
const FAILED_STRUCTURED_YIELD = `the last ${STRUCTURED_OUTPUT_TOOL_NAME} call failed schema validation`

export const REPAIR_TURNS = 2

const REPAIR_HEAD = `${STRUCTURED_OUTPUT_TOOL_NAME} repair`
const SCHEMA_ISSUE_WORDS_CAP = 300

type StructuredYield = { valid: true; payload: unknown; answeredBy?: string } | { valid: false; issues?: string } | null

type SettledYield = { status: ResultStatus; data?: unknown; issues?: string; repairTurns: number; answeredBy?: string }

type StructuredFacts = {
  data?: unknown
  error?: string
  source: ContractSource
  mode: SchemaMode
  repairTurns?: number
}

function schemaIssueWordsOf(content: unknown): string {
  const text =
    typeof content === 'string'
      ? content
      : Array.isArray(content)
        ? content.map(block => (typeof (block as { text?: unknown }).text === 'string' ? (block as { text: string }).text : '')).join('\n')
        : ''
  const words = text
    .replace(/<\/?tool_use_error>/g, '')
    .replace(/^\s*Output does not match the required schema: /, '')
    .replace(/\s+/g, ' ')
    .trim()
  const chars = [...words]
  return chars.length > SCHEMA_ISSUE_WORDS_CAP ? `${chars.slice(0, SCHEMA_ISSUE_WORDS_CAP).join('')}…` : words
}

function structuredYieldOf(messages: readonly Message[]): StructuredYield {
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i]!
    if (m.type !== 'assistant') continue
    const contentBlocks = Array.isArray(m.message.content) ? m.message.content : []
    for (const block of contentBlocks) {
      const use = block as { type?: string; id?: string; name?: string; input?: unknown }
      if (use.type !== 'tool_use' || use.name !== STRUCTURED_OUTPUT_TOOL_NAME || !use.id) continue
      for (let j = i + 1; j < messages.length; j++) {
        const candidate = messages[j]!
        if (candidate.type !== 'user') continue
        const rc = candidate.message.content
        if (!Array.isArray(rc)) continue
        const result = (rc as Array<{ type?: string; tool_use_id?: string; is_error?: boolean; content?: unknown }>).find(
          b => b.type === 'tool_result' && b.tool_use_id === use.id,
        )
        if (result !== undefined) {
          if (result.is_error !== true) return { valid: true, payload: deliveredOf(messages.slice(i + 1, j)) ?? use.input, ...(typeof m.message.model === 'string' && m.message.model !== '' ? { answeredBy: m.message.model } : {}) }
          const issues = schemaIssueWordsOf(result.content)
          return issues === '' ? { valid: false } : { valid: false, issues }
        }
      }
      return { valid: false }
    }
  }
  return null
}

function deliveredOf(between: readonly Message[]): unknown {
  const record = between.findLast(message => message.type === 'attachment' && message.attachment.type === 'structured_output')
  return record?.type === 'attachment' && record.attachment.type === 'structured_output' ? record.attachment.data : undefined
}

export function responsesOf(messages: readonly Message[]): Message[][] {
  const responses: Message[][] = []
  let run: Message[] = []
  let id: string | undefined
  const close = (): void => {
    if (run.length > 0) responses.push(run)
    run = []
    id = undefined
  }
  for (const message of messages) {
    if (message.type === 'attachment' || message.type === 'progress' || message.type === 'system') continue
    if (message.type !== 'assistant' || isSyntheticApiErrorMessage(message)) {
      close()
      continue
    }
    const messageId = typeof message.message.id === 'string' && message.message.id !== '' ? message.message.id : undefined
    if (run.length > 0 && (id === undefined || messageId !== id)) close()
    run.push(message)
    id = messageId
  }
  close()
  return responses
}

function acceptedYieldIds(messages: readonly Message[]): Set<string> {
  const accepted = new Set<string>()
  for (const message of messages) {
    if (message.type !== 'user' || !Array.isArray(message.message.content)) continue
    for (const block of message.message.content) {
      if (block.type === 'tool_result' && block.is_error !== true) accepted.add(block.tool_use_id)
    }
  }
  return accepted
}

type YieldBlock = { type?: string; id?: string; name?: string; input?: unknown; text?: string; phase?: string }

type YieldRoad = Pick<(typeof ROAD_TOOL_RULES)[keyof typeof ROAD_TOOL_RULES], 'ownWords' | 'settlesOnCall'>

export function yieldAnswerOf(said: { texts: readonly string[]; own: boolean; summary: string }): string[] {
  if (said.own) return [...said.texts]
  return said.summary === '' ? [] : [...said.texts, said.summary]
}

export function ownTextOf(message: AssistantMessage): string {
  return message.roadNote === true ? '' : extractTextContent(message.message.content, '\n').trim()
}

function summaryOf(contract: Pick<StructuredContract, 'source'>, input: unknown): string {
  return contract.source === 'built-in' ? (crewmateOutcomeOf(input)?.summary.trim() ?? '') : ''
}

function yieldOf(response: readonly Message[], results: readonly Message[], contract: Pick<StructuredContract, 'source'>, launchModel: string): { answer: string[]; summary: string; road: YieldRoad } | null {
  const rows = response.filter((message): message is AssistantMessage => message.type === 'assistant')
  const blocksOf = (row: AssistantMessage): YieldBlock[] => (Array.isArray(row.message.content) ? (row.message.content as YieldBlock[]) : [])
  const calling = rows.filter(row => blocksOf(row).some(block => block.type === 'tool_use'))
  const calls = calling.flatMap(blocksOf).filter(block => block.type === 'tool_use')
  const call = calls[0]
  if (calls.length !== 1 || call === undefined || call.name !== STRUCTURED_OUTPUT_TOOL_NAME || call.id === undefined || !acceptedYieldIds(results).has(call.id)) return null
  const road = ROAD_TOOL_RULES[answeringRoute(calling[0]?.message.model, launchModel)]
  const texts = rows.filter(row => row.roadNote !== true).flatMap(blocksOf).filter((block): block is YieldBlock & { text: string } => block.type === 'text' && typeof block.text === 'string' && block.text.trim() !== '')
  const summary = summaryOf(contract, call.input)
  return { road, summary, answer: yieldAnswerOf({ texts: texts.map(block => block.text), own: texts.some(block => road.ownWords(block)), summary }) }
}

type RunWords = { repairing(): boolean; wrote(): boolean; heard(words: string): void }

export function settledAnswerField(contract: Pick<StructuredContract, 'source'> | undefined, model: string, run?: RunWords): { settledAnswer?: (response: readonly Message[], results: readonly Message[]) => string | undefined; answerStands?: () => boolean } {
  if (contract === undefined) return {}
  const repairing = (): boolean => run?.repairing() === true
  return {
    answerStands: repairing,
    settledAnswer: (response, results) => {
      const found = yieldOf(response, results, contract, model)
      if (found === null || !found.road.settlesOnCall()) return undefined
      const words = repairing() ? (run!.wrote() ? '' : found.summary) : found.answer.join('\n')
      if (words !== '') run?.heard(words)
      return words !== '' || repairing() ? words : undefined
    },
  }
}

function saidIn(message: Message): string[] {
  return message.type === 'assistant' && Array.isArray(message.message.content)
    ? message.message.content.flatMap(block => (block.type === 'text' && block.text.trim() !== '' ? [block.text] : []))
    : []
}

function yieldReplyText(messages: readonly Message[]): string[] {
  const responses = responsesOf(messages)
  if (responses.length < 2 || responses[responses.length - 1]!.some(callsATool)) return []
  const carrier = responses[responses.length - 2]!
  const accepted = acceptedYieldIds(messages)
  const carries = carrier.some(
    message =>
      message.type === 'assistant' &&
      Array.isArray(message.message.content) &&
      message.message.content.some(block => block.type === 'tool_use' && block.name === STRUCTURED_OUTPUT_TOOL_NAME && accepted.has(block.id)),
  )
  return carries ? carrier.flatMap(saidIn) : []
}

function narrationOf(messages: readonly Message[]): string[] {
  for (let i = messages.length - 1; i >= 0; i--) {
    const message = messages[i]!
    if (message.type !== 'assistant' || isSyntheticApiErrorMessage(message)) continue
    const said = saidIn(message)
    if (said.length > 0) return said
  }
  return []
}

export function reportOf(messages: readonly Message[], contract: Pick<StructuredContract, 'source'> | undefined, model: string, completed = true): { blocks: string[]; narrated: boolean; final: Message[] } {
  const turn = messages.slice(messages.findLastIndex(sendsOn) + 1)
  const own = withoutRepairTurns(turn)
  const final = completed ? (responsesOf(own).at(-1) ?? []) : []
  const found = contract !== undefined && final.length > 0 ? yieldOf(final, own, contract, model) : null
  let blocks = found !== null && found.answer.length > 0 ? found.answer : final.flatMap(saidIn)
  let narrated = false
  if (blocks.length === 0) {
    blocks = narrationOf(own)
    narrated = blocks.length > 0
  }
  if (completed) blocks = [...yieldReplyText(own).filter(text => !blocks.includes(text)), ...blocks]
  if (blocks.length === 0 && contract?.source === 'built-in') {
    const summary = crewmateOutcomeOf(settleStructuredYield(turn).data)?.summary.trim() ?? ''
    if (summary !== '') blocks = [summary]
  }
  if (blocks.length === 0) {
    blocks = narrationOf(withoutRepairTurns(messages))
    narrated = blocks.length > 0
  }
  return { blocks, narrated, final }
}

export function saidTextOf(messages: readonly Message[], contract: Pick<StructuredContract, 'source'> | undefined, model: string): string {
  const declared = contract?.source === 'built-in' ? crewmateOutcomeOf(settleStructuredYield(messages).data) : undefined
  return [reportOf(messages, contract, model).blocks.join('\n'), declared?.summary ?? '', ...(declared?.findings ?? []), ...(declared?.unresolved ?? []), declared?.recommendedNextAction ?? ''].filter(Boolean).join('\n')
}

export function ownWordsOn(model: string | undefined, block: { phase?: string }): boolean {
  return ROAD_TOOL_RULES[answeringRoute(model, undefined)].ownWords(block)
}

function isRepairText(text: string): boolean {
  return text.startsWith(REPAIR_HEAD)
}

type TurnRow = { type?: unknown; isMeta?: unknown; attachment?: { type?: unknown; outcome?: unknown; event?: unknown }; message?: { content?: unknown } }

function wordsOf(content: unknown): string {
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  return content.flatMap(block => (isRecord(block) && block.type === 'text' && typeof block.text === 'string' ? [block.text] : [])).join('\n')
}

function isRepairRow(row: TurnRow): boolean {
  return row.type === 'user' && row.isMeta === true && isRepairText(wordsOf(row.message?.content))
}

export function sendsOn(row: TurnRow): boolean {
  if (row.type === 'attachment') {
    const attached = row.attachment
    return attached?.type === 'queued_command' || (attached?.type === 'hook' && attached.outcome === 'block' && attached.event === 'turn.answer')
  }
  return row.type === 'user' && row.isMeta !== true && wordsOf(row.message?.content).trim() !== ''
}

export function repairTurnAfter(open: boolean, row: TurnRow): boolean {
  return isRepairRow(row) || (open && !sendsOn(row))
}

export function withoutRepairTurns(messages: readonly Message[]): Message[] {
  let repairing = false
  return messages.filter(message => {
    repairing = repairTurnAfter(repairing, message)
    return !repairing
  })
}

export function settleStructuredYield(messages: readonly Message[]): SettledYield {
  const repairTurns = messages.filter(isRepairRow).length
  const found = structuredYieldOf(messages)
  if (found === null) return { status: 'missing', repairTurns }
  if (!found.valid) return { status: 'invalid', ...(found.issues !== undefined ? { issues: found.issues } : {}), repairTurns }
  return { status: repairTurns > 0 ? 'repaired' : 'valid', data: found.payload, repairTurns, ...(found.answeredBy !== undefined ? { answeredBy: found.answeredBy } : {}) }
}

export function structuredFactsOf(settled: SettledYield, contract: Pick<StructuredContract, 'mode' | 'source'>): StructuredFacts {
  const { mode, source } = contract
  if (settled.status === 'valid') return { data: settled.data, source, mode }
  if (settled.status === 'repaired') return { data: settled.data, source, mode, repairTurns: settled.repairTurns }
  const error =
    settled.status === 'missing'
      ? NO_STRUCTURED_YIELD
      : settled.issues === undefined
        ? FAILED_STRUCTURED_YIELD
        : `${FAILED_STRUCTURED_YIELD}: ${settled.issues}`
  return { error, source, mode }
}

function callsATool(message: Message): boolean {
  return message.type === 'assistant' && Array.isArray(message.message.content) && message.message.content.some(block => block.type === 'tool_use')
}

function endedOnAReply(messages: readonly Message[]): boolean {
  let id: string | undefined
  let seen = false
  for (let i = messages.length - 1; i >= 0; i--) {
    const message = messages[i]!
    if (message.type !== 'assistant') {
      if (seen) break
      continue
    }
    const messageId = typeof message.message.id === 'string' && message.message.id !== '' ? message.message.id : undefined
    if (seen && (id === undefined || messageId !== id)) break
    if (isSyntheticApiErrorMessage(message) || callsATool(message)) return false
    seen = true
    id = messageId
  }
  return seen
}

export function repairOwed(args: {
  contract: StructuredContract
  rows: readonly Message[]
  parked: boolean
}): SettledYield | null {
  const { contract, rows, parked } = args
  if (!endedOnAReply(rows)) return null
  const settled = settleStructuredYield(rows)
  if (settled.status === 'valid' || settled.status === 'repaired') return null
  if (settled.repairTurns >= REPAIR_TURNS) return null
  if (contract.source === 'built-in' && contract.mode === 'permissive' && (parked || !rows.some(callsATool))) return null
  return settled
}

export function repairRowOf(settled: SettledYield, mode: SchemaMode): UserMessage {
  const turn = settled.repairTurns + 1
  const tool = STRUCTURED_OUTPUT_TOOL_NAME
  const fault =
    settled.status === 'invalid'
      ? settled.issues === undefined
        ? `your last ${tool} call did not match its schema`
        : `your last ${tool} call did not match its schema (${settled.issues})`
      : `your reply ended without a ${tool} call`
  const ask = settled.status === 'invalid' ? `Call ${tool} again with that corrected` : `Call ${tool} now with the result of the work above`
  const stakes = mode === 'strict' ? '; the launch fails without a conforming call' : ''
  const last = turn >= REPAIR_TURNS ? ' This is the last turn.' : ''
  return createUserMessage({
    content: `${REPAIR_HEAD} ${turn} of ${REPAIR_TURNS}: ${fault}. ${ask}${stakes}. Your report stands as written; do not repeat it.${last}`,
    isMeta: true,
  })
}

export function contractLine(contract: Pick<StructuredContract, 'mode' | 'source'>): string {
  const tool = STRUCTURED_OUTPUT_TOOL_NAME
  const close = 'The caller reads the report as prose and the call as data.'
  if (contract.source === 'built-in') {
    const stakes = contract.mode === 'strict' ? '; the launch fails without a conforming call' : ''
    return `When the work is done, write your report, then call ${tool} once as your last step: say whether you finished, summarise in one paragraph, and list the findings, what is unresolved, the checks you ran and the next step${stakes}. ${close}`
  }
  const stakes = contract.mode === 'strict' ? '; the launch fails without a conforming call' : '; prose alone is accepted, but the caller then gets no checked data'
  return `When the task is complete, write your report, then call ${tool} once as your last step with data matching its schema${stakes}. ${close}`
}

function structuredMissWords(status: 'missing' | 'invalid', error: string, mode: SchemaMode): string {
  const tool = STRUCTURED_OUTPUT_TOOL_NAME
  if (status === 'missing') {
    return mode === 'strict'
      ? `The crewmate never called ${tool}, and schema_mode "strict" fails the call without a payload. Launch the crewmate again and require the answer through ${tool}, or pass schema_mode "permissive" to accept its prose.`
      : `The crewmate never called ${tool}, so nothing below was checked against your schema. Check any value you take from its prose before relying on it, or launch the crewmate again and require the answer through ${tool}.`
  }
  const issues = error.slice(FAILED_STRUCTURED_YIELD.length).replace(/^: /, '')
  const failed = issues === '' ? `The crewmate's last ${tool} call failed your schema` : `The crewmate's last ${tool} call failed your schema (${issues})`
  const rule = issues === '' ? "with your schema's rules stated in its prompt" : 'with that rule stated in its prompt'
  return mode === 'strict'
    ? `${failed}, and schema_mode "strict" fails the call without a valid payload. Launch the crewmate again ${rule}, or pass schema_mode "permissive" to accept its prose.`
    : `${failed}, so nothing below was checked against it. Check any value you take from its prose before relying on it, or launch the crewmate again ${rule}.`
}

function structuredStatusOf(structured: Pick<StructuredFacts, 'error' | 'repairTurns'>): ResultStatus {
  if (structured.error === undefined) return structured.repairTurns !== undefined && structured.repairTurns > 0 ? 'repaired' : 'valid'
  return structured.error.startsWith(FAILED_STRUCTURED_YIELD) ? 'invalid' : 'missing'
}

export function structuredResultBlock(structured: Pick<StructuredFacts, 'data' | 'error' | 'mode' | 'repairTurns'>): string {
  const status = structuredStatusOf(structured)
  const body = status === 'valid' || status === 'repaired' ? (JSON.stringify(structured.data) ?? 'null') : structuredMissWords(status, structured.error ?? '', structured.mode)
  return `<${STRUCTURED_TAG} status="${status}">\n${body.replaceAll(`</${STRUCTURED_TAG}`, `<\\/${STRUCTURED_TAG}`)}\n</${STRUCTURED_TAG}>`
}

export function declaredOutcomeOf(structured: StructuredFacts | undefined): CrewmateOutcome | undefined {
  return structured !== undefined && structured.source === 'built-in' ? crewmateOutcomeOf(structured.data) : undefined
}

export function structuredBlockShown(structured: StructuredFacts | undefined): structured is StructuredFacts {
  return structured !== undefined && !(structured.source === 'built-in' && structured.mode === 'permissive')
}
