import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { builtDist } from '../lib/builtProduct.ts'

type BoardPrincipal = { author: { sessionId: string; agentId: string; executionId: string }; name: string; team?: string }
type BoardPacket = { events: { eventId: string; seq: number }[]; snapshot: number; cursor: number; skippedSeen: number; packetId?: string }
type BoardStore = {
  enroll(p: BoardPrincipal): void
  post(p: BoardPrincipal, input: Record<string, unknown>): { ok: true; eventId: string; seq: number } | { ok: false; reason: string }
  read(p: BoardPrincipal, input: Record<string, unknown>): BoardPacket
  presented(p: BoardPrincipal, ids: string[], requestId: string, packets?: string[]): void
  close(): void
}

const distDir = dirname(builtDist())
const boardModule = (await import(pathToFileURL(join(distDir, 'crew-board.mjs')).href)) as {
  open(path: string, sessionId: string): BoardStore
}

const work = mkdtempSync(join(tmpdir(), 'local-board-cursor-'))
const sessionId = 'session-local-cursor'
const mainP: BoardPrincipal = { author: { sessionId, agentId: 'main', executionId: 'exec-main' }, name: 'main' }
const peerP: BoardPrincipal = { author: { sessionId, agentId: 'a-peer', executionId: 'exec-peer' }, name: 'peer-1' }
const store = boardModule.open(join(work, 'board.sqlite'), sessionId)

let failures = 0
const check = (label: string, ok: boolean, detail?: unknown): void => {
  if (!ok) failures++
  console.log(`  [${ok ? 'PASS' : 'FAIL'}] ${label}${ok ? '' : ` — ${JSON.stringify(detail)}`}`)
}

try {
  store.enroll(mainP)
  const p1 = store.post(mainP, { clientOpId: 'm1', kind: 'ask', text: 'First main post' })
  assert(p1.ok)

  const read1 = store.read(mainP, {})
  check('first read returns main own post with a packetId', read1.events.length === 1 && read1.events[0]!.eventId === p1.eventId && typeof read1.packetId === 'string', read1)

  store.presented(mainP, [p1.eventId], 'req-1', read1.packetId ? [read1.packetId] : [])

  const read2 = store.read(mainP, {})
  check('F2: read after presented(packetId) returns nothing new and cursor advanced past own post', read2.events.length === 0 && read2.cursor >= p1.seq, { read2, seq: p1.seq })

  store.enroll(peerP)
  const peerRead0 = store.read(peerP, { since: 0 })
  check('late peer reading from since:0 sees earlier post with packetId', peerRead0.events.some(e => e.eventId === p1.eventId) && typeof peerRead0.packetId === 'string', peerRead0)
  store.presented(peerP, [], 'req-peer-1', peerRead0.packetId ? [peerRead0.packetId] : [])
  const peerRead1 = store.read(peerP, {})
  check('F2: late peer read after presented(packetId) returns nothing new', peerRead1.events.length === 0, peerRead1)

  if (failures > 0) {
    console.error(`FAIL prove-board-local-cursor-advances: ${failures} failure(s)`)
    process.exit(1)
  }
  console.log('PASS prove-board-local-cursor-advances: local read packets mark events seen and advance cursor')
} finally {
  store.close()
  rmSync(work, { recursive: true, force: true })
}
