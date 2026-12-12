import { writeFileSync } from 'node:fs'
import { join } from 'node:path'

export type FixtureDnsTable = Record<string, Array<{ address: string; family: number }> | 'fault'>

export function writeFixtureDns(table: FixtureDnsTable, scratch: string): string {
  const resolver = join(scratch, 'fixture-dns.mjs')
  writeFileSync(
    resolver,
    `import dns from 'node:dns'
import { syncBuiltinESMExports } from 'node:module'
const table = ${JSON.stringify(table)}
const answer = host => {
  const entry = table[host]
  if (entry === 'fault') throw Object.assign(new Error('fixture DNS fault'), { code: 'ENOTFOUND' })
  return entry
}
const callbackLookup = dns.lookup
dns.lookup = (host, options, callback) => {
  const done = typeof options === 'function' ? options : callback
  const all = typeof options === 'object' && options !== null && options.all === true
  let entry
  try { entry = answer(host) } catch (error) { return process.nextTick(() => done(error)) }
  if (entry === undefined) return callbackLookup(host, options, callback)
  if (all) return process.nextTick(() => done(null, entry))
  if (entry.length === 0) return process.nextTick(() => done(Object.assign(new Error('no address'), { code: 'ENOTFOUND' })))
  process.nextTick(() => done(null, entry[0].address, entry[0].family))
}
const promiseLookup = dns.promises.lookup
dns.promises.lookup = async (host, options) => {
  const entry = answer(host)
  if (entry === undefined) return promiseLookup(host, options)
  if (options && options.all) return entry
  if (entry.length === 0) throw Object.assign(new Error('no address'), { code: 'ENOTFOUND' })
  return entry[0]
}
syncBuiltinESMExports()
`,
  )
  return resolver
}
