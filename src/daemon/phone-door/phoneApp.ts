import { brotliDecompressSync } from 'node:zlib'
import { sha256Hex } from '../../platform/primitives/hash.js'
import app from './phoneApp.json' with { type: 'json' }

const files: Readonly<Record<string, string>> = app.files
const opened = new Map<string, { path: string; bytes: Buffer; size: number; tag: string }>()

export function bundledPhoneFile(path: string) {
  const cached = opened.get(path)
  if (cached) return cached
  if (path !== '/LICENSES.txt' && !Object.hasOwn(files, path)) return null
  const bytes = path === '/LICENSES.txt' ? Buffer.from(app.notices) : brotliDecompressSync(Buffer.from(files[path]!, 'base64'))
  const file = { path, bytes, size: bytes.length, tag: '"' + sha256Hex(bytes) + '"' }
  opened.set(path, file)
  return file
}
