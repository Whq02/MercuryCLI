import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { basename, join, resolve } from 'node:path'
import { unzipSync } from 'fflate'
import lock from '../../vendor/rope.lock.json'

const cache = resolve(import.meta.dir, '../../vendor/rope')
const artifacts = [...lock.wheels, lock.gpl]

function verified(artifact: typeof lock.gpl, bytes: Uint8Array): Uint8Array {
  if (createHash('sha256').update(bytes).digest('hex') !== artifact.sha256) throw new Error(`SHA-256 mismatch for ${artifact.file}`)
  return bytes
}

export function copyRopePack(out: string) {
  const destination = join(out, 'vendor', 'rope')
  rmSync(destination, { recursive: true, force: true })
  if (!existsSync(cache)) return undefined
  const licences = join(destination, 'licences')
  mkdirSync(licences, { recursive: true })
  for (const wheel of lock.wheels) {
    const bytes = verified(wheel, readFileSync(join(cache, wheel.file)))
    writeFileSync(join(destination, wheel.file), bytes)
    const texts = unzipSync(bytes, { filter: entry => wheel.licenses.includes(entry.name) })
    for (const file of wheel.licenses) {
      if (!texts[file]?.length) throw new Error(`${wheel.name} did not provide ${file}`)
      writeFileSync(join(licences, `${wheel.name}-${basename(file)}`), texts[file]!)
    }
  }
  writeFileSync(join(licences, lock.gpl.file), verified(lock.gpl, readFileSync(join(cache, lock.gpl.file))))
  writeFileSync(join(destination, 'NOTICE.txt'), `Python refactoring uses Rope ${lock.version} under LGPL-3.0-or-later. See licences/rope-COPYING and licences/GPL-3.0.txt. The separate wheels contain unmodified Python source. To use your own compatible Rope installation, remove this optional pack.\n`)
  const wheels = lock.wheels.map(wheel => wheel.file)
  writeFileSync(join(destination, 'wheels.json'), JSON.stringify(wheels))
  return { vendored: true, version: lock.version, path: 'vendor/rope', wheels }
}

if (import.meta.main) {
  if (existsSync(cache)) {
    for (const artifact of artifacts) verified(artifact, readFileSync(join(cache, artifact.file)))
  } else {
    const temp = mkdtempSync(`${cache}-`)
    try {
      for (const artifact of artifacts) {
        const response = await fetch(artifact.url)
        if (!response.ok) throw new Error(`Cannot fetch ${artifact.file}: HTTP ${response.status}`)
        writeFileSync(join(temp, artifact.file), verified(artifact, new Uint8Array(await response.arrayBuffer())))
      }
      renameSync(temp, cache)
    } finally {
      rmSync(temp, { recursive: true, force: true })
    }
  }
  console.log(`Rope ${lock.version}: ${lock.wheels.length} wheels and licence verified`)
}
