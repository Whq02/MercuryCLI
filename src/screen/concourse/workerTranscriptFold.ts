import { useState } from 'react'
import { progressStarts, readSessionProgress, sessionProgressDir, sessionProgressPath } from '../../engine/connector/seatProjections.js'
import { ProjectionFeed } from '../../engine/connector/projectionFeed.js'
import { foldWorkerRecord } from '../../sessions/transcripts/mirrorRecord.js'
import { basename, dirname } from 'node:path'
import { useTimer } from '../effects/effects.js'
import type { Tools } from '../../tools/kit/tool.js'
import type { Message as MessageType } from '../../engine/message-shapes/message.js'
import {
  buildMessageLookups,
  normalizeMessages,
  reorderMessagesInUI,
  shouldShowUserMessage,
} from '../../engine/messages/messages.js'
import { applyGrouping } from '../messages/groupToolUses.js'
import { collapseReadSearchGroups } from '../messages/collapseReadSearch.js'
import { foldShellNotices } from '../messages-list/foldShellNotices.js'
import { thinkingRunRows } from '../messages/thinkingRun.js'
import { injectFoldedPrompts, injectTurnReceipts } from '../cockpit/turnReceipt.js'
import { getMercuryTempDir } from '../../platform/files/mercuryTempDir.js'
import {
  isNullRenderingAttachment,
  isNullRenderingSystemRow,
} from '../messages/nullRenderingAttachments.js'
import { logForDebugging } from '../../platform/logs/debugLog.js'
import { errorMessage } from '../../platform/errors/errors.js'
import { passedOver } from '../../platform/errors/passedOver.js'
import { pollUntil } from '../../platform/async/deadline.js'
import { subscribeClock } from '../../platform/async/cadence.js'


const RECORD_CAP = 500

interface TranscriptFold {
  messages: MessageType[]
  shed: number
}

function mergeFoldedMessages<T extends { uuid: string }>(
  base: readonly T[],
  folded: Iterable<T>,
  cap = Infinity,
  onShed?: () => void,
): T[] {
  const kept = new Map(base.map(row => [row.uuid, row]))
  const shed = new Set<string>()
  for (const row of folded) {
    if (shed.has(row.uuid)) continue
    kept.set(row.uuid, row)
    if (kept.size > cap) {
      const first = kept.keys().next().value!
      kept.delete(first)
      shed.add(first)
      onShed?.()
    }
  }
  return [...kept.values()]
}

function openInitialWorkerTranscript(
  path: string,
  openFn: typeof import('../concourse-model/workerTranscript.js').openWorkerTranscript,
):
  | { ok: true; result: import('../concourse-model/workerTranscript.js').TranscriptReadResult }
  | { ok: false; error: string } {
  try {
    return { ok: true, result: openFn(path) }
  } catch (error) {
    logForDebugging(`[concourse] worker transcript unreadable (${path}): ${error}`)
    return { ok: false, error: errorMessage(error) }
  }
}

export function useWorkerTranscriptFold(
  sessionId: string,
  workspaceId: string,
): { fold: TranscriptFold | null; malformed: number; readError: string | null } {
  const [fold, setFold] = useState<TranscriptFold | null>(null)
  const [malformed, setMalformed] = useState(0)
  const [readError, setReadError] = useState<string | null>(null)
  useTimer(signal => {
    setFold(null)
    setMalformed(0)
    setReadError(null)
    let cursorRef: import('../concourse-model/workerTranscript.js').TranscriptCursor | null = null
    let watcher: import('node:fs').FSWatcher | null = null
    let heartbeat: (() => void) | null = null
    let liftSeq = 0
    let current: TranscriptFold | null = null
    void Promise.all([
      import('../concourse-model/workerTranscript.js'),
      import('node:fs'),
    ]).then(
      ([wt, fs]) => {
        if (signal.aborted) return
        const path = wt.workerTranscriptPath({ sessionId, workspaceId })
        const drain = (): void => {
          if (signal.aborted) return
          let pending: TranscriptFold | null = null
          let seq = liftSeq
          const receive = (records: Iterable<unknown>, rewound: boolean, alreadyShed = 0): void => {
            let changed = rewound || cursorRef === null
            let shed = alreadyShed + (rewound ? 0 : current?.shed ?? 0)
            function* messages(): Generator<MessageType> {
              for (const record of records) {
                const message = foldWorkerRecord(record, `attach-e${seq++}`)
                if (message !== null) {
                  changed = true
                  yield message
                }
              }
            }
            const kept = mergeFoldedMessages(rewound ? [] : current?.messages ?? [], messages(), RECORD_CAP, () => { shed++ })
            if (changed) pending = { messages: kept, shed }
          }
          const opened = openInitialWorkerTranscript(path, p => cursorRef === null
            ? wt.openWorkerTranscript(p, receive, RECORD_CAP)
            : wt.readAfterCursor(cursorRef, receive, RECORD_CAP))
          if (!opened.ok) {
            setReadError(opened.error)
            if (cursorRef === null) setFold(prev => prev ?? { messages: [], shed: 0 })
            return
          }
          if (cursorRef === null && pending === null) pending = { messages: [], shed: 0 }
          liftSeq = seq
          cursorRef = opened.result.cursor
          setReadError(null)
          if (pending !== null) {
            current = pending
            setFold(pending)
          }
          if (opened.result.malformed > 0) setMalformed(prev => prev + opened.result.malformed)
        }
        const arm = (): boolean => {
          try {
            watcher = fs.watch(dirname(path), (_event, filename) => { if (!filename || String(filename) === basename(path)) drain() })
            watcher.on('error', () => {
              try {
                watcher?.close()
              } catch (error) {
                passedOver(error)
              }
              watcher = null
            })
            watcher.unref?.()
            return true
          } catch (error) {
            passedOver(error)
            return false
          }
        }
        drain()
        if (!arm()) {
          let first = true
          void pollUntil(
            () => {
              if (first) {
                first = false
                return undefined
              }
              drain()
              return arm() ? true : undefined
            },
            1000,
            Infinity,
            () => false,
            { signal, onAbort: () => false, unref: true },
          )
        }
        heartbeat = subscribeClock(5000, drain)
      },
    )
    return () => {
      if (watcher) watcher.close()
      if (heartbeat) heartbeat()
    }
  }, [sessionId, workspaceId])
  return { fold, malformed, readError }
}

const STARTED_FLOOR_MS = 250

export function startedCallsOf(sessionId: string): ReadonlySet<string> | null {
  const starts = progressStarts(readSessionProgress(sessionId))
  return starts === null ? null : new Set(starts.keys())
}

export function useStartedCalls(sessionId: string): ReadonlySet<string> | null {
  const [started, setStarted] = useState<ReadonlySet<string> | null>(() => startedCallsOf(sessionId))
  useTimer(() => {
    const read = (): void => {
      const next = startedCallsOf(sessionId)
      setStarted(prev => (prev === next || (prev !== null && next !== null && prev.size === next.size && [...next].every(id => prev.has(id))) ? prev : next))
    }
    const feed = new ProjectionFeed(sessionProgressDir(), sessionProgressPath(sessionId), read, () => STARTED_FLOOR_MS)
    feed.start()
    read()
    return () => feed.stop()
  }, [sessionId])
  return started
}

export function deriveTranscriptRows(
  messages: MessageType[],
  tools: Tools,
  started: ReadonlySet<string> | null,
): {
  collapsed: ReturnType<typeof foldShellNotices>
  lookups: ReturnType<typeof buildMessageLookups>
  unresolved: Set<string>
  inProgress: Set<string>
} {
  const normalized = normalizeMessages(messages)
  const prepared = reorderMessagesInUI(
    normalized
      .filter(m => m.type !== 'progress')
      .filter(m => !isNullRenderingAttachment(m))
      .filter(m => !isNullRenderingSystemRow(m))
      .filter(m => shouldShowUserMessage(m, false)),
    [],
  )
  const lookups = buildMessageLookups(normalized, messages)
  const unresolved = new Set<string>()
  const inProgress = new Set<string>()
  for (const id of lookups.toolUseByToolUseID.keys()) {
    if (lookups.resolvedToolUseIDs.has(id)) continue
    unresolved.add(id)
    if (started === null || started.has(id)) inProgress.add(id)
  }
  const { messages: grouped } = applyGrouping(prepared, tools, false)
  const collapsed = thinkingRunRows(
    foldShellNotices(
      collapseReadSearchGroups(injectTurnReceipts(injectFoldedPrompts(grouped), getMercuryTempDir()), tools, inProgress),
      false,
    ),
    { opened: false, lastThinkingBlockId: null },
  )
  return { collapsed, lookups, unresolved, inProgress }
}
