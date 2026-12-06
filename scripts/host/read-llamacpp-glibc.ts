#!/usr/bin/env bun
import { createHash } from 'node:crypto'
import { readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { gunzipSync } from 'node:zlib'

type PinnedFile = { name: string; url: string; bytes: number; sha256: string }
type PinnedAsset = PinnedFile & { runtime?: PinnedFile; glibc?: string }
export type GlibcRecord = { what: string; read: string; build: string; archives: Record<string, { sha256: string; elf: number; glibc: string }> }

const SHT_GNU_VERNEED = 0x6ffffffe

export function newestVersion(versions: readonly string[]): string | undefined {
  const order = (a: string, b: string): number => {
    const [left, right] = [a, b].map(version => version.split('.').map(Number)) as [number[], number[]]
    for (let at = 0; at < Math.max(left.length, right.length); at++) if ((left[at] ?? 0) !== (right[at] ?? 0)) return (left[at] ?? 0) - (right[at] ?? 0)
    return 0
  }
  return [...versions].sort(order).at(-1)
}

export function elfVersionNeeds(data: Buffer): string[] | undefined {
  if (data.length < 52 || data.readUInt32BE(0) !== 0x7f454c46) return undefined
  const wide = data[4] === 2
  const little = data[5] === 1
  const u16 = (at: number): number => (little ? data.readUInt16LE(at) : data.readUInt16BE(at))
  const u32 = (at: number): number => (little ? data.readUInt32LE(at) : data.readUInt32BE(at))
  const u64 = (at: number): number => Number(little ? data.readBigUInt64LE(at) : data.readBigUInt64BE(at))
  const table = wide ? u64(0x28) : u32(0x20)
  const [entry, count] = wide ? [u16(0x3a), u16(0x3c)] : [u16(0x2e), u16(0x30)]
  const section = (index: number): { type: number; offset: number; link: number; info: number } => {
    const at = table + index * entry
    return wide ? { type: u32(at + 4), offset: u64(at + 24), link: u32(at + 40), info: u32(at + 44) } : { type: u32(at + 4), offset: u32(at + 16), link: u32(at + 24), info: u32(at + 28) }
  }
  const names: string[] = []
  for (let index = 0; index < count; index++) {
    const needs = section(index)
    if (needs.type !== SHT_GNU_VERNEED) continue
    const strings = section(needs.link).offset
    let need = needs.offset
    for (let file = 0; file < needs.info; file++) {
      let aux = need + u32(need + 8)
      for (let version = 0; version < u16(need + 2); version++) {
        const from = strings + u32(aux + 8)
        names.push(data.toString('latin1', from, data.indexOf(0, from)))
        if (u32(aux + 12) === 0) break
        aux += u32(aux + 12)
      }
      if (u32(need + 12) === 0) break
      need += u32(need + 12)
    }
  }
  return names
}

export function archiveGlibc(archive: Buffer): { elf: number; glibc: string } {
  const tar = gunzipSync(archive)
  const versions: string[] = []
  let elf = 0
  for (let at = 0; at + 512 <= tar.length; ) {
    const size = parseInt(tar.toString('latin1', at + 124, at + 136).replace(/\0.*$/, '').trim() || '0', 8)
    const kind = tar[at + 156]
    const body = tar.subarray(at + 512, at + 512 + size)
    const names = kind === 0 || kind === 0x30 ? elfVersionNeeds(body) : undefined
    if (names !== undefined) {
      elf += 1
      versions.push(...names.flatMap(name => (/^GLIBC_\d+(\.\d+)+$/.test(name) ? [name.slice('GLIBC_'.length)] : [])))
    }
    at += 512 + Math.ceil(size / 512) * 512
  }
  const glibc = newestVersion(versions)
  if (glibc === undefined) throw new Error('the archive holds no ELF file that names a glibc version')
  return { elf, glibc }
}

export function linuxFiles(assets: Record<string, PinnedAsset>): { key: string; asset: PinnedAsset; files: PinnedFile[] }[] {
  return Object.entries(assets).filter(([key]) => key.startsWith('linux-')).map(([key, asset]) => ({ key, asset, files: asset.runtime === undefined ? [asset] : [asset, asset.runtime] }))
}

export function glibcProblems(assets: Record<string, PinnedAsset>, record: GlibcRecord, build: string): string[] {
  const problems: string[] = []
  if (record.build !== build) problems.push('identity.ts pins llama.cpp ' + build + ' but the glibc record is of ' + record.build)
  for (const [key, asset] of Object.entries(assets)) if (!key.startsWith('linux-') && asset.glibc !== undefined) problems.push("LLAMACPP_RELEASE_ASSETS['" + key + "'].glibc is " + asset.glibc + ' on a build that is not for Linux')
  for (const { key, asset, files } of linuxFiles(assets)) {
    const field = "LLAMACPP_RELEASE_ASSETS['" + key + "']"
    const read = files.map(file => ({ file, row: record.archives[file.name] }))
    for (const { file, row } of read) {
      if (row === undefined) problems.push(field + ' pins ' + file.name + ', which the glibc record does not hold')
      else if (row.sha256 !== file.sha256) problems.push(field + ' pins ' + file.name + ' at sha256 ' + file.sha256 + ' but its glibc was read from ' + row.sha256)
    }
    if (read.some(({ row }) => row === undefined)) continue
    const needs = newestVersion(read.map(({ row }) => row!.glibc))
    if (asset.glibc !== needs) problems.push(field + '.glibc is ' + (asset.glibc ?? 'not set') + ' but the files of ' + files.map(file => file.name).join(' and ') + ' need glibc ' + needs)
  }
  return problems
}

if (import.meta.main) {
  const root = resolve(import.meta.dir, '../..')
  const { LLAMACPP_RELEASE, LLAMACPP_RELEASE_ASSETS } = await import('../../src/models/local-engine/server/identity.ts')
  const from = process.argv.indexOf('--from') >= 0 ? process.argv[process.argv.indexOf('--from') + 1] : undefined
  const recordPath = 'scripts/host/fixtures/llama-' + LLAMACPP_RELEASE.build + '-glibc.json'
  const record: GlibcRecord = { what: "the newest glibc version that the ELF files of each pinned Linux archive name in .gnu.version_r, read by scripts/host/read-llamacpp-glibc.ts from the archive's own bytes after its size and sha256 were checked", read: new Date().toISOString().replace(/\.\d+Z$/, 'Z'), build: LLAMACPP_RELEASE.build, archives: {} }
  for (const file of linuxFiles(LLAMACPP_RELEASE_ASSETS).flatMap(row => row.files)) {
    const bytes = from !== undefined ? readFileSync(join(from, file.name)) : Buffer.from(await (await fetch(file.url)).arrayBuffer())
    const sha256 = createHash('sha256').update(bytes).digest('hex')
    if (bytes.length !== file.bytes || sha256 !== file.sha256) throw new Error(file.name + ' is ' + bytes.length + ' bytes with sha256 ' + sha256 + ', not the ' + file.bytes + ' bytes and ' + file.sha256 + ' that identity.ts pins')
    record.archives[file.name] = { sha256, ...archiveGlibc(bytes) }
    console.log(file.name + ' · ' + record.archives[file.name]!.elf + ' ELF files · glibc ' + record.archives[file.name]!.glibc)
  }
  writeFileSync(join(root, recordPath), JSON.stringify(record, null, 2) + '\n')
  const problems = glibcProblems(LLAMACPP_RELEASE_ASSETS, record, LLAMACPP_RELEASE.build)
  console.log(problems.length === 0 ? recordPath + ' written · every Linux row of identity.ts carries the glibc its files need' : recordPath + ' written · set in src/models/local-engine/server/identity.ts: ' + problems.join('; '))
  process.exit(problems.length === 0 ? 0 : 1)
}
