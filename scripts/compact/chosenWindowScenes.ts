import { randomUUID } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { recordToEntry } from '../../src/sessions/fabric/entryCodec.ts'
import { historyLines } from '../../src/sessions/transcripts/historyParts.ts'
import { transcriptFiles } from '../daemon/dupline-world.ts'
import { liveFactsOf, withFixtureRunner } from '../lib/builtProduct.ts'
import type { CapturedRequest, FixtureApi, ScriptedTurn } from '../lib/fixtureApi.ts'
import type { HostedRunner } from '../lib/runnerHost.ts'

const MODEL = 'claude-fable-5-2'
export const FOLD = 'Write the running record of this conversation'
export const SUMMARY = '<summary>Where Work Stands: The notes of the earlier turns are recorded and nothing is open.</summary>'
export const CHOSEN = 100_000
export const CHOSEN_FOLD_LINE = 64_500
export const CHOSEN_BLOCKING_LIMIT = 77_000
export const STEP = 10_000
export const BASE = 11_048
export const TURNS = 40
export const REPORTED = BASE + STEP * TURNS
export const note = (turn: number, index: number): string => `Turn ${turn} note ${index + 1}: module ${(index * 7919 + turn) % 1000} changed and its ${(index * 31) % 97} checks pass.`
export const notes = (turn: number, chars: number): string => {
  const out: string[] = []
  for (let index = 0, size = 0; size < chars; index++) {
    const line = note(turn, index)
    out.push(line)
    size += line.length + 1
  }
  return out.join(' ')
}
export const long = (turn: number, inputTokens: number, chars = 24_000, outputTokens = STEP): ScriptedTurn => ({ kind: 'text', text: notes(turn, chars), usage: { input_tokens: inputTokens, output_tokens: outputTokens } })
export const said = (text: string, inputTokens: number): ScriptedTurn => ({ kind: 'text', text, usage: { input_tokens: inputTokens, output_tokens: 40 } })

let failures = 0
export function check(label: string, ok: boolean, seen: unknown, change: string): void {
  if (!ok) failures++
  console.log(`${ok ? 'PASS' : 'FAIL'} ${label}${ok ? '' : `: ${typeof seen === 'string' ? seen : JSON.stringify(seen)} — change: ${change}`}`)
}
export const failed = (): number => failures

export const sent = (api: FixtureApi): CapturedRequest[] => api.messageRequests().filter(request => !request.path.includes('count_tokens'))
export const summaries = (api: FixtureApi): CapturedRequest[] => sent(api).filter(request => request.raw.includes(FOLD))
export const turnsSent = (api: FixtureApi): CapturedRequest[] => sent(api).filter(request => !request.raw.includes(FOLD))
export const tokensOf = (request: CapturedRequest | undefined): number => (request === undefined ? Number.NaN : Math.ceil(request.raw.length / 4))
export const wordsOf = (row: Record<string, unknown>): string => String(row.answer ?? (row.error as { message?: string } | undefined)?.message ?? '')
export const noticesOf = (runner: HostedRunner): string[] => runner.rows.filter(row => row.type === 'notice').map(row => String(row.text ?? ''))
export const aboutTheWindow = (texts: string[]): string[] => texts.filter(text => text.includes('auto-compact window'))
export const landed = (runner: HostedRunner): number => runner.rows.filter(row => row.type === 'compaction' && row.state === 'ended' && row.exit === 'landed').length

export function refusalsStored(home: string, session: string): string[] {
  const file = transcriptFiles(join(home, 'projects')).find(path => path.endsWith(`${session}.jsonl`))
  if (file === undefined) return []
  const out: string[] = []
  for (const line of historyLines(file)) {
    const row = recordToEntry(JSON.parse(line.toString('utf8'))) as { type?: string; isApiErrorMessage?: boolean; message?: { content?: unknown } }
    if (row.type !== 'assistant' || row.isApiErrorMessage !== true || !Array.isArray(row.message?.content)) continue
    out.push((row.message.content as Array<{ type?: string; text?: string }>).filter(block => block.type === 'text').map(block => block.text ?? '').join('\n'))
  }
  return out
}

export function choose(home: string, settings: Record<string, unknown>): void {
  const file = join(home, '.mercury.json')
  let config: Record<string, unknown> = {}
  try {
    config = JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>
  } catch {
    config = {}
  }
  writeFileSync(file, JSON.stringify({ ...config, ...settings }))
}

export async function foldPointOf(runner: HostedRunner): Promise<number | null> {
  const context = (await liveFactsOf(runner)).usage.context
  return context === undefined || context.compactAtPct === null ? null : Math.round((context.compactAtPct * context.window) / 100)
}

export async function foldPointReads(runner: HostedRunner, foldPoint: number | null): Promise<boolean> {
  for (const deadline = Date.now() + 20_000; Date.now() < deadline; ) {
    if ((await foldPointOf(runner)) === foldPoint) return true
    await new Promise(resume => setTimeout(resume, 100))
  }
  return false
}

export async function turn(runner: HostedRunner, ordinal: number, words: string, id?: string): Promise<Record<string, unknown>> {
  await runner.prompt(words, id === undefined ? undefined : { id })
  return runner.waitFor(`turn ${ordinal}`, row => row.type === 'outcome' && row.turn === ordinal, 180_000)
}

export async function grow(runner: HostedRunner, turns: number): Promise<void> {
  for (let ordinal = 1; ordinal <= turns; ordinal++) await turn(runner, ordinal, `record the notes of part ${ordinal}`)
}

export const grown = (): ScriptedTurn[] => Array.from({ length: TURNS }, (_, index) => long(index + 1, BASE + STEP * index))

type Scene = { home: string; session: string; runner: HostedRunner; api: FixtureApi }

export async function scene(turns: ScriptedTurn[], use: (scene: Scene) => Promise<void>, opts: { settings?: Record<string, unknown>; argv?: (home: string) => string[]; env?: Record<string, string> } = {}): Promise<void> {
  const home = mkdtempSync(join(tmpdir(), 'chosen-window-'))
  const session = randomUUID()
  try {
    if (opts.settings !== undefined) choose(home, opts.settings)
    await withFixtureRunner(
      turns,
      async (runner, api) => {
        await use({ home, session, runner, api })
        await runner.stop()
      },
      { model: MODEL, argv: ['--session-id', session, ...(opts.argv?.(home) ?? [])], env: { MERCURY_CONFIG_DIR: home, MERCURY_SESSION_KIND: 'oculus', ...opts.env } },
    )
  } finally {
    rmSync(home, { recursive: true, force: true })
  }
}
