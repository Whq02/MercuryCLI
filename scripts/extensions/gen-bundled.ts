import { createHash } from 'node:crypto'
import { existsSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { join, relative, resolve } from 'node:path'
import { executableBit, indexedExecutables, registerOnlyRequested } from '../lib/generated-assets-map.mjs'
import { bundledManifestOf, canonicalJson } from '../../src/integrations/extensions/manifest.js'
import { payloadFromSource, type BundledPayload } from '../../src/integrations/extensions/bundled/payload.js'
import { bootstrapManifest } from '../../src/integrations/extensions/bundled/shared/bootstrap.mjs'

const ROW = {
  assets: 'src/integrations/extensions/bundled/content.generated.ts',
  generator: 'bun scripts/extensions/gen-bundled.ts',
  check: 'bun scripts/extensions/gen-bundled.ts --check',
  sources: 'src/integrations/extensions/bundled/*/mercury-extension.json src/integrations/extensions/bundled/*/server/** src/integrations/extensions/bundled/shared/**',
  build: true,
}
if (registerOnlyRequested(ROW)) process.exit(0)
const rootFlag = process.argv.indexOf('--root')
const root = rootFlag === -1 ? resolve(import.meta.dir, '../../src/integrations/extensions/bundled') : resolve(process.argv[rootFlag + 1]!)
const target = join(root, 'content.generated.ts')
const METADATA = 'export const bundledMetadata: Record<string, { digest: string; contentHash: string; contributionsHash: string; manifest: BundledManifest; bootstrap?: McpBootstrapManifest; executables?: string[] }> = '
const current = existsSync(target) ? readFileSync(target, 'utf8') : null
function committedExecutables(): Set<string> {
  const out = new Set<string>()
  const at = current === null ? -1 : current.indexOf(METADATA)
  if (current === null || at === -1) return out
  let recorded: Record<string, { executables?: string[] }>
  try {
    recorded = JSON.parse(current.slice(at + METADATA.length))
  } catch {
    return out
  }
  for (const [name, { executables }] of Object.entries(recorded)) {
    for (const path of executables ?? []) out.add(path.startsWith('shared/') ? path : `${name}/${path}`)
  }
  return out
}
const indexed: Map<string, boolean> = indexedExecutables(root)
const committed = committedExecutables()
function executable(file: string): boolean {
  const tracked = relative(root, file).replaceAll('\\', '/')
  return executableBit({ indexed: indexed.get(tracked), onDisk: (statSync(file).mode & 0o111) !== 0, committed: committed.has(tracked) })
}
const payloads: Record<string, Record<string, BundledPayload>> = {}
for (const name of ['filmcraft', 'photocraft', 'lightcraft']) {
  if (!existsSync(join(root, name, 'mercury-extension.json'))) continue
  const lock = JSON.parse(readFileSync(join(root, name, 'server', `${name}.lock.json`), 'utf8'))
  const manifestVersion = JSON.parse(readFileSync(join(root, name, 'mercury-extension.json'), 'utf8')).version
  if (manifestVersion !== lock.version) throw new Error(`${name}: mercury-extension.json says ${manifestVersion} but ${name}.lock.json pins ${lock.version}; the bundled row shows the pinned app release, so the two must agree`)
  const bootstrap = bootstrapManifest({ id: name, title: name[0]!.toUpperCase() + name.slice(1).replace('craft', 'Craft'), version: lock.version })
  payloads[name] = payloadFromSource(root, name, bootstrap, executable)
}
payloads['mercury-media'] = payloadFromSource(root, 'mercury-media', undefined, executable)
if (existsSync(join(root, 'paraphrase', 'mercury-extension.json'))) {
  payloads['paraphrase'] = payloadFromSource(root, 'paraphrase', undefined, executable)
}
payloads['computerpilot'] = payloadFromSource(root, 'computerpilot', undefined, executable)
const metadata = Object.fromEntries(Object.entries(payloads).map(([name, files]) => {
  const manifest = JSON.parse(files['mercury-extension.json'] as string)
  bundledManifestOf(name, manifest)
  const digests: Record<string, string> = {}
  const tree = createHash('sha256')
  for (const path of Object.keys(files).sort()) {
    const value = files[path]!
    const bytes = typeof value === 'string' ? Buffer.from(value) : Buffer.from(value.base64, 'base64')
    tree.update(path).update('\0').update(bytes).update('\0')
    if (path !== 'mercury-extension.json') digests[path] = createHash('sha256').update(bytes).digest('hex')
  }
  const executables = Object.entries(files).flatMap(([path, value]) => (typeof value !== 'string' && value.executable ? [path] : []))
  return [name, {
    digest: createHash('sha256').update(JSON.stringify(files)).digest('hex').slice(0, 16),
    contentHash: `sha256:${tree.digest('hex')}`,
    contributionsHash: `sha256:${createHash('sha256').update(canonicalJson({ contributes: manifest.contributes ?? {}, needs: manifest.needs ?? {}, files: digests })).digest('hex')}`,
    manifest,
    ...(files['server/bootstrap.json'] ? { bootstrap: JSON.parse(files['server/bootstrap.json'] as string) } : {}),
    ...(executables.length > 0 ? { executables } : {}),
  }]
}))
const content = 'import type { BundledManifest } from "../manifest.js"\nimport type { McpBootstrapManifest } from "../../mcp-shapes/mcpServerRecords.js"\n\n' + METADATA + JSON.stringify(metadata, null, 2) + '\n'
if (process.argv.includes('--check')) {
  if (current !== content) throw new Error('Bundled extensions changed; run bun scripts/extensions/gen-bundled.ts')
} else writeFileSync(target, content)
console.log(`Bundled extension payloads: ${Object.keys(payloads).join(', ')}`)
