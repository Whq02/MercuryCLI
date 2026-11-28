import { randomUUID } from 'node:crypto'
import { existsSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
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

export const ask = (n: number): string => `ask ${pad(n)}`
export const answer = (n: number): string => `ANSWER-${pad(n)}.`
export const KEPT_COMMAND = '/advise'

export type TwoFoldMark = 'after the first fold' | 'before the second fold' | 'after the second fold'
type Step = { say: string; mark?: TwoFoldMark }

const STEPS: Step[] = [
  { say: ask(1) }, { say: ask(2) }, { say: ask(3) }, { say: KEPT_COMMAND }, { say: ask(4) }, { say: ask(5) }, { say: ask(6) },
  { say: '/compact', mark: 'after the first fold' },
  { say: ask(7) }, { say: ask(8) }, { say: KEPT_COMMAND }, { say: ask(9) }, { say: ask(10) }, { say: ask(11) }, { say: ask(12) },
  { say: ask(13), mark: 'before the second fold' },
  { say: '/compact', mark: 'after the second fold' },
]
const REPLIES: ScriptedTurn[] = [
  ...Array.from({ length: 13 }, (_, i): ScriptedTurn => ({ kind: 'text', text: i < 3 ? `${answer(i + 1)} ${notes(`A${i + 1}`, 200)}` : answer(i + 1) })),
  { kind: 'text', text: '<summary>FIRST-SUMMARY: the notes were recorded.</summary>', whenBody: FOLD_ASK },
  { kind: 'text', text: '<summary>SECOND-SUMMARY: the notes were recorded and the questions answered.</summary>', whenBody: FOLD_ASK },
]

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

export async function driveTwoFolds(home: string, at: (mark: TwoFoldMark, file: string, sid: string) => Promise<void>): Promise<void> {
  const sid = randomUUID()
  await withFixtureRunner(REPLIES, async runner => {
    for (const step of STEPS) {
      const from = runner.rows.length
      await runner.prompt(step.say)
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
  const connector = new DaemonSessionConnector({ sessionId: sid, runnerId: '', title: 'two folds', projectLabel: 'scratch', workspaceId: join(file, '..'), home: join(file, '..') })
  await connector.attach()
  const shown = [...connector.records()]
  connector.detach()
  return { loaded, shown }
}

export async function frameOf(rows: readonly Message[], columns: number): Promise<string> {
  const { renderToString } = await import('../../src/screen/renderer/staticRender.tsx')
  const { Box } = await import('../../src/screen/themedRenderer.ts')
  const { AppStateProvider } = await import('../../src/screen/app-state/AppState.tsx')
  const { composeTranscript } = await import('../../src/screen/messages/Messages.tsx')
  const { MessageRow } = await import('../../src/screen/messages/MessageRow.tsx')
  const { normalizeMessages } = await import('../../src/engine/message-shapes/normalize.ts')
  const { isNotEmptyMessage } = await import('../../src/engine/message-shapes/text.ts')
  const composition = composeTranscript({ normalized: normalizeMessages([...rows]).filter(isNotEmptyMessage), syntheticStreamingRows: [], verbose: false, fullscreen: true, isTranscriptMode: false, truncateTranscript: false, tools: [], inProgressToolUseIDs: new Set() })
  const body = React.createElement(Box, { flexDirection: 'column' }, ...composition.collapsed.map((message, index) => React.createElement(MessageRow, {
    key: message.uuid, message, isUserContinuation: false, hasContentAfter: index < composition.collapsed.length - 1, tools: [], verbose: false,
    inProgressToolUseIDs: new Set<string>(), streamingToolUseIDs: new Set<string>(), screen: 'prompt', canAnimate: false, lastThinkingBlockId: null, latestBashOutputUUID: null,
    columns, isLoading: false, lookups: composition.lookups,
  })))
  return stripVTControlCharacters(await renderToString(React.createElement(AppStateProvider, { children: body }), columns))
}
