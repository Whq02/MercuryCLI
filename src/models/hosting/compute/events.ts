import { closeSync, existsSync, openSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { errorMessage } from '../../../platform/errors/errors.js'
import { hostDirectory } from '../store.js'
import { readRunnerRecord } from './lease.js'

function eventFile(id: string): string {
  readRunnerRecord(id)
  return join(hostDirectory(), 'runners', id + '.events')
}
export const failedRow = (error: unknown): { type: 'failed'; words: string } => ({ type: 'failed', words: errorMessage(error) })
const maxLineBytes = 64 * 1024
const maxTailBytes = 1024 * 1024
export function runnerEventWriter(id: string): { append(line: string): void; close(): void } {
  const file = eventFile(id)
  closeSync(openSync(file, 'a', 0o600))
  const db = new DatabaseSync(file)
  try {
    db.exec('PRAGMA busy_timeout=5000; CREATE TABLE IF NOT EXISTS events(seq INTEGER PRIMARY KEY AUTOINCREMENT, line TEXT NOT NULL, bytes INTEGER NOT NULL)')
    const insert = db.prepare('INSERT INTO events(line, bytes) VALUES (?, ?)')
    const trim = db.prepare('DELETE FROM events WHERE seq <= (SELECT max(seq) FROM events WHERE seq <= last_insert_rowid()-1024) OR seq < (SELECT min(seq) FROM (SELECT seq, sum(bytes) OVER (ORDER BY seq DESC) AS total FROM events) WHERE total <= ?)')
    return { append(line) {
      const bytes = Buffer.byteLength(line)
      const kept = bytes > maxLineBytes ? JSON.stringify({ type: 'omitted', bytes, reason: 'event too large for the local log tail' }) : line.trimEnd()
      db.exec('BEGIN IMMEDIATE')
      try { insert.run(kept, Buffer.byteLength(kept)); trim.run(maxTailBytes); db.exec('COMMIT') }
      catch (error) { db.exec('ROLLBACK'); throw error }
    }, close: () => db.close() }
  } catch (error) { db.close(); throw error }
}
export function readRunnerEvents(id: string, from = 0): { lines: string[]; next: number } {
  if (!Number.isSafeInteger(from) || from < 0) throw new Error('Give a nonnegative cloud log cursor.')
  const file = eventFile(id)
  if (!existsSync(file)) return { lines: [], next: from }
  const db = new DatabaseSync(file, { readOnly: true })
  try {
    db.exec('PRAGMA busy_timeout=5000')
    const rows = db.prepare('SELECT seq, line FROM events WHERE seq > ? ORDER BY seq').all(from)
    const lines = rows.map(row => String(row.line)), first = Number(rows[0]?.seq)
    if (first > from + 1) lines.unshift(JSON.stringify({ type: 'omitted', events: first - from - 1, reason: 'before the retained log tail' }))
    return { lines, next: Number(rows.at(-1)?.seq ?? from) }
  } finally { db.close() }
}
