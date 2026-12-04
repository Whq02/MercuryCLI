import { chmodSync, copyFileSync, mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { openNativeFile } from '../../src/platform/native/open.ts'
import { keepLinkedScratch, removeOrKeepScratch } from '../lib/nativePackFixture.ts'

const [given, mode] = process.argv.slice(2)
const folder = mkdtempSync(join(tmpdir(), 'native-stamp-subject-'))
if (mode === 'stuck') {
  const shut = join(folder, 'shut')
  mkdirSync(shut)
  writeFileSync(join(shut, 'held.txt'), 'held')
  chmodSync(shut, 0o555)
  const library = join(folder, basename(given!))
  copyFileSync(given!, library)
  try {
    openNativeFile(library)
  } catch (error) {
    console.log(`NOT LOADED ${error instanceof Error ? error.message : String(error)}`)
  }
  removeOrKeepScratch(folder)
} else {
  symlinkSync(given!, join(folder, 'link'), 'junction')
  if (mode === 'kept') keepLinkedScratch(folder)
}
console.log(`FOLDER ${folder}`)
process.exit(0)
