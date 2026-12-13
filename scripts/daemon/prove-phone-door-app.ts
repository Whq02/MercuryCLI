#!/usr/bin/env bun
;(globalThis as Record<string, unknown>).MACRO = { VERSION: '1.0.0' }

import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { noteProofSkip } from '../lib/captureDriver.ts'
import { removeScratch } from '../lib/removeScratch.ts'

const HINT = 'the family’s folder keeps its own copy of the phone app (src/daemon/phone-door/record.ts takeApp): every folder of the copy is the owner’s to write and every file the owner’s to read and write whatever the modes of the folder it was copied from, a copy an earlier Mercury left read-only is unlocked before it is removed, the folder copied from is never changed, and a copy that fails throws what failed and leaves the app that was served'

const scratch = realpathSync(mkdtempSync(join(tmpdir(), 'phone-door-app-')))
for (const name of Object.keys(process.env)) if (name.startsWith('MERCURY_')) delete process.env[name]
process.env.HOME = scratch
process.env.MERCURY_CONFIG_DIR = scratch

const { APP_PAGE, SET_UP_PAGE, recoverApp, servedAppIn, takeApp } = await import('../../src/daemon/phone-door/record.ts')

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
  if (!lstatSync(root, { throwIfNoEntry: false })?.isDirectory()) return
  chmodSync(root, 0o700)
  for (const entry of readdirSync(root, { withFileTypes: true })) if (entry.isDirectory()) unlock(join(root, entry.name))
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
    const unfit = takeApp(folder, from)
    return unfit === null ? 'taken' : `unfit: ${unfit}`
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
} finally {
  unlock(scratch)
  removeScratch(scratch)
}

console.log(failures === 0 ? '\nprove-phone-door-app: ALL LAWS HOLD' : `\nprove-phone-door-app: ${failures} FAILURE(S)`)
process.exit(failures === 0 ? 0 : 1)
