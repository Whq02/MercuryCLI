#!/usr/bin/env bun
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { copyFileSync, createReadStream, existsSync, mkdirSync, readdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { downloadPinnedFile, PINNED_STORE_URL, pinnedDownloadWords, pinnedStoreName } from '../../src/platform/network/pinnedDownload.ts'
import { pinnedInputs, type PinnedInput } from './pinnedInputs.ts'

const ROOT = resolve(import.meta.dir, '..', '..')
const STAGING = join(tmpdir(), 'mercury-build-inputs')
const READ_BACK = join(STAGING, 'read-back')
const WORKERS = 4
const READ_BACK_TRIES = 6
const READ_BACK_PAUSE_MS = 20_000

function fail(msg: string): never {
  console.error(`fill-store: ${msg}`)
  process.exit(1)
}

const address = /^https:\/\/github\.com\/([^/]+\/[^/]+)\/releases\/download\/([^/]+)$/.exec(PINNED_STORE_URL) ?? fail(`the store address ${PINNED_STORE_URL} is not a GitHub release download address`)
const REPO = address[1]!
const TAG = address[2]!

const argv = process.argv.slice(2)
const fromDirs = argv.flatMap((arg, i) => (arg === '--from' ? [resolve(argv[i + 1] ?? fail('--from wants a folder'))] : []))

const gh = (args: string[]): string => execFileSync('gh', args, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 })

interface StoreAsset {
  size: number
  digest: string
}

function storeAssets(): Map<string, StoreAsset> {
  const id = gh(['api', `repos/${REPO}/releases/tags/${TAG}`, '--jq', '.id']).trim()
  const lines = gh(['api', '--paginate', `repos/${REPO}/releases/${id}/assets?per_page=100`, '--jq', '.[] | [.name, .size, (.digest // "")] | @tsv']).split('\n').filter(Boolean)
  return new Map(lines.map(line => {
    const [name, size, digest] = line.split('\t')
    return [name!, { size: Number(size), digest: digest ?? '' }]
  }))
}

function filesUnder(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
    const path = join(dir, entry.name)
    if (entry.isDirectory()) return filesUnder(path)
    return entry.isFile() ? [path] : []
  })
}

async function localIndex(): Promise<Map<string, string>> {
  const index = new Map<string, string>()
  for (const path of fromDirs.flatMap(filesUnder)) {
    const sha256 = createHash('sha256')
    const sha512 = createHash('sha512')
    for await (const chunk of createReadStream(path)) {
      sha256.update(chunk as Buffer)
      sha512.update(chunk as Buffer)
    }
    index.set(`sha256-${sha256.digest('hex')}`, path)
    index.set(`sha512-${sha512.digest('hex')}`, path)
  }
  return index
}

function standsInStore(pin: PinnedInput, asset: StoreAsset | undefined): boolean | null {
  if (asset === undefined) return false
  if (pin.bytes !== undefined && asset.size !== pin.bytes) return false
  if (pin.sha256 === undefined || asset.digest === '') return null
  return asset.digest === `sha256:${pin.sha256}`
}

async function readBack(pin: PinnedInput, name: string): Promise<boolean> {
  for (let attempt = 1; attempt <= READ_BACK_TRIES; attempt++) {
    if ((await downloadPinnedFile({ ...pin, file: name, url: [] }, READ_BACK, { force: true }).catch(() => null)) !== null) return true
    if (attempt < READ_BACK_TRIES) await sleep(READ_BACK_PAUSE_MS)
  }
  return false
}

async function main(): Promise<void> {
  const pins = pinnedInputs(ROOT)
  const byName = new Map<string, PinnedInput[]>()
  for (const pin of pins) byName.set(pinnedStoreName(pin), [...(byName.get(pinnedStoreName(pin)) ?? []), pin])
  console.log(`fill-store: ${pins.length} pinned files (${byName.size} distinct) in the locks; the store is ${PINNED_STORE_URL}`)

  const before = storeAssets()
  const missing = [...byName].filter(([name, [pin]]) => standsInStore(pin!, before.get(name)) === false)
  console.log(`fill-store: the store holds ${before.size} files; ${missing.length} to add`)
  const index = missing.length > 0 && fromDirs.length > 0 ? await localIndex() : new Map<string, string>()
  mkdirSync(STAGING, { recursive: true })

  const queue = [...missing]
  const failed: string[] = []
  await Promise.all(Array.from({ length: WORKERS }, async () => {
    for (let next = queue.shift(); next !== undefined; next = queue.shift()) {
      const [name, [pin]] = next
      const staged = join(STAGING, name)
      const local = index.get(name)
      if (local !== undefined && !existsSync(staged)) copyFileSync(local, staged)
      try {
        const got = await downloadPinnedFile({ ...pin!, file: name }, STAGING)
        const words = got.from === 'disk' && local !== undefined ? `from ${local}` : pinnedDownloadWords(got)
        gh(['release', 'upload', TAG, got.path, '--repo', REPO, ...(before.has(name) ? ['--clobber'] : [])])
        console.log(`fill-store: added ${pin!.file} as ${name.slice(0, 19)}… (${got.bytes} bytes, ${words})`)
      } catch (error) {
        failed.push(`${pin!.lock} ${pin!.file}: ${error instanceof Error ? error.message : String(error)}`)
      }
    }
  }))
  if (failed.length > 0) fail(`${failed.length} pinned files did not reach the store:\n${failed.join('\n')}`)

  const after = missing.length > 0 ? storeAssets() : before
  const verdicts = await Promise.all([...byName].map(async ([name, group]) => ({ name, group, stands: standsInStore(group[0]!, after.get(name)) ?? (await readBack(group[0]!, name)) })))
  let equal = 0
  for (const { name, group, stands } of verdicts) {
    for (const pin of group) console.log(`${stands ? 'ok ' : 'BAD'} ${name.slice(0, 19)}…  ${pin.lock}  ${pin.file}  ${stands ? 'in the store, hash equal' : 'not in the store as pinned'}`)
    if (stands) equal += group.length
  }
  if (equal !== pins.length) fail(`${pins.length - equal} of ${pins.length} pinned files are not in the store as pinned`)
  console.log(`fill-store: all ${pins.length} pinned files are in the store, hash equal`)
}

await main()
