#!/usr/bin/env bun
;(globalThis as Record<string, unknown>).MACRO = { VERSION: '1.0.0' }

import { mkdirSync, mkdtempSync, readFileSync, realpathSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { removeScratch } from '../lib/removeScratch.ts'

const HINT = 'a chat’s face is given by the directory of the phone’s door (src/daemon/phone-door/directory.ts) when it first lists the chat, and kept in the chat’s record as phoneFace (src/daemon/concourse-workers/record.ts)'

const scratch = realpathSync(mkdtempSync(join(tmpdir(), 'phone-door-faces-')))
for (const name of Object.keys(process.env)) if (name.startsWith('MERCURY_')) delete process.env[name]
process.env.HOME = scratch
process.env.MERCURY_CONFIG_DIR = scratch

const { updateConcourseWorkers, readSessionWorkers, concourseWorkersPath } = await import('../../src/daemon/concourse-workers/store.ts')
const { daemonDir } = await import('../../src/daemon/control/controlSocket.ts')
const { doorDirectory } = await import('../../src/daemon/phone-door/directory.ts')
const { DEITIES } = await import('../../src/daemon/phone-door/wire/directory.ts')

let failures = 0
const check = (label: string, ok: boolean, detail = ''): void => {
  if (!ok) failures++
  console.log(`  [${ok ? 'PASS' : 'FAIL'}] ${label}${ok ? '' : ` — ${detail.slice(0, 1500)} — ${HINT}`}`)
}
const j = (value: unknown): string => JSON.stringify(value)

const dir = daemonDir()
const folder = join(scratch, 'work')
mkdirSync(folder, { recursive: true })
mkdirSync(dir, { recursive: true })
writeFileSync(concourseWorkersPath(dir), JSON.stringify({ version: 1, workers: {} }))

const short = (n: number): string => `concourse-w${n}`
const title = (n: number): string => `Chat ${n}`
const born = (n: number, over: object = {}): void =>
  void updateConcourseWorkers(workers => {
    workers[short(n)] = { schema: 1, runnerId: short(n), sessionId: `session-${String(n).padStart(2, '0')}`, workspaceId: folder, title: title(n), modelKey: 'claude-opus-5-5', spawnedAt: n, lastLiveAt: n, pid: process.pid, ...over } as never
  }, dir)
const ended = (n: number): void =>
  void updateConcourseWorkers(workers => {
    const record = workers[short(n)]
    if (record !== undefined) record.endedAt = Date.now()
  }, dir)

type Faces = Record<string, string>
const aDoorOpened = (): { shown: () => Faces; closed: () => void } => {
  const directory = doorDirectory({ profiles: () => [{ id: 1, name: 'Proof', home: scratch, daemonDir: dir, own: true, rpc: undefined as never }], folder: join(scratch, 'door'), revs: { begin: () => ({ floor: 0, through: Number.MAX_SAFE_INTEGER }), reserve: async () => null }, logins: () => [], tell: () => undefined, onLook: () => undefined })
  directory.start()
  return {
    shown: () => {
      directory.attended(0)
      directory.attended(1)
      const frame = directory.frame()
      return frame.kind === 'directory' ? Object.fromEntries(frame.directory.profiles.flatMap(profile => profile.folders.flatMap(held => held.chats.map(chat => [chat.title, chat.face])))) : {}
    },
    closed: () => directory.stop(),
  }
}
const kept = (): Faces => Object.fromEntries(Object.values(readSessionWorkers(dir)).flatMap(record => (record.endedAt === undefined ? [[record.title ?? '', record.phoneFace ?? 'none']] : [])))
const written = (): string => `${statSync(concourseWorkersPath(dir)).mtimeMs} ${readFileSync(concourseWorkersPath(dir), 'utf8')}`
const of = (...chats: Array<[number, number]>): Faces => Object.fromEntries(chats.map(([n, deity]) => [title(n), DEITIES[deity] ?? 'none']))

try {
  console.log('a chat’s face is given once, when the door first lists it, and kept in the chat’s record')
  for (const n of [1, 2, 3, 4, 5]) born(n)
  const before = kept()
  const door = aDoorOpened()
  const five = door.shown()
  check(
    'five chats born before the door was opened have no face; the door lists them and each has a face of its own, the first five of the wire’s twelve in order of birth, written in its record',
    j(before) === j({ [title(1)]: 'none', [title(2)]: 'none', [title(3)]: 'none', [title(4)]: 'none', [title(5)]: 'none' }) && j(five) === j(of([1, 0], [2, 1], [3, 2], [4, 3], [5, 4])) && j(kept()) === j(five),
    j({ before, five, kept: kept() }),
  )
  door.closed()

  const asWritten = written()
  const anew = aDoorOpened()
  const again = anew.shown()
  check('a door opened anew on the same home shows the same five, read from the records, and writes nothing', j(again) === j(five) && written() === asWritten, j({ again, rewritten: written() !== asWritten }))

  ended(2)
  born(6)
  const afterOneLeft = anew.shown()
  check(
    'a chat ends and one is born: the four that remain keep their faces, and the new one takes the face that became free, the first free one',
    j(afterOneLeft) === j(of([1, 0], [3, 2], [4, 3], [5, 4], [6, 1])) && j(kept()) === j(afterOneLeft),
    j({ afterOneLeft, kept: kept() }),
  )

  for (const n of [7, 8, 9, 10, 11, 12, 13]) born(n)
  const twelve = anew.shown()
  for (const n of [14, 15]) born(n)
  const fourteen = anew.shown()
  check(
    'twelve chats listed have the twelve faces, one each; a thirteenth takes the least used, which among equals is the first in the wire’s order, and a fourteenth the next; no face given before has changed',
    j(twelve) === j(of([1, 0], [3, 2], [4, 3], [5, 4], [6, 1], [7, 5], [8, 6], [9, 7], [10, 8], [11, 9], [12, 10], [13, 11])) && new Set(Object.values(twelve)).size === 12 && j(fourteen) === j({ ...twelve, ...of([14, 0], [15, 1]) }),
    j({ twelve, fourteen }),
  )

  for (const n of [3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13]) ended(n)
  const three = anew.shown()
  check(
    'the list shrinks to three: each keeps the face it was given, so the first chat and the one that came when every face was taken still share theirs; a face is never worked out afresh from the list',
    j(three) === j(of([1, 0], [14, 0], [15, 1])) && j(kept()) === j(three),
    j({ three, kept: kept() }),
  )

  born(16, { phoneFace: 'zeus' })
  born(17, { phoneFace: 'bacchus' })
  const strangers = anew.shown()
  check(
    'a record whose face is not one of the wire’s names is given one as a chat first listed is; a record that carries one of them keeps it',
    j(strangers) === j({ ...three, ...of([16, 2], [17, 11]) }) && j(kept()) === j(strangers),
    j({ strangers, kept: kept() }),
  )
  anew.closed()
} finally {
  removeScratch(scratch)
}

console.log(failures === 0 ? '\nprove-phone-door-faces: ALL LAWS HOLD' : `\nprove-phone-door-faces: ${failures} FAILURE(S)`)
process.exit(failures === 0 ? 0 : 1)
