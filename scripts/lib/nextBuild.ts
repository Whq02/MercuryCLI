import { constants, copyFileSync, mkdirSync, readdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'

export function nextBuild(root: string, dist: string): string {
  const next = join(root, 'next')
  mkdirSync(next)
  for (const name of readdirSync(dirname(dist))) {
    if (name === 'vendor') symlinkSync(join(dirname(dist), name), join(next, name), 'junction')
    else copyFileSync(join(dirname(dist), name), join(next, name), constants.COPYFILE_FICLONE)
  }
  const manifest = JSON.parse(readFileSync(join(next, 'manifest.json'), 'utf8')) as { buildTree: string }
  writeFileSync(join(next, 'manifest.json'), JSON.stringify({ ...manifest, buildTree: `b2b2b2b2b2b2${manifest.buildTree.slice(12)}` }))
  return join(next, basename(dist))
}
