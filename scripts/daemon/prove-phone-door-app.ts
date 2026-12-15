#!/usr/bin/env bun
;(globalThis as Record<string, unknown>).MACRO = { VERSION: '1.0.0' }

import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, statSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { noteProofSkip } from '../lib/captureDriver.ts'
import { removeScratch } from '../lib/removeScratch.ts'

const HINT = 'the family’s folder keeps its own copy of the phone app (src/daemon/phone-door/record.ts takeApp): every folder of the copy is the owner’s to write and every file the owner’s to read and write whatever the modes of the folder it was copied from, a copy an earlier Mercury left read-only has its top folder unlocked before a move and its whole tree unlocked before removal, the folder copied from is never changed, a copy that fails throws what failed and leaves the app that was served, and a folder that is one of the copies the door removes, that holds the door’s folder, or that leads through a link into it or back to itself is refused before anything of it is removed or copied into itself'

const scratch = realpathSync(mkdtempSync(join(tmpdir(), 'phone-door-app-')))
for (const name of Object.keys(process.env)) if (name.startsWith('MERCURY_') && name !== 'MERCURY_SUITE_SKIP_NOTE') delete process.env[name]
process.env.HOME = scratch
process.env.MERCURY_CONFIG_DIR = scratch

const { APP_PAGE, SET_UP_PAGE, doorRecordPath, recoverApp, servedAppIn, takeApp, underFamilyDoorLock, writeDoorRecord } = await import('../../src/daemon/phone-door/record.ts')

let failures = 0
const check = (label: string, ok: boolean, detail = ''): void => {
  if (!ok) failures++
  console.log(`  [${ok ? 'PASS' : 'FAIL'}] ${label}${ok ? '' : ` — ${detail.slice(0, 1500)} — ${HINT}`}`)
}

const modesBind = process.platform !== 'win32' && process.getuid?.() !== 0

type Entry = { readonly path: string; readonly dir: boolean; readonly mode: number; readonly text: string | null }

const entriesOf = (root: string, under = ''): Entry[] => {
  const at = lstatSync(join(root, under))
  const own: Entry = { path: under, dir: true, mode: at.mode & 0o777, text: null }
  const below = readdirSync(join(root, under), { withFileTypes: true })
    .sort((one, other) => (one.name < other.name ? -1 : 1))
    .flatMap(entry => {
      const path = under === '' ? entry.name : `${under}/${entry.name}`
      if (entry.isDirectory()) return entriesOf(root, path)
      return [{ path, dir: false, mode: lstatSync(join(root, path)).mode & 0o777, text: readFileSync(join(root, path), 'utf8') }]
    })
  return [own, ...below]
}

const textsOf = (root: string): string => (existsSync(root) ? JSON.stringify(entriesOf(root).map(entry => [entry.path, entry.text])) : 'no copy')
const modesOf = (root: string): string => (existsSync(root) ? JSON.stringify(entriesOf(root).map(entry => [entry.path, entry.mode.toString(8)])) : 'no copy')

const lock = (root: string): void => {
  for (const entry of entriesOf(root).reverse()) chmodSync(join(root, entry.path), entry.dir ? 0o500 : 0o400)
}

const unlock = (root: string): void => {
  const at = lstatSync(root, { throwIfNoEntry: false })
  if (at?.isFile()) chmodSync(root, 0o600)
  if (!at?.isDirectory()) return
  chmodSync(root, 0o700)
  for (const entry of readdirSync(root)) unlock(join(root, entry))
}

const built = (root: string, mark: string, also: Record<string, string> = {}): string => {
  mkdirSync(join(root, 'assets', 'deep'), { recursive: true })
  writeFileSync(join(root, APP_PAGE), `page ${mark}`)
  writeFileSync(join(root, SET_UP_PAGE), `set up ${mark}`)
  writeFileSync(join(root, 'assets', 'app.js'), `script ${mark}`)
  writeFileSync(join(root, 'assets', 'deep', 'chunk.js'), `chunk ${mark}`)
  for (const [name, text] of Object.entries(also)) writeFileSync(join(root, name), text)
  return root
}

const delivered = (name: string, mark: string, also: Record<string, string> = {}): string => {
  const root = built(join(scratch, name), mark, also)
  lock(root)
  return root
}

const taken = (folder: string, from: string): string => {
  try {
    const took = takeApp(folder, from)
    return 'unfit' in took ? `unfit: ${took.unfit}` : took.taken ? 'taken' : 'kept'
  } catch (error) {
    return `thrown: ${(error as NodeJS.ErrnoException).code ?? ''} ${(error as Error).message}`
  }
}

const leftovers = (folder: string): string[] => readdirSync(folder).filter(name => name !== 'app')
const ownerWrites = (root: string): boolean => existsSync(root) && entriesOf(root).every(entry => entry.mode === (entry.dir ? 0o700 : 0o600))

try {
  console.log('§1 a delivered app whose folders are read-only (0500) and whose files are read-only (0400) is taken')
  const folder = join(scratch, 'door')
  const served = servedAppIn(folder)
  const first = delivered('first', 'one', { 'only-one.js': 'gone with the first' })
  const firstBefore = JSON.stringify(entriesOf(first))
  const firstTake = taken(folder, first)
  check('the read-only delivery is taken', firstTake === 'taken', firstTake)
  check('the family’s copy holds every file of the delivery, the pages and the files folders deep', textsOf(served) === textsOf(first), textsOf(served))
  if (modesBind) check('every folder of the copy is the owner’s alone to write and every file the owner’s alone to read and write', ownerWrites(served), modesOf(served))
  check('the delivery is as it was: its modes and its files', JSON.stringify(entriesOf(first)) === firstBefore, JSON.stringify(entriesOf(first)))
  check('nothing but the copy is left in the family’s folder', JSON.stringify(leftovers(folder)) === '[]', JSON.stringify(leftovers(folder)))

  console.log('§2 two more read-only deliveries replace it, one after the other')
  const second = delivered('second', 'two')
  const secondTake = taken(folder, second)
  check('the second delivery replaces the first', secondTake === 'taken' && textsOf(served) === textsOf(second), `${secondTake} ${textsOf(served)}`)
  check('nothing of the first is left behind: no file only it had, no copy on its way in or out', !existsSync(join(served, 'only-one.js')) && JSON.stringify(leftovers(folder)) === '[]', JSON.stringify(leftovers(folder)))
  const third = delivered('third', 'three')
  const thirdTake = taken(folder, third)
  check('the third delivery replaces the second', thirdTake === 'taken' && textsOf(served) === textsOf(third) && JSON.stringify(leftovers(folder)) === '[]', `${thirdTake} ${JSON.stringify(leftovers(folder))}`)
  if (modesBind) check('the copy that replaced is the owner’s to write', ownerWrites(served), modesOf(served))

  console.log('§3 an earlier Mercury left read-only copies: the one served, one half taken and one on its way out')
  const stale = join(scratch, 'stale-door')
  mkdirSync(stale, { recursive: true })
  lock(built(servedAppIn(stale), 'served before'))
  const halfTaken = built(`${servedAppIn(stale)}.taking`, 'half taken')
  removeScratch(join(halfTaken, APP_PAGE))
  lock(halfTaken)
  lock(built(`${servedAppIn(stale)}.leaving`, 'on its way out'))
  check('the app an earlier Mercury served is still the one to serve', recoverApp(stale) && readFileSync(join(servedAppIn(stale), APP_PAGE), 'utf8') === 'page served before')
  const fourth = delivered('fourth', 'four')
  const staleTake = taken(stale, fourth)
  check('a delivery replaces the read-only copy that was served', staleTake === 'taken' && textsOf(servedAppIn(stale)) === textsOf(fourth), staleTake)
  check('the read-only copies left half taken and on their way out are gone', JSON.stringify(leftovers(stale)) === '[]', JSON.stringify(leftovers(stale)))
  const fifthTake = taken(stale, delivered('fifth', 'five'))
  check('and the next delivery replaces that one', fifthTake === 'taken' && readFileSync(join(servedAppIn(stale), APP_PAGE), 'utf8') === 'page five' && JSON.stringify(leftovers(stale)) === '[]', `${fifthTake} ${JSON.stringify(leftovers(stale))}`)

  for (const stage of ['leaving', 'taking']) {
    const door = join(scratch, `unrecorded-${stage}`)
    const served = servedAppIn(door)
    const source = built(join(scratch, `selected-${stage}`), 'selected')
    const copy = built(`${served}.${stage}`, 'selected', { 'assets/deep/chunk.js': 'chunk previous' })
    check(`a complete app.${stage} with the right pages but different assets stays unserved`, !recoverApp(door, { from: source }) && !existsSync(served) && existsSync(copy), textsOf(copy))
    check(`a missing source cannot claim an unrecorded app.${stage}`, !recoverApp(door, { from: join(scratch, 'absent-source') }) && !existsSync(served), textsOf(copy))
    check(`app.${stage} cannot vouch for its own source`, !recoverApp(door, { from: copy }) && !existsSync(served), textsOf(copy))
    writeFileSync(join(copy, 'assets', 'deep', 'chunk.js'), 'chunk selected')
    check(`a whole matching app.${stage} can finish an interrupted take`, recoverApp(door, { from: source }) && textsOf(served) === textsOf(source), textsOf(served))
  }

  for (const stage of ['leaving', 'taking']) {
    const interrupted = join(scratch, `interrupted-${stage}`)
    const copy = servedAppIn(interrupted)
    const prior = built(`${copy}.${stage}`, 'four')
    lock(prior)
    const before = entriesOf(prior)
    const restored = taken(interrupted, fourth)
    const after = existsSync(copy) ? entriesOf(copy) : []
    check(
      `recovering the read-only copy left ${stage} makes just its top folder writable, without copying the delivery again`,
      restored === 'kept' && !existsSync(prior) && (!modesBind || after[0]?.mode === 0o700) && JSON.stringify(after.slice(1)) === JSON.stringify(before.slice(1)),
      `${restored} ${modesOf(copy)}`,
    )
  }
  const beside = join(scratch, 'beside-door')
  mkdirSync(beside)
  symlinkSync(first, servedAppIn(beside), 'junction')
  const movedLink = taken(beside, fourth)
  check('moving a link aside does not unlock the delivery it names', movedLink === 'taken' && JSON.stringify(entriesOf(first)) === firstBefore && textsOf(servedAppIn(beside)) === textsOf(fourth), `${movedLink} ${modesOf(first)}`)

  console.log('§4 a delivery that cannot be read through throws what failed, and the app that was served stays')
  if (modesBind) {
    const unreadable = delivered('unreadable', 'six')
    chmodSync(join(unreadable, APP_PAGE), 0o000)
    const servedBefore = textsOf(servedAppIn(stale))
    const failed = taken(stale, unreadable)
    check('what is thrown is the page that could not be read, not the tidying after it', failed.startsWith('thrown: EACCES') && failed.includes(join(unreadable, APP_PAGE)), failed)
    check('the app that was served is still served, whole', recoverApp(stale) && textsOf(servedAppIn(stale)) === servedBefore, textsOf(servedAppIn(stale)))
    check('no half copy is left', JSON.stringify(leftovers(stale)) === '[]', JSON.stringify(leftovers(stale)))
    const after = taken(stale, delivered('seventh', 'seven'))
    check('and the next delivery is taken', after === 'taken' && readFileSync(join(servedAppIn(stale), APP_PAGE), 'utf8') === 'page seven', after)
  } else {
    noteProofSkip('prove-phone-door-app', 'file modes do not keep this user from reading a file, so the page that cannot be read is left out')
  }

  console.log('§5 a folder that is one of the door’s own copies, holds the door’s folder, or leads into it or back to itself')
  const own = join(scratch, 'own-door')
  const ownServed = servedAppIn(own)
  const ownBefore = taken(own, delivered('eighth', 'eight'))
  for (const copy of ['taking', 'leaving']) {
    const left = built(`${ownServed}.${copy}`, `left ${copy}`)
    const leftBefore = textsOf(left)
    const from = taken(own, left)
    check(
      `the copy the door left ${copy} is refused as the folder to take the app from, and is left as it was beside the app that is served`,
      ownBefore === 'taken' && from.startsWith('unfit: ') && from.includes(left) && textsOf(left) === leftBefore && readFileSync(join(ownServed, APP_PAGE), 'utf8') === 'page eight',
      `${from} ${textsOf(left)}`,
    )
    unlock(left)
    removeScratch(left)
  }
  const holder = built(join(scratch, 'holder'), 'holder')
  const held = join(holder, 'door')
  const fromItsHolder = taken(held, holder)
  check('a folder that holds the door’s folder is refused, and nothing of it is copied into itself', fromItsHolder.startsWith('unfit: ') && fromItsHolder.includes(holder) && JSON.stringify(readdirSync(held)) === '[]', `${fromItsHolder} ${JSON.stringify(readdirSync(held))}`)
  const looped = built(join(scratch, 'looped'), 'looped')
  symlinkSync(looped, join(looped, 'assets', 'up'), 'junction')
  const fromALoop = taken(own, looped)
  check('a folder with a link that leads back to a folder above it is not taken: what is thrown names the link, the app that was served stays, and no half copy is left', fromALoop.startsWith('thrown: ') && fromALoop.includes(join(looped, 'assets', 'up')) && fromALoop.includes('leads back to') && readFileSync(join(ownServed, APP_PAGE), 'utf8') === 'page eight' && JSON.stringify(leftovers(own)) === '[]', `${fromALoop} ${JSON.stringify(leftovers(own))}`)
  const linked = built(join(scratch, 'linked'), 'linked')
  symlinkSync(own, join(linked, 'assets', 'door'), 'junction')
  const fromALinkIn = taken(own, linked)
  check('a folder with a link that leads into the door’s folder is not taken either, and the copy is never copied into itself', fromALinkIn.startsWith('thrown: ') && fromALinkIn.includes(join(linked, 'assets', 'door')) && fromALinkIn.includes('leads into the folder the phone’s door keeps') && readFileSync(join(ownServed, APP_PAGE), 'utf8') === 'page eight' && JSON.stringify(leftovers(own)) === '[]', `${fromALinkIn} ${JSON.stringify(leftovers(own))}`)
  const shared = join(scratch, 'shared')
  mkdirSync(shared)
  writeFileSync(join(shared, 'mark.svg'), 'a mark kept beside the delivery')
  const withALink = built(join(scratch, 'with-a-link'), 'nine')
  symlinkSync(shared, join(withALink, 'assets', 'shared'), 'junction')
  lock(shared)
  const fromALinkOut = taken(own, withALink)
  check(
    'a link that leads to a folder beside the delivery is taken as the folder it leads to, in a folder of the copy’s own',
    fromALinkOut === 'taken' && readFileSync(join(ownServed, APP_PAGE), 'utf8') === 'page nine' && lstatSync(join(ownServed, 'assets', 'shared')).isDirectory() && readFileSync(join(ownServed, 'assets', 'shared', 'mark.svg'), 'utf8') === 'a mark kept beside the delivery',
    `${fromALinkOut} ${textsOf(ownServed)}`,
  )

  console.log('§6 a take from a delivery that has not changed, and a record that has not changed')
  const again = join(scratch, 'again-door')
  const againServed = servedAppIn(again)
  const steady = built(join(scratch, 'steady'), 'ten')
  const placed = (root: string): string => JSON.stringify(entriesOf(root).map(entry => [entry.path, String(lstatSync(join(root, entry.path), { bigint: true }).ino)]))
  const firstOfThem = taken(again, steady)
  const placedFirst = placed(againServed)
  const secondOfThem = taken(again, steady)
  check('the second take from an unchanged delivery copies nothing: the served copy is the same folders and files, not ones made again', firstOfThem === 'taken' && secondOfThem === 'kept' && placed(againServed) === placedFirst && JSON.stringify(leftovers(again)) === '[]', `${firstOfThem} ${secondOfThem} ${placed(againServed)} was ${placedFirst}`)
  const script = join(steady, 'assets', 'deep', 'chunk.js')
  const { atime, mtime } = statSync(script)
  writeFileSync(script, 'chunk TEN')
  utimesSync(script, atime, mtime)
  const afterOneByte = taken(again, steady)
  check('a file of the delivery changed in place, to the same length and under the same times, is taken', afterOneByte === 'taken' && readFileSync(join(againServed, 'assets', 'deep', 'chunk.js'), 'utf8') === 'chunk TEN' && textsOf(againServed) === textsOf(steady), `${afterOneByte} ${textsOf(againServed)}`)
  writeFileSync(join(steady, 'assets', 'added.js'), 'a file added')
  const afterAFileMore = taken(again, steady)
  removeScratch(join(steady, 'assets', 'app.js'))
  const afterAFileLess = taken(again, steady)
  check('a file added to the delivery, and one removed from it, are each taken', afterAFileMore === 'taken' && afterAFileLess === 'taken' && textsOf(againServed) === textsOf(steady) && taken(again, steady) === 'kept', `${afterAFileMore} ${afterAFileLess} ${textsOf(againServed)}`)
  writeFileSync(join(againServed, SET_UP_PAGE), 'set up, changed in the copy')
  const afterTheCopyChanged = taken(again, steady)
  check('a served copy that no longer equals the delivery is replaced by it', afterTheCopyChanged === 'taken' && textsOf(againServed) === textsOf(steady), `${afterTheCopyChanged} ${textsOf(againServed)}`)
  mkdirSync(`${againServed}.taking`)
  const withAHalfCopyLeft = taken(again, steady)
  check('a half copy an interrupted take left is still removed when nothing is copied', withAHalfCopyLeft === 'kept' && JSON.stringify(leftovers(again)) === '[]', `${withAHalfCopyLeft} ${JSON.stringify(leftovers(again))}`)
  const recordOf = (): string => String(lstatSync(doorRecordPath(again), { bigint: true }).ino)
  await underFamilyDoorLock(again, held => writeDoorRecord(held, { app: steady, port: 4126, on: true }))
  const recordFirst = recordOf()
  const same = await underFamilyDoorLock(again, held => writeDoorRecord(held, { app: steady, port: 4126, on: true }))
  const recordSame = recordOf()
  const changed = await underFamilyDoorLock(again, held => writeDoorRecord(held, { port: 4127 }))
  check(
    'the door’s record is not written again when no field of it changes, is returned as it stands, and is written when one does',
    recordSame === recordFirst && same?.done.port === 4126 && same.done.on === true && changed?.done.port === 4127 && recordOf() !== recordFirst && (JSON.parse(readFileSync(doorRecordPath(again), 'utf8')) as { port: number }).port === 4127,
    JSON.stringify({ recordFirst, recordSame, recordNow: recordOf(), same, changed }),
  )
} finally {
  unlock(scratch)
  removeScratch(scratch)
}

console.log(failures === 0 ? '\nprove-phone-door-app: ALL LAWS HOLD' : `\nprove-phone-door-app: ${failures} FAILURE(S)`)
process.exit(failures === 0 ? 0 : 1)
