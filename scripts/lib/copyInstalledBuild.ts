import { constants, copyFileSync, cpSync, existsSync, linkSync, mkdirSync, readdirSync, readFileSync, realpathSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

function stageVendor(source: string, target: string): void {
  if (statSync(source).isDirectory()) {
    mkdirSync(target, { recursive: true })
    for (const name of readdirSync(source)) stageVendor(join(source, name), join(target, name))
  } else {
    try {
      linkSync(realpathSync(source), target)
    } catch {
      copyFileSync(source, target, constants.COPYFILE_EXCL | constants.COPYFILE_FICLONE)
    }
  }
}

export function copyInstalledBuild(source: string, target: string, buildTree: string, buildTime?: string): string {
  mkdirSync(target, { recursive: true })
  for (const name of readdirSync(source)) {
    const from = join(source, name)
    const to = join(target, name)
    if (name === 'vendor') stageVendor(from, to)
    else cpSync(from, to, { recursive: true, dereference: true, mode: constants.COPYFILE_FICLONE })
  }
  const manifest = join(target, 'manifest.json')
  const original = JSON.parse(readFileSync(manifest, 'utf8'))
  writeFileSync(manifest, JSON.stringify({ ...original, buildTree, ...(buildTime !== undefined ? { buildTime } : {}) }, null, 2))
  const stamp = join(target, '.build-tree')
  if (existsSync(stamp)) writeFileSync(stamp, `${buildTree}\n`)
  return target
}
