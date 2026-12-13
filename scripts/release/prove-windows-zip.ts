#!/usr/bin/env bun
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { noteProofSkip, skipProof } from '../lib/captureDriver.ts'
import { expandArchive, POWERSHELLS, startsPowerShell, zipFolder } from './windowsZip.mjs'

console.log('============================================================')
console.log(" The packager's zip step, in each PowerShell, on a folder holding a file dated before 1980")
console.log('============================================================')
if (process.platform !== 'win32') skipProof('windows-zip', 'not Windows: the packager makes its zip with PowerShell on a Windows host only, so there is nothing to run here')

const FIX_HINT = 'to fix: zipFolder or expandArchive in scripts/release/windowsZip.mjs'
let failures = 0
const check = (label: string, cond: boolean, detail = ''): void => {
  if (!cond) failures++
  console.log(`  [${cond ? 'PASS' : 'FAIL'}] ${label}${!cond && detail ? ` — ${detail}` : ''}${!cond ? ` | ${FIX_HINT}` : ''}`)
}
const pad = (n: number): string => String(n).padStart(2, '0')
const storedDates = (archive: string): Map<string, string> => {
  const dates = new Map<string, string>()
  if (!existsSync(archive)) return dates
  const zip = readFileSync(archive)
  let end = zip.length - 22
  while (end > 0 && zip.readUInt32LE(end) !== 0x06054b50) end--
  let at = zip.readUInt32LE(end + 16)
  for (let left = zip.readUInt16LE(end + 10); left > 0; left--) {
    const time = zip.readUInt16LE(at + 12)
    const date = zip.readUInt16LE(at + 14)
    const nameLength = zip.readUInt16LE(at + 28)
    dates.set(zip.toString('utf8', at + 46, at + 46 + nameLength), `${(date >> 9) + 1980}-${pad((date >> 5) & 15)}-${pad(date & 31)} ${pad(time >> 11)}:${pad((time >> 5) & 63)}:${pad((time & 31) * 2)}`)
    at += 46 + nameLength + zip.readUInt16LE(at + 30) + zip.readUInt16LE(at + 32)
  }
  return dates
}
const sameBytes = (one: string, other: string): boolean => existsSync(one) && readFileSync(one).equals(readFileSync(other))

const scratch = mkdtempSync(join(tmpdir(), 'mercury-windows-zip-'))
const handed = process.env.PSModulePath
try {
  const folder = join(scratch, 'mercury')
  const licence = join(folder, 'LICENSE')
  const guide = join(folder, 'docs', 'guide.txt')
  mkdirSync(join(folder, 'docs'), { recursive: true })
  mkdirSync(join(folder, 'vendor', 'empty'), { recursive: true })
  writeFileSync(licence, 'a licence file dated as a crate carries it\n')
  writeFileSync(guide, 'a file dated in this century\n')
  const crateDate = new Date('1973-11-29T21:33:09Z')
  const guideDate = new Date(2001, 1, 3, 4, 5, 6)
  utimesSync(licence, crateDate, crateDate)
  utimesSync(guide, guideDate, guideDate)
  const entries = ['mercury/LICENSE', 'mercury/docs/guide.txt', 'mercury/vendor/', 'mercury/vendor/empty/']

  const newerModules = join(process.env.ProgramFiles ?? 'C:\\Program Files', 'PowerShell', '7', 'Modules')
  const legs: Array<{ from: string; modules: string | undefined }> = [{ from: 'from a plain shell', modules: undefined }]
  if (existsSync(newerModules)) legs.push({ from: "with PowerShell 7's module path handed down, as from its window", modules: [newerModules, handed].filter(Boolean).join(';') })
  else noteProofSkip('windows-zip', `this host has no ${newerModules}, so no module path handed down from PowerShell 7 can make Windows PowerShell 5.1 stumble`)

  for (const powershell of POWERSHELLS) {
    if (!startsPowerShell(powershell)) {
      noteProofSkip('windows-zip', `${powershell} does not start on this host, so the zip step is not driven with it`)
      continue
    }
    for (const [index, leg] of legs.entries()) {
      console.log(`\n${powershell}, ${leg.from}`)
      if (leg.modules === undefined) delete process.env.PSModulePath
      else process.env.PSModulePath = leg.modules
      const archive = join(scratch, `${powershell}-${index}.zip`)
      const out = join(scratch, `${powershell}-${index}`)
      const zipped = zipFolder(powershell, folder, archive)
      check('the zip step makes the zip', zipped === null && existsSync(archive), zipped ?? 'it said nothing and left no zip')
      const dates = storedDates(archive)
      check("its entries are the folder's files and its folders with no file of their own, named from the folder with forward slashes", [...dates.keys()].sort().join(' ') === entries.join(' '), [...dates.keys()].join(' '))
      check('the licence dated 1973-11-29 enters it as 1980-01-01 00:00:00', dates.get('mercury/LICENSE') === '1980-01-01 00:00:00', String(dates.get('mercury/LICENSE')))
      check('a file dated 2001-02-03 04:05:06 enters it with that date', dates.get('mercury/docs/guide.txt') === '2001-02-03 04:05:06', String(dates.get('mercury/docs/guide.txt')))
      check('the folder is left as it was: its licence is still dated 1973-11-29', statSync(licence).mtime.getTime() === crateDate.getTime(), statSync(licence).mtime.toISOString())
      const expanded = expandArchive(powershell, archive, out)
      const back = join(out, 'mercury', 'LICENSE')
      check(
        'Expand-Archive in the same PowerShell gives the files back with their bytes, the licence dated 1980-01-01, the empty folder too',
        expanded === null && sameBytes(back, licence) && sameBytes(join(out, 'mercury', 'docs', 'guide.txt'), guide) && statSync(back).mtime.getTime() === new Date(1980, 0, 1).getTime() && existsSync(join(out, 'mercury', 'vendor', 'empty')),
        expanded ?? 'the files it gave back differ',
      )
    }
    if (handed === undefined) delete process.env.PSModulePath
    else process.env.PSModulePath = handed
    const missing = join(scratch, 'missing')
    const nowhere = join(missing, 'nowhere.zip')
    const words = zipFolder(powershell, folder, nowhere)
    check(`${powershell}: a zip call that fails returns the call's own words, naming where it could not write, and leaves no zip`, words !== null && words.includes(missing) && !existsSync(nowhere), String(words))
  }
} finally {
  if (handed === undefined) delete process.env.PSModulePath
  else process.env.PSModulePath = handed
  rmSync(scratch, { recursive: true, force: true })
}

console.log(failures === 0 ? '\nprove-windows-zip: ALL LAWS HOLD' : `\nprove-windows-zip: ${failures} FAILURE(S)`)
process.exit(failures === 0 ? 0 : 1)
