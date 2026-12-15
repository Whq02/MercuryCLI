#!/usr/bin/env node
import { createHash } from 'node:crypto'
import { readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { dirname, join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'

const repo = join(dirname(fileURLToPath(import.meta.url)), '..', '..')
const bridgeRoot = join(repo, 'assets', 'unity', 'bridge')
const outPath = join(repo, 'src', 'integrations', 'unity', 'bridgeFiles.generated.ts')
function walk(dir) {
  const out = []
  for (const name of readdirSync(dir)) {
    const p = join(dir, name)
    if (statSync(p).isDirectory()) out.push(...walk(p))
    else out.push(p)
  }
  return out
}

let files
try {
  files = walk(bridgeRoot)
    .map(p => {
      const path = relative(bridgeRoot, p).split('\\').join('/')
      return { path, content: readFileSync(p, 'utf8').replaceAll('\r\n', '\n') }
    })
    .sort((a, b) => (a.path < b.path ? -1 : 1))
} catch {
  console.error(`regen-bridge: no package sources at ${bridgeRoot}`)
  process.exit(1)
}
if (files.length === 0) {
  console.error('regen-bridge: package dir is empty — nothing to embed')
  process.exit(1)
}

const h = createHash('sha256')
for (const f of files) h.update(f.path).update('\0').update(f.content).update('\0')
const digest = h.digest('hex')

const generated = `export interface UnityBridgeFile {
  path: string
  content: string
}

export const UNITY_BRIDGE_DIGEST = '${digest}'

export const UNITY_BRIDGE_FILES: readonly UnityBridgeFile[] = ${JSON.stringify(files, null, 2)}
`

writeFileSync(outPath, generated)

console.log(`regen-bridge: wrote ${outPath} (${files.length} files, digest ${digest.slice(0, 12)}…)`)
