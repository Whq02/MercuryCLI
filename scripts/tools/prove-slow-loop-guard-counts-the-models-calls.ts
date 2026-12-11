#!/usr/bin/env bun
import { mkdtempSync, realpathSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { withFixtureRunner } from '../lib/builtProduct.ts'
import { handoffTurn, type ScriptedTurn } from '../lib/fixtureApi.ts'
import { removeScratch } from '../lib/removeScratch.ts'

const distAt = process.argv.indexOf('--dist')
if (distAt !== -1) process.env.MERCURY_PROOF_DIST = resolve(process.argv[distAt + 1] ?? '')

const FIX = 'runToolUse in src/engine/tool-dispatch/toolExecution.ts joins a call to the loop guard\'s round only when the model issued it: a call the Eval bridge marks calledByProgram is neither opened, recorded nor closed there'
const THIRD = 'Loop check: this is the third identical tool call'
const AGAIN = 'failed again with the same arguments'
const STOPPED = 'Stopped after 3 failed Read calls'
const PROMPT = 'Make the calls, one after the other.'
const project = realpathSync(mkdtempSync(join(tmpdir(), 'loop-count-')))
const notes = join(project, 'notes.txt')
writeFileSync(notes, `${Array.from({ length: 60 }, (_, i) => `needle on line ${i + 1} of the notes, with words enough to fill the line`).join('\n')}\n`)

let failures = 0
function check(label: string, ok: boolean, detail: string): void {
  if (!ok) failures++
  console.log(`[${ok ? 'PASS' : 'FAIL'}] ${label}${ok ? '' : ` — ${detail.slice(0, 700)} — ${FIX}`}`)
}

type Call = { name: string; input: Record<string, unknown> }
type Block = { type?: string; tool_use_id?: string; content?: unknown }
type Turn = { status: string; requests: number; told: string; answers: string[]; seen: string }

function textOf(content: unknown): string {
  if (typeof content === 'string') return content
  return Array.isArray(content) ? content.map(block => String((block as { text?: unknown }).text ?? '')).join('') : ''
}

async function turnOf(calls: Call[]): Promise<Turn> {
  const ids = calls.map((_, at) => `toolu_step_${at}`)
  const script: ScriptedTurn[] = calls.map((call, at) => ({ kind: 'tool_use', id: ids[at]!, name: call.name, input: call.input, ...(at === 0 ? { whenSaid: PROMPT } : { whenBody: ids[at - 1]! }) }))
  return withFixtureRunner(
    [...script, { kind: 'text', text: 'The calls are done.', whenBody: ids.at(-1)! }, handoffTurn()],
    async (runner, api) => {
      await runner.prompt(PROMPT)
      const outcome = await runner.waitFor('the turn ends', row => row.type === 'outcome', 90_000)
      const requests = api.messageRequests().filter(request => !request.path.includes('count_tokens') && request.raw.includes(PROMPT))
      const last = requests.at(-1)
      const results = new Map<string, string>()
      for (const message of (last?.body as { messages?: Array<{ content?: unknown }> } | null)?.messages ?? []) {
        if (!Array.isArray(message.content)) continue
        for (const block of message.content as Block[]) if (block.type === 'tool_result' && block.tool_use_id !== undefined) results.set(block.tool_use_id, textOf(block.content))
      }
      const told = last?.raw ?? ''
      const answers = ids.map(id => results.get(id) ?? '')
      return { status: String(outcome.status), requests: requests.length, told, answers, seen: `status ${String(outcome.status)}, ${requests.length} requests, answers ${JSON.stringify(answers.map(answer => answer.slice(0, 90)))}, ${[THIRD, AGAIN, STOPPED].filter(words => told.includes(words) || JSON.stringify(outcome).includes(words)).join(' + ') || 'no loop words'}` }
    },
    { cwd: project, argv: ['--sovereign'] },
  )
}

const cell = (code: string): Call => ({ name: 'Eval', input: { language: 'js', code: `{ ${code} }` } })
const absent = { file_path: join(project, 'absent.txt') }
const grepInput = { pattern: 'needle', output_mode: 'content', path: notes }
const grep: Call = { name: 'Grep', input: grepInput }
const read: Call = { name: 'Read', input: absent }
const tries = cell(`const ok = []; for (let i = 0; i < 3; i++) ok.push((await tool.attempt.Read(${JSON.stringify(absent)})).ok); console.log(JSON.stringify(ok))`)
const search = cell(`console.log((await tool.Grep(${JSON.stringify(grepInput)})).length)`)

try {
  const failing = await turnOf([read, read, read])
  check('the model sends one failing Read three times: the turn is stopped', failing.status === 'loop_stopped' && failing.seen.includes(STOPPED), failing.seen)

  const same = await turnOf([grep, grep, grep])
  check('the model sends one Grep three times: the loop check comes at the third', same.status === 'completed' && same.told.includes(THIRD), same.seen)

  const polled = await turnOf([tries])
  check('a cell tries one failing Read three times: the turn goes on', polled.status === 'completed' && polled.requests === 2, polled.seen)
  check('and the model gets the cell\'s result, with no word of a loop', polled.answers[0]!.startsWith('[false,false,false]') && !polled.told.includes(AGAIN) && !polled.told.includes(STOPPED), polled.seen)

  const repeated = await turnOf([search, search, search])
  check('the model sends one cell three times, with a call inside it: the loop check comes at the third', repeated.status === 'completed' && repeated.told.includes(THIRD) && repeated.answers.every(answer => /^\d{4,}\n/.test(answer)), repeated.seen)

  const mixed = await turnOf([grep, grep, search])
  check('the model sends one Grep twice, then a cell makes it: no loop check, and the cell has the whole result', mixed.status === 'completed' && !mixed.told.includes(THIRD) && /^\d{4,}\n/.test(mixed.answers[2]!), mixed.seen)
} finally {
  removeScratch(project)
}
console.log(`the loop guard counts the model's calls: ${failures} failed`)
process.exit(failures ? 1 : 0)
