import { withFixtureRunner } from './builtProduct.ts'
import { handoffTurn, type ScriptedTurn } from './fixtureApi.ts'

export type ToolCall = { name: string; input: Record<string, unknown> }
export type ToolVerdict = { id: string; asked: string | null; askedRule: string | null; refused: boolean; said: string }
export type ToolRound = { mode?: string; calls: ToolCall[] | ((earlier: ToolVerdict[][]) => ToolCall[]) }

type Block = { type?: string; tool_use_id?: string; content?: unknown; is_error?: boolean }
type Tools = Array<ToolCall & { id: string }>

const idOf = (round: number, call: number): string => `toolu_round${round}_call${call}`
const promptOf = (round: number): string => `Round ${round} of the tool calls.`

function textOf(content: unknown): string {
  if (typeof content === 'string') return content
  return Array.isArray(content) ? content.map(block => String((block as { text?: unknown }).text ?? '')).join('') : ''
}

export async function toolVerdicts(rounds: ToolRound[], opts: NonNullable<Parameters<typeof withFixtureRunner>[2]> & { answer?: 'allow' | 'deny' } = {}): Promise<ToolVerdict[][]> {
  const scripted = rounds.map((_, r) => ({ call: { kind: 'stream', blocks: [], gapMs: 0, tools: [] as Tools, whenSaid: promptOf(r) }, done: { kind: 'text', text: `Round ${r} is done.`, whenBody: idOf(r, 0) } }) satisfies { call: ScriptedTurn; done: ScriptedTurn })
  return withFixtureRunner(
    [...scripted.flatMap(turn => [turn.call, turn.done]), handoffTurn()],
    async (runner, api) => {
      const asked = new Map<string, string>()
      const askedRules = new Map<string, string>()
      runner.onAsk(params => {
        asked.set(params.tool_use_id, params.reason ?? params.description ?? params.title ?? '')
        const detail = params.reason_detail as { type?: string; rule?: { ruleValue?: { toolName?: string; ruleContent?: string } } } | undefined
        if (detail?.type === 'rule' && detail.rule?.ruleValue?.toolName !== undefined) askedRules.set(params.tool_use_id, `${detail.rule.ruleValue.toolName}${detail.rule.ruleValue.ruleContent === undefined ? '' : `(${detail.rule.ruleValue.ruleContent})`}`)
        return { outcome: opts.answer ?? 'deny' }
      })
      const verdicts: ToolVerdict[][] = []
      for (const [r, round] of rounds.entries()) {
        const calls = typeof round.calls === 'function' ? round.calls(verdicts) : round.calls
        scripted[r]!.call.tools.push(...calls.map((call, c) => ({ id: idOf(r, c), ...call })))
        if (round.mode !== undefined) await runner.request('session/set_mode', { mode: round.mode })
        await runner.prompt(promptOf(r))
        await runner.waitFor(`round ${r} ends`, row => row.type === 'outcome' && row.turn === r + 1, 60_000)
        const results = new Map<string, Block>()
        for (const request of api.messageRequests()) {
          for (const message of (request.body as { messages?: Array<{ content?: unknown }> } | null)?.messages ?? []) {
            if (!Array.isArray(message.content)) continue
            for (const block of message.content as Block[]) if (block.type === 'tool_result' && block.tool_use_id !== undefined) results.set(block.tool_use_id, block)
          }
        }
        verdicts.push(
          calls.map((_, c) => {
            const result = results.get(idOf(r, c))
            return { id: idOf(r, c), asked: asked.get(idOf(r, c)) ?? null, askedRule: askedRules.get(idOf(r, c)) ?? null, refused: result?.is_error === true, said: textOf(result?.content) }
          }),
        )
      }
      return verdicts
    },
    opts,
  )
}

export type ToolCase = { label: string; call: ToolCall; holds: (verdict: ToolVerdict) => boolean }

export async function judgeToolCases(rounds: Array<{ mode?: string; cases: (earlier: ToolVerdict[][]) => ToolCase[] }>, opts: Parameters<typeof toolVerdicts>[1] = {}): Promise<Array<{ item: ToolCase; verdict: ToolVerdict }>> {
  const posed: ToolCase[][] = []
  const verdicts = await toolVerdicts(
    rounds.map((round, r) => ({
      mode: round.mode,
      calls: earlier => {
        posed[r] = round.cases(earlier)
        return posed[r]!.map(item => item.call)
      },
    })),
    opts,
  )
  return posed.flatMap((cases, r) => cases.map((item, c) => ({ item, verdict: verdicts[r]![c]! })))
}
