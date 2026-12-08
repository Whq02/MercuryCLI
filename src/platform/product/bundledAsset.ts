import { existsSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { zstdDecompressSync } from 'node:zlib'

export function bundledAssetFile(bundleDir: string, name: string): string {
  return join(bundleDir, 'vendor', 'bundled-assets', `${name}.zst`)
}

export function readBundledAsset(name: string): string | null {
  const self = fileURLToPath(import.meta.url)
  if (self.endsWith('.ts')) return null
  const file = bundledAssetFile(dirname(self), name)
  if (!existsSync(file)) throw new Error(`${file} is missing: this Mercury install is incomplete; reinstall Mercury`)
  return zstdDecompressSync(readFileSync(file)).toString('utf8')
}
