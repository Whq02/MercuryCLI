import { mkdtempSync, symlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { keepLinkedScratch } from '../lib/nativePackFixture.ts'

const [pointed, mode] = process.argv.slice(2)
const folder = mkdtempSync(join(tmpdir(), 'native-stamp-linked-'))
symlinkSync(pointed!, join(folder, 'link'), 'junction')
if (mode === 'kept') keepLinkedScratch(folder)
console.log(`FOLDER ${folder}`)
