#!/usr/bin/env node
import { createHash } from 'node:crypto'
import { readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { dirname, join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'

const repo = join(dirname(fileURLToPath(import.meta.url)), '..', '..')
const addonRoot = join(repo, 'assets', 'vulcan', 'addon')
const outPath = join(repo, 'src', 'integrations', 'vulcan', 'addonFiles.generated.ts')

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
  files = walk(addonRoot)
    .map(p => ({ path: relative(addonRoot, p).split('\\').join('/'), content: readFileSync(p, 'utf8') }))
    .sort((a, b) => (a.path < b.path ? -1 : 1))
} catch {
  console.error(`regen-addon: no addon sources at ${addonRoot}`)
  process.exit(1)
}
if (files.length === 0) {
  console.error('regen-addon: addon dir is empty — nothing to embed')
  process.exit(1)
}

const h = createHash('sha256')
for (const f of files) h.update(f.path).update('\0').update(f.content).update('\0')
const digest = h.digest('hex')

const generated = `export interface VulcanAddonFile {
  path: string
  content: string
}

export const VULCAN_ADDON_DIGEST = '${digest}'

export const VULCAN_ADDON_FILES: readonly VulcanAddonFile[] = ${JSON.stringify(files, null, 2)}
`

writeFileSync(outPath, generated)

console.log(`regen-addon: wrote ${outPath} (${files.length} files, digest ${digest.slice(0, 12)}…)`)
