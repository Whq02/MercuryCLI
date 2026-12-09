import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { zstdDecompressSync } from 'node:zlib'
import { builtDist } from './builtProduct.ts'

type Payload = string | { base64: string; executable?: boolean }

export function shippedExtensionFiles(name: string): Record<string, Payload> {
  const assets = join(dirname(builtDist()), 'vendor', 'bundled-assets', 'extensions')
  const packed = readdirSync(assets).find(file => file.startsWith(`${name}-`) && file.endsWith('.json.zst'))
  if (packed === undefined) throw new Error(`the build carries no packed ${name} extension under ${assets}: run bun run build.ts`)
  return JSON.parse(Buffer.from(zstdDecompressSync(readFileSync(join(assets, packed)))).toString('utf8')) as Record<string, Payload>
}

export function shippedExtension(name: string, target: string): string {
  for (const [path, value] of Object.entries(shippedExtensionFiles(name))) {
    const at = join(target, path)
    mkdirSync(dirname(at), { recursive: true })
    writeFileSync(at, typeof value === 'string' ? value : Buffer.from(value.base64, 'base64'), { mode: typeof value !== 'string' && value.executable ? 0o755 : 0o644 })
  }
  return target
}
