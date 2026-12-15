import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { join, relative, resolve } from 'node:path'
import { bundledManifestOf, canonicalJson } from '../../src/integrations/extensions/manifest.js'
import { payloadFromSource, type BundledPayload } from '../../src/integrations/extensions/bundled/payload.js'
import { bootstrapManifest } from '../../src/integrations/extensions/bundled/shared/bootstrap.mjs'

const root = resolve(import.meta.dirname, '../../src/integrations/extensions/bundled')
const target = join(root, 'content.generated.ts')
const METADATA = 'export const bundledMetadata: Record<string, { digest: string; contentHash: string; contributionsHash: string; manifest: BundledManifest; bootstrap?: McpBootstrapManifest; executables?: string[] }> = '
const indexed = new Map<string, boolean>()
for (const row of execFileSync('git', ['ls-files', '-s', '-z'], { cwd: root, encoding: 'utf8' }).split('\0')) {
  const tab = row.indexOf('\t')
  if (tab !== -1) indexed.set(row.slice(tab + 1), (Number.parseInt(row, 8) & 0o111) !== 0)
}
function executable(file: string): boolean {
  return indexed.get(relative(root, file).replaceAll('\\', '/')) ?? (statSync(file).mode & 0o111) !== 0
}
const payloads: Record<string, Record<string, BundledPayload>> = {}
for (const name of ['filmcraft', 'photocraft', 'lightcraft']) {
  if (!existsSync(join(root, name, 'mercury-extension.json'))) continue
  const lock = JSON.parse(readFileSync(join(root, name, 'server', `${name}.lock.json`), 'utf8'))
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
writeFileSync(target, content)
console.log(`Bundled extension payloads: ${Object.keys(payloads).join(', ')}`)
