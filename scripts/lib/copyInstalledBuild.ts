import { constants, cpSync, existsSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

export function copyInstalledBuild(source: string, target: string, buildTree: string, buildTime?: string): string {
  cpSync(realpathSync(source), target, { recursive: true, dereference: true, mode: constants.COPYFILE_FICLONE })
  const manifest = join(target, 'manifest.json')
  const original = JSON.parse(readFileSync(manifest, 'utf8'))
  writeFileSync(manifest, JSON.stringify({ ...original, buildTree, ...(buildTime !== undefined ? { buildTime } : {}) }, null, 2))
  const stamp = join(target, '.build-tree')
  if (existsSync(stamp)) writeFileSync(stamp, `${buildTree}\n`)
  return target
}
