#!/usr/bin/env bun
import { readFileSync } from 'node:fs'
import { withFixtureRunner } from '../lib/builtProduct.ts'
import { handoffTurn, type FixtureApi, type ScriptedTurn } from '../lib/fixtureApi.ts'

const WHERE = 'completed crewmate results are cut by fitCompletionResults in src/crew/agent-results/summaryRoom.ts, called from buildRequestContextPlan in src/engine/run/requestContextPlan.ts, and a report ref is read by the agent adapter in src/integrations/resources/adapters/agent.ts'
const SEATS = 8
const WINDOW = 1_000_000
const LEFT = 80_000
const SHARE = (LEFT * 4 * 0.5) / SEATS
const ASK = 'Launch the eight.'
let failures = 0
function check(label: string, ok: boolean, detail = ''): void {
  if (!ok) failures++
  console.log(`[${ok ? 'PASS' : 'FAIL'}] ${label}${ok ? '' : ` — ${detail.slice(0, 600)} — ${WHERE}`}`)
}
const report = (seat: number): string => `REPORT-${seat} first\n${Array.from({ length: 1_000 }, (_, line) => `seat ${seat} found item ${(line * 7919) % 10007}\n`).join('')}REPORT-${seat} last`
const brief = (seat: number): string => `REPORT-BRIEF-${seat}: report back.`
const nearlyFull = { input_tokens: WINDOW - LEFT, output_tokens: 10 }
const reading = { kind: 'tool_use', name: 'Read', id: 'read-report', input: { file_path: '' }, whenSaid: 'Open the first report.' } satisfies ScriptedTurn
const turns: ScriptedTurn[] = [
  { kind: 'stream', blocks: [], gapMs: 0, usage: nearlyFull, tools: Array.from({ length: SEATS }, (_, seat) => ({ id: `launch-${seat}`, name: 'Crewmate', input: { description: `report ${seat}`, prompt: brief(seat) } })), whenSaid: ASK },
  ...Array.from({ length: SEATS }, (_, seat): ScriptedTurn => ({ kind: 'text', text: report(seat), whenSaid: brief(seat) })),
  { kind: 'text', text: 'The eight are in.', whenBody: 'launch-7' },
  reading,
  { kind: 'text', text: 'Read it.', whenBody: 'read-report' },
  handoffTurn(),
]
type Block = { type?: string; tool_use_id?: string; content?: unknown }
const textOf = (content: unknown): string => (typeof content === 'string' ? content : Array.isArray(content) ? content.map(block => String((block as { text?: unknown }).text ?? '')).join('') : '')
const resultsIn = (api: FixtureApi): Map<string, string> => {
  const lead = api.messageRequests().filter(request => !request.path.includes('count_tokens') && (request.raw ?? '').includes(ASK)).at(-1)
  const messages = (lead?.body as { messages?: Array<{ content?: unknown }> } | undefined)?.messages ?? []
  return new Map(messages.flatMap(message => (Array.isArray(message.content) ? (message.content as Block[]) : [])).filter(block => block.type === 'tool_result' && block.tool_use_id !== undefined).map(block => [block.tool_use_id!, textOf(block.content)]))
}

try {
  await withFixtureRunner(
    turns,
    async (runner, api) => {
      await runner.prompt(ASK)
      await runner.waitFor('the eight crewmates report back', row => row.type === 'outcome' && row.turn === 1, 60_000)
      const delivered = resultsIn(api)
      const results = Array.from({ length: SEATS }, (_, seat) => (delivered.get(`launch-${seat}`) ?? '').split('\n\n<system-reminder>')[0]!)
      check(`all ${SEATS} reports reach the lead in one delivery, each from its start`, results.every((result, seat) => result.startsWith(`REPORT-${seat} first`)), results.map(result => JSON.stringify(result.slice(0, 120))).join(' | '))
      check(`with the lead ${LEFT.toLocaleString('en')} tokens from full, each report is cut to its share of half the room left (${SHARE.toLocaleString('en')} characters)`, results.every((result, seat) => result.length <= SHARE && result.length < report(seat).length), results.map(result => result.length).join(','))
      const notes = results.map(result => /\[… [^\n]*omitted[^\n]*full report: Inspect\(ref: "(mercury:\/\/agent\/[\w-]+\?child=report)"\); full tool result: Read\(file_path: "([^"]+)"/.exec(result))
      check('every cut report says it was shortened and names its report ref and the file of its whole result', notes.every(note => note !== null) && new Set(notes.map(note => note?.[1])).size === SEATS, results.map(result => result.slice(result.indexOf('[Report'), result.indexOf('[Report') + 200)).join(' | '))
      const kept = notes.map(note => { try { return readFileSync(note?.[2] ?? '', 'utf8') } catch { return '' } })
      check('each named file keeps the whole result, every line of the report', kept.every((file, seat) => report(seat).split('\n').every(line => file.includes(line))), kept.map(file => file.length).join(','))
      reading.input.file_path = notes[0]?.[1] ?? ''
      await runner.prompt('Open the first report.')
      await runner.waitFor('the open turn ends', row => row.type === 'outcome' && row.turn === 2, 60_000)
      const read = resultsIn(api).get('read-report') ?? ''
      check('the named report ref opens that crewmate\'s report', /\bREPORT-0 first\n/.test(read) && !read.includes('REPORT-1 first'), read.slice(0, 400))
    },
    { model: 'claude-fable-5-1', argv: ['--allowed-tools', 'Crewmate', 'Read'] },
  )
} catch (error) {
  check('the lead and its crewmates ran to their end', false, String(error))
}
console.log(`completion headroom: ${failures} failed`)
process.exit(failures ? 1 : 0)
