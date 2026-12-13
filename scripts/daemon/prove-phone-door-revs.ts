#!/usr/bin/env bun
;(globalThis as Record<string, unknown>).MACRO = { VERSION: '1.0.0' }

import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { removeScratch } from '../lib/removeScratch.ts'

const HINT = 'the directory of the phone’s door (src/daemon/phone-door/directory.ts) gives each changed body a revision above the last, and begins above what the family’s folder holds as reserved (src/daemon/phone-door/record.ts familyRevs, revs.json), which the keeper reserves ahead under the family’s lock before any phone sees a revision'

const scratch = realpathSync(mkdtempSync(join(tmpdir(), 'phone-door-revs-')))
for (const name of Object.keys(process.env)) if (name.startsWith('MERCURY_')) delete process.env[name]
process.env.HOME = scratch
process.env.MERCURY_CONFIG_DIR = scratch

const { concourseWorkersPath } = await import('../../src/daemon/concourse-workers/store.ts')
const { daemonDir } = await import('../../src/daemon/control/controlSocket.ts')
const { doorDirectory } = await import('../../src/daemon/phone-door/directory.ts')
const { familyDoorLock, familyRevs } = await import('../../src/daemon/phone-door/record.ts')

let failures = 0
const check = (label: string, ok: boolean, detail = ''): void => {
  if (!ok) failures++
  console.log(`  [${ok ? 'PASS' : 'FAIL'}] ${label}${ok ? '' : ` — ${detail.slice(0, 1500)} — ${HINT}`}`)
}

const dir = daemonDir()
const folder = join(scratch, 'door')
mkdirSync(dir, { recursive: true })
writeFileSync(concourseWorkersPath(dir), JSON.stringify({ version: 1, workers: {} }))

const realNow = Date.now
let clock = (): number => realNow()
Date.now = () => clock()

let named = 0
const keeper = async (): Promise<{ readonly revs: number[]; readonly changed: () => void; readonly killed: () => void }> => {
  const revs: number[] = []
  const held = await familyDoorLock(folder)
  if (held === null) throw new Error('the family’s lock was not taken')
  const directory = doorDirectory({
    profiles: () => [{ id: 1, name: `Proof ${named}`, home: scratch, daemonDir: dir, own: true, rpc: undefined as never }],
    folder,
    revs: familyRevs(held),
    logins: () => [],
    tell: frame => {
      if (frame.kind === 'directory') revs.push(frame.directory.rev)
    },
    onLook: () => undefined,
  })
  directory.start()
  await held.release()
  const changed = (): void => {
    named += 1
    directory.look()
  }
  changed()
  return { revs, changed, killed: () => directory.stop() }
}

try {
  console.log('§1 a keeper killed mid-life whose clock ran an hour ahead, the next one restarted, and two keepers in one millisecond')
  clock = () => realNow() + 3_600_000
  const ahead = await keeper()
  ahead.changed()
  ahead.changed()
  ahead.killed()
  clock = () => realNow()
  const behind = await keeper()
  behind.changed()
  behind.killed()
  const restarted = await keeper()
  restarted.killed()
  const frozen = realNow()
  clock = () => frozen
  const oneMs = await keeper()
  oneMs.changed()
  oneMs.killed()
  const sameMs = await keeper()
  sameMs.killed()
  const runs = [ahead, behind, restarted, oneMs, sameMs].map(run => run.revs)
  const rising = runs.flat().every((rev, at, all) => at === 0 || rev > all[at - 1]!)
  check(
    'every revision a phone is sent is above every one sent before it, from whichever keeper: after a keeper killed with its clock an hour ahead of the next one’s, after a restart, and across two keepers in one millisecond',
    runs.every(revs => revs.length > 0) && rising,
    JSON.stringify(runs),
  )
} finally {
  Date.now = realNow
  removeScratch(scratch)
}

console.log(failures === 0 ? '\nprove-phone-door-revs: ALL LAWS HOLD' : `\nprove-phone-door-revs: ${failures} FAILURE(S)`)
process.exit(failures === 0 ? 0 : 1)
