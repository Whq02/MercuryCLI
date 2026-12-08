import { createHash } from 'node:crypto'
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { constants, zstdCompressSync } from 'node:zlib'
import { bundledMetadata } from '../../src/integrations/extensions/bundled/content.generated.ts'
import { shippedFilesOf } from '../../src/integrations/extensions/bundled/index.ts'
import { bundledAssetFile } from '../../src/platform/product/bundledAsset.ts'

export function vendorBundledAssets(output: string): { dir: string; files: number; rawBytes: number; packedBytes: number } {
  const dir = join(output, 'vendor', 'bundled-assets')
  rmSync(dir, { recursive: true, force: true })
  let rawBytes = 0
  let packedBytes = 0
  for (const [name, { digest }] of Object.entries(bundledMetadata)) {
    const text = Buffer.from(JSON.stringify(shippedFilesOf(name)))
    if (createHash('sha256').update(text).digest('hex').slice(0, 16) !== digest) throw new Error(`The files of the bundled extension ${name} differ from src/integrations/extensions/bundled/content.generated.ts; run bun scripts/extensions/gen-bundled.ts`)
    const packed = zstdCompressSync(text, { params: { [constants.ZSTD_c_compressionLevel]: 19, [constants.ZSTD_c_checksumFlag]: 1 } })
    const file = bundledAssetFile(output, `extensions/${name}-${digest}.json`)
    mkdirSync(dirname(file), { recursive: true })
    writeFileSync(file, packed)
    rawBytes += text.length
    packedBytes += packed.length
  }
  return { dir, files: Object.keys(bundledMetadata).length, rawBytes, packedBytes }
}
