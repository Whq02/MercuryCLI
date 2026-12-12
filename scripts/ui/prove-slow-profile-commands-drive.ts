#!/usr/bin/env bun
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { seedFirstRun } from '../lib/firstRunSeed.ts'
import { startFixtureApi } from '../lib/fixtureApi.ts'
import { key, stagedPageDrive } from '../lib/stagedPageDrive.ts'
import { skipProof } from '../lib/captureDriver.ts'

const PAGE = 'src/screen/boot-face/BootProfilesScreen.tsx'
const DOOR = 'src/platform/profiles/profiles.ts'
const DOWN = '\u001b[B'
const END = '\u001b[F'
const BACKSPACE = '\u007f'
const fixture = await startFixtureApi([])
let failures = 0
const check = (label: string, ok: boolean, fix: string): void => {
  if (!ok) failures++
  console.log(`[${ok ? 'PASS' : 'FAIL'}] ${label}${ok ? '' : ': ' + fix}`)
}
const squash = (text: string): string => text.replace(/\s+/g, '')
const rowOf = (frame: string, id: number): string => {
  const line = frame.split('\n').find(row => new RegExp(`^[│❯\\s]*${id} · `).test(row)) ?? ''
  return line.slice(0, line.lastIndexOf('│') + 1).trim()
}
const read = (path: string): string => (existsSync(path) ? readFileSync(path, 'utf8') : '(no file)')
const commandFor = (bin: string, id: number, home: string): string => `#!/bin/sh\n# mercury-managed-profile ${id}\nMERCURY_CONFIG_DIR='${home}' exec '${join(bin, 'mercury')}' "$@"\n`
const toThePage = [key('New Session', END + '\r')]

const drive = stagedPageDrive({ name: 'profile-commands', page: PAGE, framesDir: undefined, fixtureUrl: fixture.url, check })
if (drive === null) {
  await fixture.close()
  skipProof('profile-commands-drive', 'the profile commands drive requires the POSIX capture driver')
}

try {
  let seen = { marker: '', record: '', command: '', strays: true }
  const back = await drive(120, 40, {
    name: 'back',
    sends: [...toThePage, key('3 · Profile 3', 'n')],
    readyText: 'in the list again',
    env: staged => ({ MERCURY_CONFIG_DIR: `${staged.home}3` }),
    stage: staged => {
      writeFileSync(join(staged.home, 'profiles.json'), JSON.stringify({ profiles: [{ id: 2 }] }))
      seedFirstRun(`${staged.home}3`, [staged.cwd])
    },
    after: staged => {
      seen = {
        marker: read(join(`${staged.home}3`, 'profile.json')),
        record: read(join(staged.home, 'profiles.json')),
        command: read(join(staged.bin, 'mercury3')),
        strays: existsSync(`${staged.home}4`) || existsSync(join(staged.bin, 'mercury4')) || existsSync(join(`${staged.home}3`, 'profiles.json')),
      }
      return true
    },
  })
  const home3 = `${back.home}3`
  check('in a folder beside the first home that the list does not hold, n puts that folder back under its own number and says which command starts it', squash(back.frame('back')).includes(squash('Profile 3 is in the list again — mercury3 starts it')) && rowOf(back.frame('back'), 3).includes('mercury3') && rowOf(back.frame('back'), 4) === '', `n in a home the list does not hold must take that home's own number (createProfile in ${DOOR}) and the page must say so (the n action of ${PAGE}); row 3 reads: ${rowOf(back.frame('back'), 3) || 'no row'}; row 4: ${rowOf(back.frame('back'), 4) || 'no row'}`)
  check('the folder holds its marker, the first home lists it, its command names it, and no other profile was made', seen.marker === `${JSON.stringify({ first: back.home, id: 3 })}\n` && (JSON.parse(seen.record === '(no file)' ? '{"profiles":[]}' : seen.record) as { profiles: Array<{ id: number }> }).profiles.map(row => row.id).join(',') === '2,3' && seen.command.includes(`MERCURY_CONFIG_DIR='${home3}'`) && !seen.strays, `createProfile in ${DOOR} writes the marker, the command and the row for the home it was asked from; marker: ${seen.marker.trim()}; list: ${seen.record.replace(/\s+/g, ' ')}; command: ${seen.command.replace(/\n/g, ' | ')}; another profile or a list in the folder: ${String(seen.strays)}`)

  let left = { marker: '', own: '', other: '', record: '' }
  const elsewhere = '/elsewhere/.mercury2'
  const removed = await drive(120, 40, {
    name: 'removed',
    sends: [
      ...toThePage,
      key('3 · Profile 3', DOWN + DOWN + BACKSPACE),
      key('remove Profile 3?', '\x19'),
      key('remove Profile 3?', '\x1by', 'after-control'),
      key('remove Profile 3?', '\x1b[200~y\x1b[201~', 'after-alt'),
      key('remove Profile 3?', 'y', 'after-paste'),
      key('Profile 3 removed', DOWN + BACKSPACE, 'three'),
      key('remove Profile 2?', 'y'),
    ],
    readyText: 'Profile 2 removed',
    stage: staged => {
      writeFileSync(join(staged.home, 'profiles.json'), JSON.stringify({ profiles: [{ id: 2 }, { id: 3 }] }))
      for (const id of [2, 3]) {
        mkdirSync(`${staged.home}${id}`, { recursive: true })
        writeFileSync(join(`${staged.home}${id}`, 'profile.json'), `${JSON.stringify({ first: staged.home, id })}\n`)
      }
      writeFileSync(join(staged.bin, 'mercury3'), commandFor(staged.bin, 3, `${staged.home}3`), { mode: 0o755 })
      writeFileSync(join(staged.bin, 'mercury2'), commandFor(staged.bin, 2, elsewhere), { mode: 0o755 })
    },
    after: staged => {
      left = {
        marker: read(join(`${staged.home}3`, 'profile.json')),
        own: read(join(staged.bin, 'mercury3')),
        other: read(join(staged.bin, 'mercury2')),
        record: read(join(staged.home, 'profiles.json')),
      }
      return true
    },
  })
  for (const step of ['control', 'alt', 'paste']) check(`profile removal ignores ${step} y`, removed.frame(`after-${step}`).includes('remove Profile 3?'), PAGE)
  check('removing a profile takes its command and its marker and leaves its folder', removed.frame('three').includes('Profile 3 removed') && left.own === '(no file)' && left.marker === '(no file)', `removeProfile in ${DOOR} removes the command that names the profile's folder and the folder's profile.json; command: ${left.own.replace(/\n/g, ' | ')}; marker: ${left.marker.trim()}`)
  check('a command with the same name that starts another folder is left as it was and named', squash(removed.frame('removed')).includes(squash('left in place, not its command')) && left.other === commandFor(removed.bin, 2, elsewhere) && left.record === '(no file)', `a command is this profile's only when it names this profile's folder (carries in ${DOOR}); the file reads: ${left.other.replace(/\n/g, ' | ')}; the list: ${left.record.replace(/\s+/g, ' ')}`)
} finally {
  await fixture.close()
}

console.log(failures === 0 ? '\nprove-profile-commands-drive: ALL HOLD' : `\nprove-profile-commands-drive: ${failures} FAIL`)
process.exit(failures === 0 ? 0 : 1)
