#!/usr/bin/env bun
import { withFixtureRunner } from '../lib/builtProduct.ts'
import { handoffTurn, type FixtureApi, type ScriptedTurn } from '../lib/fixtureApi.ts'

const WHERE = 'a cut crewmate report names its report ref in shortened() of src/crew/agent-results/summaryRoom.ts; the ref is answered by the agent adapter in src/integrations/resources/adapters/agent.ts from readCrewmateTranscript in src/crew/crewmates/crewmateTranscriptReader.ts'
const SEATS = 4
const WINDOW = 1_000_000
const LEFT = 80_000
const ASK = 'Launch the four.'
let failures = 0
function check(label: string, ok: boolean, detail = ''): void {
  if (!ok) failures++
  console.log(`[${ok ? 'PASS' : 'FAIL'}] ${label}${ok ? '' : ` — ${detail.slice(0, 600)} — ${WHERE}`}`)
}
const reportLines = (seat: number): string[] => [`REPORT-${seat} first`, ...Array.from({ length: 1_250 }, (_, line) => `seat ${seat} line ${line} found item ${(line * 7919) % 10007}`), `REPORT-${seat} last`]
const brief = (seat: number): string => `REPORT-BRIEF-${seat}: report back.`
const reading = { kind: 'tool_use', name: 'Read', id: 'read-report', input: { file_path: '' }, whenSaid: 'Open the first report.' } satisfies ScriptedTurn
const turns: ScriptedTurn[] = [
  { kind: 'stream', blocks: [], gapMs: 0, usage: { input_tokens: WINDOW - LEFT, output_tokens: 10 }, tools: Array.from({ length: SEATS }, (_, seat) => ({ id: `launch-${seat}`, name: 'Crewmate', input: { description: `report ${seat}`, prompt: brief(seat) } })), whenSaid: ASK },
  ...Array.from({ length: SEATS }, (_, seat): ScriptedTurn => ({ kind: 'text', text: reportLines(seat).join('\n'), whenSaid: brief(seat) })),
  { kind: 'text', text: 'The four are in.', whenBody: `launch-${SEATS - 1}` },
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
      await runner.waitFor('the crewmates report back', row => row.type === 'outcome' && row.turn === 1, 60_000)
      const first = resultsIn(api).get('launch-0') ?? ''
      const ref = /\[Report shortened to fit this delivery\. Full report: (mercury:\/\/agent\/[\w-]+\?child=report)/.exec(first)?.[1]
      check('the first report reaches the lead cut, naming its report ref', ref !== undefined && reportLines(0).some(line => !first.includes(line)), first.slice(0, 300))
      reading.input.file_path = ref ?? ''
      await runner.prompt('Open the first report.')
      await runner.waitFor('the open turn ends', row => row.type === 'outcome' && row.turn === 2, 60_000)
      const read = resultsIn(api).get('read-report') ?? ''
      const missing = reportLines(0).filter(line => !read.includes(line))
      check('the report ref returns every line of that crewmate\'s report', read !== '' && missing.length === 0, `${missing.length} of ${reportLines(0).length} lines missing, first ${JSON.stringify(missing[0])}; read ${read.length} chars`)
    },
    { model: 'claude-fable-5-1', argv: ['--allowed-tools', 'Crewmate', 'Read'] },
  )
} catch (error) {
  check('the lead and its crewmates ran to their end', false, String(error))
}
console.log(`report ref whole: ${failures} failed`)
process.exit(failures ? 1 : 0)
