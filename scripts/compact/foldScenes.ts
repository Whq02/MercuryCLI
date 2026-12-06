import { randomUUID } from 'node:crypto'
import { cpSync, existsSync, mkdirSync, readdirSync, writeFileSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'
import { stripVTControlCharacters } from 'node:util'
import React from 'react'
import { withFixtureRunner } from '../lib/builtProduct.ts'
import type { ScriptedTurn } from '../lib/fixtureApi.ts'
import type { Message } from '../../src/engine/message-shapes/message.ts'
import type { SerializedMessage } from '../../src/sessions/transcripts/transcriptEntries.ts'

const FOLD_ASK = 'Write the running record of this conversation'
const MODEL = 'claude-opus-4-6'
const pad = (n: number): string => String(n).padStart(2, '0')
const notes = (tag: string, count: number): string => Array.from({ length: count }, (_, i) => `${tag} note ${i + 1}: module ${(i * 7919) % 1000} changed and its ${(i * 31) % 97} checks pass.`).join(' ')
const NOTE_TOKENS = 14
const weighing = (tag: string, tokens: number): string => notes(tag, Math.ceil(tokens / NOTE_TOKENS))
const said = (text: string): ScriptedTurn => ({ kind: 'text', text })
const summary = (words: string): ScriptedTurn => ({ kind: 'text', text: `<summary>Where Work Stands: ${words}</summary>`, whenBody: FOLD_ASK })
const read = (file: string): ScriptedTurn => ({ kind: 'tool_use', name: 'Read', input: { file_path: file } })

function noteFiles(home: string, count: number, lines: number): string[] {
  const dir = join(home, 'notes')
  mkdirSync(dir, { recursive: true })
  return Array.from({ length: count }, (_, n) => {
    const file = join(dir, `note-${pad(n + 1)}.txt`)
    writeFileSync(file, Array.from({ length: lines }, (_, line) => `note ${pad(n + 1)} line ${line + 1}: the crew keeps a ledger of what each seat holds.`).join('\n') + '\n')
    return file
  })
}

export const ask = (n: number): string => `ask ${pad(n)}`
export const answer = (n: number): string => `ANSWER-${pad(n)}.`
export const KEPT_COMMAND = '/advise'
export const LONG_TURN_PROMPT = 'read the thirteen notes'
export const LONG_TURN_REPLY = 'LONG-TURN-DONE.'
export const FIRE_WORDS = 'SCHEDULED-FIRE: read the note'
export const FIRE_REPLY = 'FIRE-DONE.'

type Step<M extends string> = { say: string; mark?: M; origin?: { kind: 'saturn'; fire: 'cron'; firedAt: string } }
type FoldScene<M extends string> = { steps: Step<M>[]; replies: ScriptedTurn[] }

const { getFoldTailTokenBudget } = await import('../../src/engine/compaction-window/autoFoldWindow.ts')
const TAIL = getFoldTailTokenBudget(MODEL)
const TWO_FOLDS_WEIGHTS: Record<number, number> = { 1: 2_800, 2: TAIL * 0.09, 3: TAIL * 0.45, 10: TAIL * 0.2, 11: TAIL * 0.2, 12: TAIL * 0.2 }

export const TWO_FOLDS: FoldScene<'after the first fold' | 'before the second fold' | 'after the second fold'> = {
  steps: [
    { say: ask(1) }, { say: ask(2) }, { say: ask(3) }, { say: KEPT_COMMAND }, { say: ask(4) }, { say: ask(5) }, { say: ask(6) },
    { say: '/compact', mark: 'after the first fold' },
    { say: ask(7) }, { say: ask(8) }, { say: KEPT_COMMAND }, { say: ask(9) }, { say: ask(10) }, { say: ask(11) }, { say: ask(12) },
    { say: ask(13), mark: 'before the second fold' },
    { say: '/compact', mark: 'after the second fold' },
  ],
  replies: [
    ...Array.from({ length: 13 }, (_, i) => said(TWO_FOLDS_WEIGHTS[i + 1] === undefined ? answer(i + 1) : `${answer(i + 1)} ${weighing(`A${i + 1}`, TWO_FOLDS_WEIGHTS[i + 1]!)}`)),
    summary('FIRST-SUMMARY: the notes were recorded.'),
    summary('SECOND-SUMMARY: the notes were recorded and the questions answered.'),
  ],
}

export function longTurn(home: string): FoldScene<'after the first fold' | 'after the second fold'> {
  return {
    steps: [{ say: LONG_TURN_PROMPT }, { say: '/compact', mark: 'after the first fold' }, { say: ask(2) }, { say: ask(3) }, { say: '/compact', mark: 'after the second fold' }],
    replies: [...noteFiles(home, 13, 160).map(read), said(LONG_TURN_REPLY), summary('FIRST-SUMMARY: four notes were read.'), said(answer(2)), said(answer(3)), summary('SECOND-SUMMARY: six notes were read.')],
  }
}

export function scheduledFire(home: string): FoldScene<'after the fold'> {
  return {
    steps: [{ say: ask(1) }, { say: FIRE_WORDS, origin: { kind: 'saturn', fire: 'cron', firedAt: new Date().toISOString() } }, { say: '/compact', mark: 'after the fold' }],
    replies: [said(`${answer(1)} ${notes('A1', 600)}`), ...noteFiles(home, 1, 20).map(read), said(FIRE_REPLY), summary('FIRST-SUMMARY: the notes were recorded.')],
  }
}

function transcriptOf(dir: string, name: string): string | undefined {
  if (!existsSync(dir)) return undefined
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      const found = transcriptOf(join(dir, entry.name), name)
      if (found !== undefined) return found
    } else if (entry.name === name) return join(dir, entry.name)
  }
  return undefined
}

export async function driveFoldScene<M extends string>(home: string, scene: FoldScene<M>, at: (mark: M, file: string, sid: string) => Promise<void>): Promise<void> {
  const sid = randomUUID()
  await withFixtureRunner(scene.replies, async runner => {
    runner.onAsk(() => ({ outcome: 'allow' }))
    for (const step of scene.steps) {
      const from = runner.rows.length
      await runner.prompt(step.say, step.origin === undefined ? {} : { origin: step.origin })
      const outcome = await runner.waitFor(`the turn of ${JSON.stringify(step.say)} ends`, row => row.type === 'outcome' && runner.rows.indexOf(row) >= from, 120_000)
      if (outcome.status !== 'completed') throw new Error(`the scene's step ${JSON.stringify(step.say)} ended ${String(outcome.status)}: ${JSON.stringify(outcome.error ?? outcome.answer ?? null)}`)
      if (step.mark === undefined) continue
      const file = transcriptOf(join(home, 'projects'), `${sid}.jsonl`)
      if (file === undefined) throw new Error(`the runner wrote no transcript for ${sid} under ${home}`)
      await at(step.mark, file, sid)
    }
  }, { model: MODEL, argv: ['--session-id', sid], env: { MERCURY_CONFIG_DIR: home, MERCURY_SESSION_KIND: 'oculus', MERCURY_CONCOURSE_WORKER: '1', MERCURY_EAGER_FLUSH: '1' } })
}

export async function screenRowsOf(file: string, sid: string): Promise<{ loaded: SerializedMessage[]; shown: Message[] }> {
  const { readTranscriptChainSince, _resetTranscriptReaderForTesting } = await import('../../src/sessions/transcripts/transcriptReader.ts')
  const { DaemonSessionConnector } = await import('../../src/engine/connector/daemonConnector.ts')
  _resetTranscriptReaderForTesting()
  const loaded = [...(await readTranscriptChainSince(file, null)).rows]
  _resetTranscriptReaderForTesting()
  const connector = new DaemonSessionConnector({ sessionId: sid, runnerId: '', title: 'fold scene', projectLabel: 'scratch', workspaceId: join(file, '..'), home: join(file, '..') })
  await connector.attach()
  const shown = [...connector.records()]
  connector.detach()
  return { loaded, shown }
}

export async function composedRowsOf(rows: readonly Message[]) {
  const { composeTranscript } = await import('../../src/screen/messages/Messages.tsx')
  const { normalizeMessages } = await import('../../src/engine/message-shapes/normalize.ts')
  const { isNotEmptyMessage } = await import('../../src/engine/message-shapes/text.ts')
  return composeTranscript({ normalized: normalizeMessages([...rows]).filter(isNotEmptyMessage), syntheticStreamingRows: [], verbose: false, fullscreen: true, isTranscriptMode: false, truncateTranscript: false, tools: [], inProgressToolUseIDs: new Set() })
}

export function keptCopy(home: string, file: string, label: string): string {
  const dir = join(home, 'marks', label)
  mkdirSync(dir, { recursive: true })
  const parts = join(dirname(file), basename(file, '.jsonl'))
  if (existsSync(parts)) cpSync(parts, join(dir, basename(file, '.jsonl')), { recursive: true })
  cpSync(file, join(dir, basename(file)))
  return join(dir, basename(file))
}

export async function mirrorOf(file: string, cap = 500) {
  const { openWorkerTranscript } = await import('../../src/screen/concourse-model/workerTranscript.ts')
  const { deriveTranscriptRows, foldWorkerRecord, mergeFoldedMessages } = await import('../../src/screen/concourse/workerTranscriptFold.ts')
  let list: Message[] = []
  let seq = 0
  openWorkerTranscript(file, (records, rewound) => {
    function* folded(): Generator<Message> {
      for (const record of records) {
        const message = foldWorkerRecord(record, `attach-e${seq++}`)
        if (message !== null) yield message
      }
    }
    list = mergeFoldedMessages(rewound ? [] : list, folded(), cap)
  }, cap)
  return { list, ...deriveTranscriptRows(list, []) }
}

type Composition = Pick<Awaited<ReturnType<typeof composedRowsOf>>, 'collapsed' | 'lookups'>

export async function mounted(composition: Composition, columns: number): Promise<string> {
  const { renderToString } = await import('../../src/screen/renderer/staticRender.tsx')
  const { Box } = await import('../../src/screen/themedRenderer.ts')
  const { AppStateProvider } = await import('../../src/screen/app-state/AppState.tsx')
  const { MessageRow } = await import('../../src/screen/messages/MessageRow.tsx')
  const body = React.createElement(Box, { flexDirection: 'column' }, ...composition.collapsed.map((message, index) => React.createElement(MessageRow, {
    key: message.uuid, message, isUserContinuation: false, hasContentAfter: index < composition.collapsed.length - 1, tools: [], verbose: false,
    inProgressToolUseIDs: new Set<string>(), streamingToolUseIDs: new Set<string>(), screen: 'prompt', canAnimate: false, lastThinkingBlockId: null, latestBashOutputUUID: null,
    columns, isLoading: false, lookups: composition.lookups,
  })))
  return stripVTControlCharacters(await renderToString(React.createElement(AppStateProvider, { children: body }), columns))
}

export async function frameOf(rows: readonly Message[], columns: number): Promise<string> {
  return mounted(await composedRowsOf(rows), columns)
}
