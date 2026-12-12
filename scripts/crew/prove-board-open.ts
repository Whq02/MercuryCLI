#!/usr/bin/env bun
import { spawnSync } from 'node:child_process'
import { once } from 'node:events'
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { isMainThread, parentPort, Worker, workerData } from 'node:worker_threads'
import type { BoardStore } from '../../src/crew/board/contracts.ts'

const file = fileURLToPath(import.meta.url)
const sessionId = 'first-open'
const main = { name: 'main', author: { sessionId, agentId: 'main', executionId: 'exec-main' } }

if (process.versions.bun) {
  const { nodeBinPath } = await import('../lib/nodeBin.ts')
  const { builtDist } = await import('../lib/builtProduct.ts')
  const moduleUrl = pathToFileURL(join(dirname(builtDist()), 'crew-board.mjs')).href
  const root = mkdtempSync(join(tmpdir(), 'board-open-'))
  const drive = (mode: string) => spawnSync(nodeBinPath(), [file, mode, root, moduleUrl], { encoding: 'utf8', windowsHide: true })
  try {
    const stopped = drive('kill')
    if (stopped.status === 0 || !existsSync(join(root, 'entered'))) throw new Error(`the writer did not die during wake migration: ${stopped.stderr}`)
    const read = drive('check')
    process.stdout.write(read.stdout)
    if (read.status !== 0) throw new Error(read.stderr || `board opening checks exited ${read.status}`)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
} else {
  const { DatabaseSync } = await import('node:sqlite')
  const [mode, root, moduleUrl] = (isMainThread ? process.argv.slice(2) : workerData.args) as [string, string, string]
  const board = await import(moduleUrl) as { open(path: string, sessionId: string): BoardStore }
  const exec = DatabaseSync.prototype.exec
  let commits = 0
  let outside = 0
  const policies: unknown[] = []
  DatabaseSync.prototype.exec = function (sql: string): void {
    if (/CREATE TABLE|ALTER TABLE|DROP TABLE/.test(sql) && !this.isTransaction) outside++
    if (mode === 'kill' && sql.includes('CREATE TABLE IF NOT EXISTS wake_seats')) {
      writeFileSync(join(root, 'entered'), 'wake')
      process.kill(process.pid, 'SIGKILL')
    }
    if (sql === 'COMMIT') {
      commits++
      policies.push(this.prepare('PRAGMA synchronous').get()?.synchronous)
    }
    exec.call(this, sql)
  }
  const inspect = (path: string) => {
    const db = new DatabaseSync(path)
    try {
      const tables = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name").all().map(row => row.name)
      const identities = tables.includes('identity') ? db.prepare('SELECT * FROM identity').all() : []
      return { tables, identities, mode: db.prepare('PRAGMA journal_mode').get()?.journal_mode }
    } finally { db.close() }
  }
  const fresh = join(root, 'fresh.sqlite')
  const race = join(root, 'race.sqlite')
  if (!isMainThread) {
    const gate = new Int32Array(workerData.gate)
    if (Atomics.add(gate, 0, 1) === 0) Atomics.wait(gate, 0, 1)
    else Atomics.notify(gate, 0)
    const store = board.open(race, sessionId)
    try { parentPort!.postMessage(inspect(race)) } finally { store.close() }
  } else if (mode === 'kill') {
    board.open(fresh, sessionId).close()
  } else {
    function check(label: string, ok: boolean, detail: unknown): void {
      if (!ok) process.exitCode = 1
      console.log(`[${ok ? 'PASS' : 'FAIL'}] ${label}${ok ? '' : ' — ' + JSON.stringify(detail)}`)
    }
    const before = inspect(fresh)
    check('a writer killed during the first migration leaves no half-schema', before.tables.length === 0, before)
    const store = board.open(fresh, sessionId)
    const ready = inspect(fresh)
    check('reopening publishes one complete WAL board and identity in one FULL transaction', commits === 1 && outside === 0 && policies[0] === 2 && ready.mode === 'wal' && ready.tables.includes('wake_seats') && ready.tables.includes('events') && ready.identities.length === 1 && ready.identities[0]?.session === sessionId, { commits, outside, policies, ready })
    store.enroll(main)
    for (const key of ['first', 'second']) {
      const previous = commits
      const posted = store.post(main, { clientOpId: key, kind: 'ask', text: key })
      check(`${key} post makes its own FULL commit`, posted.ok && commits === previous + 1 && policies.at(-1) === 2, { posted, previous, commits, policies })
    }
    store.close()
    const gate = new SharedArrayBuffer(4)
    const open = async () => {
      const worker = new Worker(file, { workerData: { gate, args: [mode, root, moduleUrl] } })
      const [[result], [code]] = await Promise.all([once(worker, 'message'), once(worker, 'exit')])
      if (code !== 0) throw new Error(`concurrent board opener exited ${code}`)
      return result
    }
    const [one, two] = await Promise.all([open(), open()])
    const final = inspect(race)
    check('two simultaneous first opens see the same complete schema and a single wave', final.identities.length === 1 && final.identities[0]?.session === sessionId && JSON.stringify(ready.tables) === JSON.stringify(final.tables) && JSON.stringify(one) === JSON.stringify(two) && JSON.stringify(one) === JSON.stringify(final), { one, two, final })
  }
}
