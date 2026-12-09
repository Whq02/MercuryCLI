import { createHash } from 'node:crypto'
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join, relative, sep } from 'node:path'
import { constants, zstdCompressSync } from 'node:zlib'
import { buildMercuryChangelog } from '../../src/commands/update-notes/changelog.ts'
import { bundledMetadata } from '../../src/integrations/extensions/bundled/content.generated.ts'
import { shippedFilesOf } from '../../src/integrations/extensions/bundled/index.ts'
import { bundledDocPages } from '../../src/integrations/skills/bundled/mercuryDocsPages.ts'
import { bundledAssetFile } from '../../src/platform/product/bundledAsset.ts'

import { VULCAN_ADDON_DIGEST, VULCAN_ADDON_FILES } from '../../src/integrations/vulcan/addonFiles.generated.ts'

type BundledText = { name: string; text: string }

const digestOf = (text: string): string => createHash('sha256').update(text).digest('hex').slice(0, 16)

export function bundledTexts(root: string): { docPages: BundledText; changelog: BundledText; hostWeights: BundledText; vulcanAddon: BundledText; vulcanAddonDigest: string } {
  const docPages = JSON.stringify(bundledDocPages())
  const changelog = buildMercuryChangelog(root)
  const hostWeights = readFileSync(join(root, 'assets', 'host', 'weights.json'), 'utf8')
  const vulcanAddon = JSON.stringify(VULCAN_ADDON_FILES)
  return {
    docPages: { name: `mercury-docs-${digestOf(docPages)}.json`, text: docPages },
    changelog: { name: `changelog-${digestOf(changelog)}.md`, text: changelog },
    hostWeights: { name: `host-weights-${digestOf(hostWeights)}.json`, text: hostWeights },
    vulcanAddon: { name: `vulcan-addon-${digestOf(vulcanAddon)}.json`, text: vulcanAddon },
    vulcanAddonDigest: VULCAN_ADDON_DIGEST,
  }
}

function writeBundledAsset(output: string, { name, text }: BundledText) {
  const packed = zstdCompressSync(Buffer.from(text), { params: { [constants.ZSTD_c_compressionLevel]: 19, [constants.ZSTD_c_checksumFlag]: 1 } })
  const file = bundledAssetFile(output, name)
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(file, packed)
  return { name: relative(output, file).split(sep).join('/'), bytes: packed.length, sha256: createHash('sha256').update(packed).digest('hex') }
}

export function vendorBundledAssets(output: string, texts: readonly BundledText[]) {
  const dir = join(output, 'vendor', 'bundled-assets')
  rmSync(dir, { recursive: true, force: true })
  const extensions = Object.entries(bundledMetadata).map(([name, { digest }]) => {
    const text = JSON.stringify(shippedFilesOf(name))
    if (digestOf(text) !== digest) throw new Error(`The files of the bundled extension ${name} differ from src/integrations/extensions/bundled/content.generated.ts; run bun scripts/extensions/gen-bundled.ts`)
    return { name: `extensions/${name}-${digest}.json`, text }
  })
  let rawBytes = 0
  const files = [...extensions, ...texts].map(asset => {
    rawBytes += Buffer.byteLength(asset.text)
    return writeBundledAsset(output, asset)
  })
  return { dir, files, rawBytes, packedBytes: files.reduce((sum, file) => sum + file.bytes, 0) }
}
