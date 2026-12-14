#!/usr/bin/env bun
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { builtWorld, withFixtureRunner } from '../lib/builtProduct.ts'
import type { ScriptedTurn } from '../lib/fixtureApi.ts'

const MODEL = 'claude-window-proof'
const WINDOW = 64_000
const FOLD = 'Write the running record of this conversation'
const SESSION = '6f0a3c1e-52d4-4b7a-9c1d-2e8f7a6b5c4d'
const WHERE = 'the room a request asks for is the window less the context gauge (fitOutputTokensForRequest in src/engine/requests/outputFit.ts), and the gauge adds to the provider\'s last count only while the digest of the rows before that answer still matches (requestGaugeView in src/engine/run/requestGauge.ts, read through sequenceDigest in src/engine/run/sequenceDigest.ts)'
let failures = 0
function check(label: string, ok: boolean, detail = ''): void {
  if (!ok) failures++
  console.log(`[${ok ? 'PASS' : 'FAIL'}] ${label}${ok ? '' : ` — ${detail.slice(0, 700)} — ${WHERE}`}`)
}

const guard = setTimeout(() => {
  console.log('TIMEOUT — the request-room drive exceeded 240s')
  process.exit(1)
}, 240_000)
guard.unref?.()

const FIRST = Array.from({ length: 9 }, (_, n) => 20_000 + 1_300 * n + 7 * n * n)
const SECOND = Array.from({ length: 6 }, (_, n) => 32_300 + 310 * n + 3 * n * n)
const OVER = 40_000
const THIRD = Array.from({ length: 6 }, (_, n) => 12_000 + 700 * n + 11 * n * n)
const PROMPTS = ['Read pages 0 to 8, one at a time.', 'Now pages 20 to 25, one at a time.', 'Now pages 40 to 46, one at a time.']
const page = (n: number): string => `page-${String(n).padStart(2, '0')}.txt`

type Asked = { prompt: number; fold: boolean; room: number; rows: string[] }
type World = ReturnType<typeof builtWorld>

function worldOf(): World {
  const world = builtWorld()
  writeFileSync(join(world.env.MERCURY_CONFIG_DIR!, 'settings.json'), JSON.stringify({ models: { [MODEL]: { contextWindow: WINDOW, maxOutputTokens: WINDOW } } }))
  for (let n = 0; n < 50; n++) writeFileSync(join(world.cwd, page(n)), `page ${String(n).padStart(2, '0')} ${'lorem ipsum dolor sit amet '.repeat(20)}\n`)
  return world
}

function reads(world: World, from: number, counts: readonly number[]): ScriptedTurn[] {
  return counts.map((count, n): ScriptedTurn => ({ kind: 'tool_use', name: 'Read', id: `call_page_${from + n}`, input: { file_path: join(world.cwd, page(from + n)) }, model: MODEL, usage: { input_tokens: count, output_tokens: 40 } }))
}
const said = (count: number): ScriptedTurn => ({ kind: 'text', text: 'Those pages are read.', model: MODEL, usage: { input_tokens: count, output_tokens: 40 } })
const scriptOf = (world: World): ScriptedTurn[][] => [
  [...reads(world, 0, FIRST), said(31_900)],
  [...reads(world, 20, SECOND), said(34_400)],
  [
    ...reads(world, 40, [OVER]),
    { kind: 'text', text: '<summary>\n1. Where Work Stands: pages 0 to 8 and 20 to 25 are read; pages 41 to 46 are next.\n</summary>', model: MODEL, whenBody: FOLD, usage: { input_tokens: 9_000, output_tokens: 60 } },
    ...reads(world, 41, THIRD),
    said(16_300),
  ],
]

async function chat(replacedAfterFirst: boolean): Promise<{ asked: Asked[]; unsettled: string[] }> {
  const world = worldOf()
  const asked: Asked[] = []
  const unsettled: string[] = []
  const script = scriptOf(world)
  const quoted = (path: string): string => JSON.stringify(path).slice(1, -1)
  const steady = (row: unknown): string => JSON.stringify(row, (key, inner: unknown) => (key === 'cache_control' ? undefined : inner)).split(quoted(world.cwd)).join('<cwd>').split(quoted(world.home)).join('<home>')
  const drive = async (argv: string[], turns: ScriptedTurn[], prompts: number[]): Promise<void> => {
    await withFixtureRunner(
      turns,
      async (runner, api) => {
        let seen = 0
        for (const prompt of prompts) {
          const settled = runner.rows.filter(row => row.type === 'outcome').length
          await runner.prompt(PROMPTS[prompt]!)
          await runner.waitFor(`the answer to prompt ${prompt + 1}`, () => runner.rows.filter(row => row.type === 'outcome').length > settled, 120_000)
          const all = api.messageRequests().filter(row => !row.path.includes('count_tokens'))
          for (const row of all.slice(seen)) {
            const body = row.body as { max_tokens?: number; messages?: unknown[] }
            asked.push({ prompt, fold: row.raw.includes(FOLD), room: body.max_tokens ?? 0, rows: (body.messages ?? []).map(steady) })
          }
          seen = all.length
        }
        for (const row of runner.rows) if (row.type === 'outcome' && row.status !== 'completed') unsettled.push(JSON.stringify(row).slice(0, 300))
      },
      { world, model: MODEL, argv: ['--mode', 'sovereign', ...argv] },
    )
  }
  if (replacedAfterFirst) {
    await drive(['--session-id', SESSION], script[0]!, [0])
    await drive(['--resume', SESSION], [...script[1]!, ...script[2]!], [1, 2])
  } else {
    await drive(['--session-id', SESSION], script.flat(), [0, 1, 2])
  }
  return { asked, unsettled }
}

function stepsOff(asked: readonly Asked[], counts: readonly number[]): string[] {
  const off: string[] = []
  for (let n = 2; n < counts.length; n++) {
    const less = asked[n]!.room - asked[n + 1]!.room
    const grew = counts[n]! - counts[n - 1]!
    if (less !== grew) off.push(`request ${n + 2} asks for ${less} less room where the count grew ${grew}`)
  }
  return off
}

function carriesLast(asked: readonly Asked[]): string[] {
  const off: string[] = []
  for (let n = 1; n < asked.length; n++) {
    const before = asked[n - 1]!.rows
    const now = asked[n]!.rows
    if (now.length <= before.length || before.some((row, at) => row !== now[at])) off.push(`request ${n + 1} (${now.length} rows) does not begin with the ${before.length} rows of request ${n}`)
  }
  return off
}

const whole = await chat(false)
const swapped = await chat(true)
const turns = [whole.asked.filter(row => row.prompt === 0), whole.asked.filter(row => row.prompt === 1), whole.asked.filter(row => row.prompt === 2)]
const folds = turns[2]!.filter(row => row.fold)
const afterFold = turns[2]!.slice(turns[2]!.findIndex(row => row.fold) + 1)
const shape = whole.asked.map(row => `${row.prompt + 1}${row.fold ? 'F' : ''}:${row.room}`).join(' ')

check('every turn of the chat settles, with and without a replaced runner', whole.unsettled.length === 0 && swapped.unsettled.length === 0, [...whole.unsettled, ...swapped.unsettled].join(' | '))
check(`the chat makes the scripted requests and no other: ${FIRST.length + 1}, ${SECOND.length + 1}, then one over the line, one summary and ${THIRD.length + 1}`, turns[0]!.length === FIRST.length + 1 && turns[1]!.length === SECOND.length + 1 && turns[2]!.length === THIRD.length + 3 && folds.length === 1 && turns[2]![1]?.fold === true, shape)
check('while the chat grows, each request asks for exactly as much less room as the provider said its count grew', stepsOff(turns[0]!, FIRST).length === 0 && stepsOff(turns[1]!, SECOND).length === 0, [...stepsOff(turns[0]!, FIRST), ...stepsOff(turns[1]!, SECOND)].join('; ') + ` · ${shape}`)
check('each request before the fold begins with every row of the one before it, byte for byte', carriesLast([...turns[0]!, ...turns[1]!, turns[2]![0]!]).length === 0, carriesLast([...turns[0]!, ...turns[1]!, turns[2]![0]!]).join('; '))
check('the request after the summary asks for more room than the one that went over the line', afterFold.length === THIRD.length + 1 && afterFold[0]!.room > turns[2]![0]!.room, shape)
check('after the fold the room follows the provider\'s count again, and each request carries the one before it', stepsOff(afterFold, THIRD).length === 0 && carriesLast(afterFold).length === 0, [...stepsOff(afterFold, THIRD), ...carriesLast(afterFold)].join('; ') + ` · ${shape}`)
check('a runner that replaces the first after one turn makes the same requests in the same order', swapped.asked.length === whole.asked.length && swapped.asked.every((row, n) => row.prompt === whole.asked[n]!.prompt && row.fold === whole.asked[n]!.fold), swapped.asked.map(row => `${row.prompt + 1}${row.fold ? 'F' : ''}`).join(' '))
const roomsApart = whole.asked.flatMap((row, n) => (row.room === swapped.asked[n]?.room ? [] : [`request ${n + 1}: ${row.room} against ${swapped.asked[n]?.room}`]))
check('and asks for the same room in every one of them', roomsApart.length === 0, roomsApart.join('; '))
const untilFold = whole.asked.findIndex(row => row.fold)
const rowsApart = whole.asked.slice(0, untilFold).flatMap((row, n) => (row.rows.join('\n') === swapped.asked[n]?.rows.join('\n') ? [] : [`request ${n + 1}`]))
check('and sends the same rows in every request up to the fold', untilFold > 0 && rowsApart.length === 0, rowsApart.join(', '))

clearTimeout(guard)
console.log(`request room follows the count: ${failures} failed`)
process.exit(failures ? 1 : 0)
