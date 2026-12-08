import { join } from 'node:path'
import { getMercuryHome } from '../environment/envUtils.js'
import { readVendorPackHeader, vendorPackKey } from './vendorPack.js'

export function unpackedVendorDir(name: string, packPath: string): string {
  return join(getMercuryHome(), 'store', 'unpacked', vendorPackKey(name, readVendorPackHeader(packPath)))
}
