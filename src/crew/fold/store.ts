import { mkdirSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { getProcessStartTokenAsync, getProcessStartTokensAsync } from '../../daemon/control/ownerWatch.js'
import { sleep } from '../../platform/async/sleep.js'
import { errorMessage } from '../../platform/errors/errors.js'
import { processStartWaitPatienceMs } from '../../platform/host-os/processes.js'
import { logForDebugging } from '../../platform/logs/debugLog.js'
import { holderAlive } from '../../platform/substrate/pidLock.js'
import type { LeaseHolder } from '../leases/door.js'
import { FOLD_STORE_FILE, FOLD_STORE_FOLDER, type FoldRequest, type FoldStage, type FoldStep, type FoldVerdict, type FoldVerification, type QueueRow } from './contracts.js'

type SqlValue = string | number | null
type SqlRow = Record<string, unknown>
type Statement = { all(...values: SqlValue[]): SqlRow[]; get(...values: SqlValue[]): SqlRow | null | undefined; run(...values: SqlValue[]): unknown }
type Database = { exec(sql: string): unknown; prepare(sql: string): Statement; close(): unknown }

const SETTLED_ROWS_KEPT = 200
const OPEN_PATIENCE_MS = 20_000
const OPEN_STEP_MS = 25

export type PublishFacts = {
  checkout: string
  indexPath: string
  lockPath: string
  token: string
  keptIndex: string
  nextIndex: string
  installed?: string
}

type LaneState = { whole: string; keptIndex: string }
type OlderCopies = { target: string[]; lane: string[] }

export type FoldRecord = {
  request: FoldRequest & { worktreePath: string }
  repository: string
  commonDir: string
  laneId: string
  target: string | null
  attempt: number
  laneTip?: string
  baseSha?: string
  targetHead?: string
  candidate?: string
  stage?: FoldStage
  verification?: FoldVerification
  home?: { branch: string | null; head: string; merging?: Record<string, string> }
  lane?: LaneState
  handover?: { targetHead: string; kept?: string; before?: string; whole?: string }
  placed?: string
  tried?: string
  publish?: PublishFacts
  reconciled?: boolean
  prepared?: boolean
  diagnosed?: { errors: number; checked: number; unchecked: number; paths: string[] }
  strays?: { ref: string; files: number; commit?: boolean }
  stood?: OlderCopies
  leased?: boolean
  holder?: LeaseHolder
  batch?: { links: Array<{ seq: number; laneId: string; laneTip: string; commit: string; stage: FoldStage; baseSha: string; stood?: OlderCopies }>; landing: number }
  recoveries?: number
  laneGone?: true
  pending?: FoldVerdict
}

export type StoredLane = QueueRow & { ownerStart: string | null; record: FoldRecord }

const live = new Set<string>()
const liveKey = (file: string, seq: number): string => `${file}#${seq}`

export function foldStoreFolder(commonDir: string): string {
  return join(commonDir, FOLD_STORE_FOLDER)
}

function prepared(db: Database): void {
  db.exec('PRAGMA busy_timeout = 15000')
  if (String(db.prepare('PRAGMA journal_mode').get()?.journal_mode).toLowerCase() !== 'wal') db.exec('PRAGMA journal_mode = WAL')
  db.exec('PRAGMA synchronous = FULL')
  db.exec('CREATE TABLE IF NOT EXISTS lanes (seq INTEGER PRIMARY KEY AUTOINCREMENT, lane TEXT NOT NULL, state TEXT NOT NULL, step TEXT NOT NULL, owner_pid INTEGER NOT NULL, owner_start TEXT, enqueued INTEGER NOT NULL, started INTEGER, settled INTEGER, record TEXT NOT NULL, verdict TEXT)')
}

type RuntimeStatement = Statement & { finalize?: () => void }
type RuntimeDatabase = { exec(sql: string): unknown; prepare(sql: string): RuntimeStatement; close(): unknown }

function finalizingStatements(raw: RuntimeDatabase): Database {
  const kept = new Map<string, RuntimeStatement>()
  return {
    exec: sql => raw.exec(sql),
    prepare: sql => {
      const known = kept.get(sql)
      if (known !== undefined) return known
      const statement = raw.prepare(sql)
      kept.set(sql, statement)
      return statement
    },
    close: () => {
      for (const statement of kept.values()) statement.finalize?.()
      kept.clear()
      return raw.close()
    },
  }
}

async function openDatabase(file: string): Promise<Database> {
  const load = createRequire(import.meta.url)
  const db = finalizingStatements(process.versions.bun
    ? new (load('bun:sqlite') as { Database: new (file: string) => RuntimeDatabase }).Database(file)
    : new (load('node:sqlite') as typeof import('node:sqlite')).DatabaseSync(file))
  for (let waited = 0; ; waited += OPEN_STEP_MS) {
    try {
      prepared(db)
      return db
    } catch (error) {
      if (waited >= OPEN_PATIENCE_MS || !/locked|busy/i.test(errorMessage(error))) {
        db.close()
        throw error
      }
      await sleep(OPEN_STEP_MS)
    }
  }
}

function laneOf(row: SqlRow): StoredLane {
  return {
    seq: Number(row.seq),
    laneId: String(row.lane),
    state: String(row.state) as QueueRow['state'],
    step: String(row.step),
    ownerPid: Number(row.owner_pid),
    ownerStart: typeof row.owner_start === 'string' ? row.owner_start : null,
    enqueuedAt: Number(row.enqueued),
    startedAt: row.started == null ? null : Number(row.started),
    settledAt: row.settled == null ? null : Number(row.settled),
    record: JSON.parse(String(row.record)) as FoldRecord,
    verdict: row.verdict == null ? null : (JSON.parse(String(row.verdict)) as FoldVerdict),
  }
}

async function ownStartToken(): Promise<string | null> {
  return (await getProcessStartTokenAsync(process.pid)) || null
}

export type FoldStore = {
  file: string
  commonDir: string
  enqueue(record: FoldRecord): Promise<StoredLane>
  one(seq: number): StoredLane | null
  unsettled(): StoredLane[]
  rows(): StoredLane[]
  take(lane: StoredLane): Promise<boolean>
  journal(seq: number, step: FoldStep, record: FoldRecord): void
  claim(seq: number, step: FoldStep, record: FoldRecord, behind: readonly number[]): number
  settle(seq: number, verdict: FoldVerdict): void
  settleUnclaimed(seq: number, verdict: FoldVerdict): boolean
  leave(seq: number): void
  ownerLives(lane: StoredLane): Promise<boolean>
  close(): void
}

export async function openFoldStore(commonDir: string): Promise<FoldStore> {
  const folder = foldStoreFolder(commonDir)
  mkdirSync(folder, { recursive: true, mode: 0o700 })
  const file = join(folder, FOLD_STORE_FILE)
  const db = await openDatabase(file)
  const transaction = <T>(change: () => T): T => {
    db.exec('BEGIN IMMEDIATE')
    try {
      const result = change()
      db.exec('COMMIT')
      return result
    } catch (error) {
      db.exec('ROLLBACK')
      throw error
    }
  }
  const one = (seq: number): StoredLane | null => {
    const row = db.prepare('SELECT * FROM lanes WHERE seq = ?').get(seq)
    return row ? laneOf(row) : null
  }
  const unsettled = (): StoredLane[] => db.prepare("SELECT * FROM lanes WHERE state <> 'settled' ORDER BY seq").all().map(laneOf)
  const settleRow = (seq: number, verdict: FoldVerdict): void => {
    db.prepare("UPDATE lanes SET state = 'settled', settled = ?, verdict = ? WHERE seq = ? AND state <> 'settled'").run(Date.now(), JSON.stringify(verdict), seq)
    db.prepare("DELETE FROM lanes WHERE state = 'settled' AND seq <= (SELECT MAX(seq) FROM lanes) - ?").run(SETTLED_ROWS_KEPT)
  }
  const claimed = (seq: number): boolean => unsettled().some(row => row.seq !== seq && (row.record.batch?.links ?? []).slice(1, row.record.batch?.landing ?? 0).some(link => link.seq === seq))
  return {
    file,
    commonDir,
    async enqueue(record) {
      const start = await ownStartToken()
      const seq = transaction(() => {
        db.prepare("INSERT INTO lanes (lane, state, step, owner_pid, owner_start, enqueued, record) VALUES (?, 'queued', 'fold-enqueue', ?, ?, ?, ?)").run(record.laneId, process.pid, start, Date.now(), JSON.stringify(record))
        return Number(db.prepare('SELECT last_insert_rowid() AS seq').get()?.seq)
      })
      live.add(liveKey(file, seq))
      return one(seq)!
    },
    one,
    unsettled,
    rows: () => db.prepare('SELECT * FROM lanes ORDER BY seq').all().map(laneOf),
    async take(lane) {
      const start = await ownStartToken()
      const taken = transaction(() => {
        const first = unsettled()[0]
        if (first === undefined || first.seq !== lane.seq || first.ownerPid !== lane.ownerPid || first.ownerStart !== lane.ownerStart) return false
        db.prepare("UPDATE lanes SET state = 'running', owner_pid = ?, owner_start = ?, started = COALESCE(started, ?) WHERE seq = ?").run(process.pid, start, Date.now(), lane.seq)
        return true
      })
      if (taken) live.add(liveKey(file, lane.seq))
      return taken
    },
    journal(seq, step, record) {
      transaction(() => db.prepare("UPDATE lanes SET step = ?, record = ? WHERE seq = ? AND state <> 'settled'").run(step, JSON.stringify(record), seq))
    },
    claim(seq, step, record, behind) {
      return transaction(() => {
        const gone = behind.findIndex(other => (one(other)?.state ?? 'settled') === 'settled')
        if (gone !== -1) return gone
        db.prepare("UPDATE lanes SET step = ?, record = ? WHERE seq = ? AND state <> 'settled'").run(step, JSON.stringify(record), seq)
        return behind.length
      })
    },
    settle(seq, verdict) {
      transaction(() => settleRow(seq, verdict))
      live.delete(liveKey(file, seq))
    },
    settleUnclaimed(seq, verdict) {
      const settled = transaction(() => {
        if (claimed(seq)) return false
        settleRow(seq, verdict)
        return true
      })
      if (settled) live.delete(liveKey(file, seq))
      return settled
    },
    leave(seq) {
      if (!live.delete(liveKey(file, seq))) return
      try {
        transaction(() => db.prepare("UPDATE lanes SET owner_pid = 0, owner_start = NULL WHERE seq = ? AND state <> 'settled'").run(seq))
      } catch (error) {
        logForDebugging(`the fold queue could not mark lane row ${seq} as left: ${errorMessage(error)}`)
      }
    },
    async ownerLives(lane) {
      if (lane.ownerPid <= 0) return false
      if (lane.ownerPid === process.pid) return live.has(liveKey(file, lane.seq))
      const token = (await getProcessStartTokensAsync([{ pid: lane.ownerPid, ...(lane.ownerStart !== null ? { procStart: lane.ownerStart } : {}) }], undefined, processStartWaitPatienceMs())).get(lane.ownerPid)
      return holderAlive({ owner: lane.laneId, pid: lane.ownerPid, acquiredAt: lane.enqueuedAt, ...(lane.ownerStart !== null ? { procStart: lane.ownerStart } : {}) }, 'assume-alive', token)
    },
    close() {
      try {
        db.close()
      } catch (error) {
        logForDebugging(`the fold queue store did not close cleanly: ${String(error)}`)
      }
    },
  }
}
