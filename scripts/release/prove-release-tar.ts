import { extractReleaseTar, listReleaseTar, packReleaseTar } from './releaseTar.mjs'
import { randomBytes } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { createGunzip } from 'node:zlib'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..')
const OWNER = join(ROOT, 'dist', 'verify-artifact.mjs')

let failures = 0
function check(label: string, cond: boolean, detail = ''): void {
  if (!cond) failures++
  console.log(`  [${cond ? 'PASS' : 'FAIL'}] ${label}${cond ? '' : `${detail ? ` — ${detail}` : ''} — to fix: scripts/release/releaseTar.mjs must write the archive so that it ends where its gzip member ends, since every installed updater reads anything after it as a broken stream`}`)
}

function gzipMemberBytes(bytes: Buffer): Promise<number> {
  return new Promise((done, failed) => {
    const gunzip = createGunzip()
    gunzip.on('data', () => {})
    gunzip.on('error', failed)
    gunzip.on('end', () => done(gunzip.bytesWritten))
    gunzip.end(bytes)
  })
}

const scratch = mkdtempSync(join(tmpdir(), 'mercury release tar '))
try {
  if (!existsSync(OWNER)) check('dist/verify-artifact.mjs is built', false, 'run bun run build.ts first')
  else {
    const owner = await import(pathToFileURL(OWNER).href)
    const stage = join(scratch, 'stage')
    const payload = join(stage, 'mercury')
    mkdirSync(join(payload, 'vendor', 'node'), { recursive: true })
    const blob = randomBytes(300_000)
    writeFileSync(join(payload, 'blob'), blob)
    writeFileSync(join(payload, 'manifest.json'), '{}\n')
    writeFileSync(join(payload, 'vendor', 'node', 'README'), 'node\n')
    const out = join(scratch, 'release out')
    mkdirSync(out)
    const archive = join(out, 'mercury-9.9.9-macos-arm64.tar.gz')
    packReleaseTar(archive, stage)

    const bytes = readFileSync(archive)
    const member = await gzipMemberBytes(bytes)
    check('the packed archive ends where its gzip member ends', member === bytes.byteLength, `${bytes.byteLength - member} bytes follow the gzip member's ${member}`)

    const listed = listReleaseTar(archive).map((name: string) => name.replace(/\/$/, '')).sort()
    check('the packed archive holds the mercury folder and nothing beside it', JSON.stringify(listed) === JSON.stringify(['mercury', 'mercury/blob', 'mercury/manifest.json', 'mercury/vendor', 'mercury/vendor/node', 'mercury/vendor/node/README']), JSON.stringify(listed))

    const read = await owner.checkArchiveBeforeUnpack(archive, 'tar.gz', owner.updateCeilings())
    check("the updater's own archive check passes the packed archive whole", read.state === 'ok' && read.entries === listed.length, JSON.stringify(read))

    const unpacked = join(scratch, 'unpacked here')
    mkdirSync(unpacked)
    extractReleaseTar(archive, unpacked)
    check('the packed archive unpacks to the bytes it was given', Buffer.compare(readFileSync(join(unpacked, 'mercury', 'blob')), blob) === 0)
  }
} finally {
  rmSync(scratch, { recursive: true, force: true })
}

console.log(`\nprove-release-tar: ${failures === 0 ? 'ALL HOLD' : `${failures} FAILURE(S)`}`)
process.exit(failures === 0 ? 0 : 1)
export {}
