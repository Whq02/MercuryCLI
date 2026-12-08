import { createRequire } from 'node:module'
import { join } from 'node:path'
import { ensureUnpackedVendorPack } from '../../src/platform/archive/vendorPack.ts'

const [packPath, target, entry] = process.argv.splice(2, 3)
if (packPath === undefined || target === undefined || entry === undefined) throw new Error('usage: launch.cjs <pack> <unpacked folder> <entry> [server arguments]')
createRequire(__filename)(join(ensureUnpackedVendorPack(packPath, target), entry))
