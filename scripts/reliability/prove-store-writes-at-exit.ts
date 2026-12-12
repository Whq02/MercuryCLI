#!/usr/bin/env bun
import '../lib/hermetic.ts'
import { mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { drainExitCliffSeams } from '../../src/platform/processes/exitCliffDrain.ts'
import { defineStore } from '../../src/platform/substrate/fileStore.ts'
import { cancelPendingDraftSave, deleteDraft, flushDraftSaves, readDraftSync, saveDraftDebounced } from '../../src/screen/composer/input-core/promptDraft.ts'
import { removeScratch } from '../lib/removeScratch.ts'

const HINT = 'a write of a store (defineStore in src/platform/substrate/fileStore.ts) and a write of the composer’s draft (src/screen/composer/input-core/promptDraft.ts) still in flight when the process leaves are seams of the exit-cliff drain (src/platform/processes/exitCliffDrain.ts), which gracefulShutdown and the crash road run before process.exit'

let failures = 0
const check = (label: string, ok: boolean, detail = ''): void => {
  if (!ok) failures++
  console.log(`  [${ok ? 'PASS' : 'FAIL'}] ${label}${ok ? '' : ` — ${detail.slice(0, 1500)} — ${HINT}`}`)
}
const j = (value: unknown): string => JSON.stringify(value)

type Page = Record<string, string>
const scratch = mkdtempSync(join(tmpdir(), 'store-writes-at-exit-'))
const storeNamed = (name: string) =>
  defineStore<Page>({
    name,
    path: () => join(scratch, `${name}.json`),
    schemaVersion: 1,
    decode: raw => (raw !== null && typeof raw === 'object' && !Array.isArray(raw) ? Object.fromEntries(Object.entries(raw as Record<string, unknown>).filter(([key, value]) => !key.startsWith('_') && typeof value === 'string')) as Page : null),
    empty: () => ({}),
    onReadFailure: 'empty',
  })()
const drafts = storeNamed('drafts')
const hangs = storeNamed('hangs')
const onDisk = (name: string): Page | string => {
  try {
    return Object.fromEntries(Object.entries(JSON.parse(readFileSync(join(scratch, `${name}.json`), 'utf8')) as Record<string, unknown>).filter(([key]) => !key.startsWith('_'))) as Page
  } catch (error) {
    return `unreadable: ${String(error)}`
  }
}
const slowly = <V>(value: V): Promise<V> => new Promise(resolve => setTimeout(() => resolve(value), 300))
const typed = (text: string) => ({ text, cursorOffset: text.length, mode: 'prompt', pastedContents: {} })

try {
  console.log('what a leaving process was writing to a store is written before it ends, and a write that cannot finish does not hold its end')
  await drafts.write({ session: '/exit' })
  void drafts.mutate(() => slowly({})).then(() => drafts.mutate(() => slowly({ closed: 'written while the drain waits' })))
  const landed = await drainExitCliffSeams()
  check(
    'a store write still 300 ms from done when the process leaves (the draft a sent /exit clears), and a write submitted only when that one lands, while the drain already waits, are both on disk when the drain ends',
    landed.settled.includes('file-stores') && j(onDisk('drafts')) === j({ closed: 'written while the drain waits' }),
    j({ landed, onDisk: onDisk('drafts') }),
  )

  console.log('\nthe composer’s draft as the window leaves')
  saveDraftDebounced('sent-session', typed('/exit'))
  await flushDraftSaves()
  const before = readDraftSync('sent-session')?.text
  cancelPendingDraftSave()
  deleteDraft('sent-session')
  const cleared = await drainExitCliffSeams()
  check(
    'a draft cleared by the prompt sent just before the window leaves is gone from disk when the drain ends, though the clear reads the file first and has no store write in flight when the drain begins',
    before === '/exit' && cleared.settled.includes('prompt-drafts') && readDraftSync('sent-session') === null,
    j({ before, cleared, after: readDraftSync('sent-session') }),
  )
  saveDraftDebounced('typing-session', typed('typed a moment before the terminal closed'))
  const kept = await drainExitCliffSeams()
  check(
    'a draft typed less than the save’s 400 ms before the window leaves is on disk when the drain ends, so the next window opens with it',
    kept.settled.includes('prompt-drafts') && readDraftSync('typing-session')?.text === 'typed a moment before the terminal closed',
    j({ kept, after: readDraftSync('typing-session') }),
  )

  console.log('\na write that cannot finish')
  await hangs.write({ kept: 'before' })
  void hangs.mutate(() => new Promise<Page>(() => undefined))
  const began = performance.now()
  const bounded = await drainExitCliffSeams(1500)
  const tookMs = Math.round(performance.now() - began)
  check(
    'a store write that never finishes does not hold the end past the drain’s bound of 1.5 s: the drain gives the seam up, says so, and the file keeps what it held',
    bounded.abandoned.includes('file-stores') && !bounded.settled.includes('file-stores') && tookMs >= 1400 && tookMs < 2500 && j(onDisk('hangs')) === j({ kept: 'before' }),
    j({ bounded, tookMs, hangs: onDisk('hangs') }),
  )
} finally {
  removeScratch(scratch)
}

console.log(failures === 0 ? '\nprove-store-writes-at-exit: ALL LAWS HOLD' : `\nprove-store-writes-at-exit: ${failures} FAILURE(S)`)
process.exit(failures === 0 ? 0 : 1)
