import { dlopen, FFIType, ptr } from 'bun:ffi'
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const GENERIC_WRITE = 0x40000000
const CREATE_ALWAYS = 2
const FILE_FLAG_OPEN_REPARSE_POINT = 0x00200000
const FILE_FLAG_BACKUP_SEMANTICS = 0x02000000
const FSCTL_SET_REPARSE_POINT = 0x000900a4
const IO_REPARSE_TAG_APPEXECLINK = 0x8000001b

export function executionAlias(at: string, target: string): void {
  const { u32, i32, u64, ptr: pointer } = FFIType
  const { symbols: k } = dlopen('kernel32.dll', {
    CreateFileW: { args: [pointer, u32, u32, pointer, u32, u32, u64], returns: u64 },
    DeviceIoControl: { args: [u64, u32, pointer, u32, pointer, u32, pointer, pointer], returns: i32 },
    CloseHandle: { args: [u64], returns: i32 },
    GetLastError: { args: [], returns: u32 },
  })
  const family = 'Mercury.Proof.StandIn_0000000000000'
  const strings = Buffer.from(`${family}\0${family}!App\0${target}\0`, 'utf16le')
  const reparse = Buffer.alloc(12 + strings.length)
  reparse.writeUInt32LE(IO_REPARSE_TAG_APPEXECLINK, 0)
  reparse.writeUInt16LE(4 + strings.length, 4)
  reparse.writeUInt32LE(3, 8)
  strings.copy(reparse, 12)
  const handle = k.CreateFileW(ptr(Buffer.from(`${at}\0`, 'utf16le')), GENERIC_WRITE, 0, null, CREATE_ALWAYS, FILE_FLAG_OPEN_REPARSE_POINT | FILE_FLAG_BACKUP_SEMANTICS, 0n)
  if (handle === 0n || handle === 0xffffffffffffffffn) throw new Error(`${at} did not open (error ${k.GetLastError()})`)
  try {
    if (k.DeviceIoControl(handle, FSCTL_SET_REPARSE_POINT, ptr(reparse), reparse.length, null, 0, ptr(Buffer.alloc(4)), null) === 0) throw new Error(`${at} took no App Execution Alias (error ${k.GetLastError()})`)
  } finally {
    k.CloseHandle(handle)
  }
}

export type Spawned = { file: string; args: string[] }

export function spawnCensus(stage: string): { nodeOptions: string; spawned: () => Spawned[]; clear: () => void } {
  const census = join(stage, 'spawns.jsonl')
  const spawns = join(stage, 'spawns.cjs')
  writeFileSync(
    spawns,
    `'use strict'
const cp = require('node:child_process')
const { appendFileSync } = require('node:fs')
for (const name of ['spawn', 'execFile', 'spawnSync', 'execFileSync']) {
  const original = cp[name]
  cp[name] = function (file, ...rest) {
    appendFileSync(${JSON.stringify(census)}, JSON.stringify({ file: String(file), args: Array.isArray(rest[0]) ? rest[0].map(String) : [] }) + '\\n')
    return original.call(this, file, ...rest)
  }
}
require('node:module').syncBuiltinESMExports()
`,
  )
  return {
    nodeOptions: `--require="${spawns.replaceAll('\\', '/')}"`,
    spawned: () => existsSync(census) ? readFileSync(census, 'utf8').split('\n').filter(Boolean).map(line => JSON.parse(line) as Spawned) : [],
    clear: () => rmSync(census, { force: true }),
  }
}
