import { existsSync, readdirSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { getMercuryHome } from '../environment/envUtils.js'
import { passedOver } from '../errors/passedOver.js'
import { pidAlive } from '../processes/pidAlive.js'
import { readVendorPackHeader, vendorPackFile, vendorPackKey } from './vendorPack.js'

const unpackedVendorStore = (): string => join(getMercuryHome(), 'store', 'unpacked')

export function unpackedVendorDir(name: string, packPath: string): string {
  return join(unpackedVendorStore(), vendorPackKey(name, readVendorPackHeader(packPath)))
}

function shippedPackKeys(payloadDir: string): string[] {
  let names: string[]
  try {
    names = readdirSync(join(payloadDir, 'vendor'))
  } catch (error) {
    passedOver(error)
    return []
  }
  return names.flatMap(name => {
    const pack = join(payloadDir, 'vendor', name, vendorPackFile(name))
    if (!existsSync(pack)) return []
    try {
      return [vendorPackKey(name, readVendorPackHeader(pack))]
    } catch (error) {
      passedOver(error)
      return []
    }
  })
}

export function keepOnlyUnpackedVendors(payloadDirs: readonly string[]): void {
  const keep = new Set(payloadDirs.flatMap(shippedPackKeys))
  let entries: string[]
  try {
    entries = readdirSync(unpackedVendorStore())
  } catch (error) {
    passedOver(error)
    return
  }
  for (const entry of entries) {
    const stager = /\.stage-(\d+)-[0-9a-f]{8}$/.exec(entry)?.[1]
    if (keep.has(entry) || (stager !== undefined && pidAlive(Number(stager)))) continue
    try {
      rmSync(join(unpackedVendorStore(), entry), { recursive: true, force: true })
    } catch (error) {
      passedOver(error)
    }
  }
}
