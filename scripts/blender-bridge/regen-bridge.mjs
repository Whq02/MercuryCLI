#!/usr/bin/env node
import { createHash } from 'node:crypto'
import { readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { dirname, join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'

const repo = join(dirname(fileURLToPath(import.meta.url)), '..', '..')
const bridgeRoot = join(repo, 'assets', 'blender', 'bridge')
const driverPath = join(repo, 'assets', 'blender', 'headless', 'driver.py')
const outPath = join(repo, 'src', 'integrations', 'blender', 'bridgeFiles.generated.ts')

function walk(dir) {
  const out = []
  for (const name of readdirSync(dir)) {
    if (name === '__pycache__') continue
    const p = join(dir, name)
    if (statSync(p).isDirectory()) out.push(...walk(p))
    else if (!name.endsWith('.pyc')) out.push(p)
  }
  return out
}

let files
try {
  files = walk(bridgeRoot)
    .map(p => ({ path: relative(bridgeRoot, p).split('\\').join('/'), content: readFileSync(p, 'utf8') }))
    .sort((a, b) => (a.path < b.path ? -1 : 1))
} catch {
  console.error(`regen-bridge: no add-on sources at ${bridgeRoot}`)
  process.exit(1)
}
if (files.length === 0) {
  console.error('regen-bridge: add-on dir is empty — nothing to embed')
  process.exit(1)
}

const h = createHash('sha256')
for (const f of files) h.update(f.path).update('\0').update(f.content).update('\0')
const digest = h.digest('hex')

let driverSource
try {
  driverSource = readFileSync(driverPath, 'utf8')
} catch {
  console.error(`regen-bridge: missing headless driver at ${driverPath}`)
  process.exit(1)
}

const generated = `
export interface BlenderBridgeFile {
  path: string
  content: string
}

export const BLENDER_BRIDGE_DIGEST = '${digest}'

export const BLENDER_HEADLESS_DRIVER_SOURCE = ${JSON.stringify(driverSource)}

export const BLENDER_BRIDGE_FILES: readonly BlenderBridgeFile[] = ${JSON.stringify(files, null, 2)}
`

writeFileSync(outPath, generated)

console.log(`regen-bridge: wrote ${outPath} (${files.length} files, digest ${digest.slice(0, 12)}…)`)
