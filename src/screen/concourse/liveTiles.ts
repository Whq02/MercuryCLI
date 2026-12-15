import { watch, type FSWatcher } from 'node:fs'
import { basename } from 'node:path'
import { useCallback, useSyncExternalStore } from 'react'
import {
  readSessionFacts,
  readSessionTail,
  sessionFactsDir,
  sessionFactsPath,
  sessionTailDir,
  sessionTailPath,
  type SessionTailV1,
} from '../../engine/connector/seatProjections.js'
import { withoutMissionMetSentinel } from '../../sessions/mission/sentinel.js'
import { WORK_UNREPORTED_MARK, workChipLine, workCounts } from '../../engine/connector/workCounts.js'
import type { WorkRowV1 } from '../../engine/connector/types.js'
import { MODEL_TURN_NOW_WORD, sanitizeLabel, tailActivity } from '../concourse-model/concourseSnapshot.js'
import { LOADING_PHASE_WORD, READING_PHASE_WORD, RETRY_PHASE_WORD } from '../spinner/liveCounterWords.js'
import { resolveWatchRoot } from '../../platform/processes/watchRoot.js'
import { subscribeClock } from '../../platform/async/cadence.js'
import { logForDebugging } from '../../platform/logs/debugLog.js'
import { passedOver } from '../../platform/errors/passedOver.js'


type LiveTileNow =
  | { kind: 'streaming'; line: string }
  | { kind: 'tool'; line: string }
  | { kind: 'phase'; line: string }
  | { kind: 'settled'; line: string }
  | { kind: 'still' }

const STILL: LiveTileNow = { kind: 'still' }
const noopUnsub = (): void => {}

type LiveTileTail = Pick<SessionTailV1, 'atMs' | 'text'> & Partial<Pick<SessionTailV1, 'streamBlock' | 'stateWord' | 'waitingOnAgents' | 'wait'>>

function liveTilePhase(tail: LiveTileTail | null): string | null {
  if (tail === null) return null
  if (tail.stateWord === 'compacting') return 'compacting'
  if (tail.stateWord === 'waiting-on-agents') return `waiting on ${tail.waitingOnAgents ?? 1} ${(tail.waitingOnAgents ?? 1) === 1 ? 'crewmate' : 'crewmates'}`
  if (tail.wait?.kind === 'first-byte') return tail.wait.phase === 'loading' ? LOADING_PHASE_WORD : READING_PHASE_WORD
  if (tail.wait?.kind === 'retry') return RETRY_PHASE_WORD
  if (tail.streamBlock === 'thinking') return 'thinking'
  if (tail.streamBlock === 'text' || tail.streamBlock === 'tool_use') return 'writing'
  return null
}

const nowEquals = (a: LiveTileNow, b: LiveTileNow): boolean =>
  a.kind === b.kind && (a.kind === 'still' || (b.kind !== 'still' && a.line === (b as { line: string }).line))

function lastLineOf(text: string): string {
  const lines = withoutMissionMetSentinel(text).split('\n')
  for (let i = lines.length - 1; i >= 0; i--) {
    const flat = (lines[i] ?? '').replace(/\s+/g, ' ').trim()
    if (flat.length > 0) return sanitizeLabel(flat.slice(-56))
  }
  return ''
}

export const ASK_TILE_WAIT_WORDS = 'waiting for your answer'

export function askTileCopy(title: string, question: string): string {
  const lead = `"${title}" asks to `
  return question.startsWith(lead) ? question.slice(lead.length) : question
}

const TAIL_FRESH_MS = 10_000
const HEARTBEAT_MS = 1000
interface TileEntry {
  sessionId: string
  workspaceId: string
  tailFile: string
  listeners: Set<() => void>
  now: LiveTileNow
  dirty: boolean
}

class LiveTileStore {
  private readonly entries = new Map<string, TileEntry>()
  private readonly byFile = new Map<string, TileEntry>()
  private watcher: FSWatcher | null = null
  private heartbeat: (() => void) | null = null

  constructor(
    private readonly dir: () => string,
    private readonly path: (id: string) => string,
    private readonly read: (entry: TileEntry) => LiveTileNow,
  ) {}

  register(sessionId: string, workspaceId: string, onChange: () => void): () => void {
    let e = this.entries.get(sessionId)
    if (!e) {
      e = {
        sessionId,
        workspaceId,
        tailFile: basename(this.path(sessionId)),
        listeners: new Set(),
        now: STILL,
        dirty: true,
      }
      this.entries.set(sessionId, e)
      this.byFile.set(e.tailFile, e)
    }
    e.workspaceId = workspaceId
    e.listeners.add(onChange)
    this.start()
    this.drain()
    return () => {
      const entry = this.entries.get(sessionId)
      if (!entry) return
      entry.listeners.delete(onChange)
      if (entry.listeners.size === 0) {
        this.entries.delete(sessionId)
        this.byFile.delete(entry.tailFile)
      }
      if (this.entries.size === 0) this.stop()
    }
  }

  readTile(sessionId: string): LiveTileNow {
    return this.entries.get(sessionId)?.now ?? STILL
  }

  private start(): void {
    if (this.heartbeat !== null) return
    this.heartbeat = subscribeClock(HEARTBEAT_MS, () => {
      for (const e of this.entries.values()) e.dirty = true
      this.drain()
    })
    try {
      const dir = this.dir()
      const watcher = watch(resolveWatchRoot(dir), (_ev, filename) => {
        if (filename === undefined || filename === null) {
          for (const e of this.entries.values()) e.dirty = true
        } else {
          const e = this.byFile.get(String(filename))
          if (e === undefined) return
          e.dirty = true
        }
        this.drain()
      })
      watcher.on('error', () => {
        try {
          watcher.close()
        } catch (error) {
          passedOver(error)
        }
        if (this.watcher === watcher) this.watcher = null
      })
      this.watcher = watcher
    } catch (error) {
      passedOver(error)
    }
  }

  private stop(): void {
    if (this.heartbeat !== null) {
      this.heartbeat()
      this.heartbeat = null
    }
    try {
      this.watcher?.close()
    } catch (error) {
      passedOver(error)
    }
    this.watcher = null
  }

  private drain(): void {
    for (const e of this.entries.values()) {
      if (!e.dirty) continue
      e.dirty = false
      let next: LiveTileNow
      try {
        next = this.read(e)
      } catch (err) {
        logForDebugging(`[concourse] live-tile derive failed for ${e.sessionId} (kept last): ${err}`)
        continue
      }
      if (!nowEquals(next, e.now)) {
        e.now = next
        for (const l of [...e.listeners]) {
          try {
            l()
          } catch (err) {
            logForDebugging(`[concourse] live-tile listener threw (ignored): ${err}`)
          }
        }
      }
    }
  }
}

function readLiveTile({ sessionId, workspaceId }: TileEntry): LiveTileNow {
  const tail = readSessionTail(sessionId)
  if (tail !== null && tail.text !== null && Date.now() - tail.atMs < TAIL_FRESH_MS) {
    const line = lastLineOf(tail.text)
    if (line.length > 0) return { kind: 'streaming', line }
  }
  const phase = liveTilePhase(tail)
  if (phase !== null) return { kind: 'phase', line: phase }
  const act = tailActivity({ sessionId, workspaceId })
  if (act !== null && act.label.length > 0) {
    if (act.kind === 'tool') return act.settled === true ? { kind: 'phase', line: MODEL_TURN_NOW_WORD } : { kind: 'tool', line: act.label }
    return { kind: 'settled', line: act.label }
  }
  return STILL
}

const theStore = new LiveTileStore(sessionTailDir, sessionTailPath, readLiveTile)

export function useLiveTile(
  sessionId: string,
  workspaceId: string | undefined,
  live: boolean,
): LiveTileNow {
  const active = live && workspaceId !== undefined && !sessionId.startsWith('dispatch:')
  const subscribeTile = useCallback(
    (onStoreChange: () => void): (() => void) =>
      active ? theStore.register(sessionId, workspaceId ?? '', onStoreChange) : noopUnsub,
    [active, sessionId, workspaceId],
  )
  const readTile = useCallback(
    (): LiveTileNow => (active ? theStore.readTile(sessionId) : STILL),
    [active, sessionId],
  )
  return useSyncExternalStore(subscribeTile, readTile, readTile)
}


function workChipTextOf(facts: { work?: readonly WorkRowV1[] } | null): string | null {
  if (facts === null) return null
  if (facts.work === undefined) return WORK_UNREPORTED_MARK
  const line = workChipLine(workCounts(facts.work))
  return line === null ? null : `${line} running`
}

const theChipStore = new LiveTileStore(sessionFactsDir, sessionFactsPath, ({ sessionId }) => {
  const facts = readSessionFacts(sessionId)
  const line = facts !== null && Date.now() - facts.atMs < TAIL_FRESH_MS ? workChipTextOf(facts) : null
  return line === null ? STILL : { kind: 'streaming', line }
})

export function useWorkChip(sessionId: string, active: boolean): string | null {
  const on = active && sessionId !== '' && !sessionId.startsWith('dispatch:')
  const subscribeChip = useCallback(
    (onStoreChange: () => void): (() => void) =>
      on ? theChipStore.register(sessionId, '', onStoreChange) : noopUnsub,
    [on, sessionId],
  )
  const readChip = useCallback((): string | null => {
    if (!on) return null
    const now = theChipStore.readTile(sessionId)
    return now.kind === 'still' ? null : now.line
  }, [on, sessionId])
  return useSyncExternalStore(subscribeChip, readChip, readChip)
}

