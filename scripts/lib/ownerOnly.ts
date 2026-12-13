import { execFileSync } from 'node:child_process'
import { accessSync, constants, statSync } from 'node:fs'
import { toNamespacedPath } from 'node:path'

export function fileProtection(folder: string): 'mode' | 'acl' | 'no-acls' {
  if (process.platform !== 'win32') return 'mode'
  const { dlopen, FFIType, ptr } = require('bun:ffi') as typeof import('bun:ffi')
  const { u32, i32, u64, ptr: pointer } = FFIType
  const kernel = dlopen('kernel32.dll', {
    CreateFileW: { args: [pointer, u32, u32, pointer, u32, u32, u64], returns: u64 },
    GetVolumeInformationByHandleW: { args: [u64, pointer, u32, pointer, pointer, pointer, pointer, u32], returns: i32 },
    CloseHandle: { args: [u64], returns: i32 },
    GetLastError: { args: [], returns: u32 },
  })
  const k = kernel.symbols
  const name = Buffer.from(`${toNamespacedPath(folder)}\0`, 'utf16le')
  const FILE_FLAG_BACKUP_SEMANTICS = 0x02000000
  const FILE_PERSISTENT_ACLS = 0x8
  try {
    const handle = k.CreateFileW(ptr(name), 0x80000000, 7, null, 3, FILE_FLAG_BACKUP_SEMANTICS, 0n)
    if (handle === 0xffffffffffffffffn) throw new Error(`Cannot open the scratch folder for its volume flags: ${k.GetLastError()}`)
    try {
      const flags = Buffer.alloc(4)
      if (!k.GetVolumeInformationByHandleW(handle, null, 0, null, null, ptr(flags), null, 0)) throw new Error(`Cannot read the scratch volume flags: ${k.GetLastError()}`)
      return (flags.readUInt32LE() & FILE_PERSISTENT_ACLS) !== 0 ? 'acl' : 'no-acls'
    } finally {
      k.CloseHandle(handle)
    }
  } finally {
    kernel.close()
  }
}

export function readWriteFile(path: string): boolean {
  accessSync(path, constants.R_OK | constants.W_OK)
  return statSync(path).isFile()
}

const WINDOWS_OWNER_ONLY = "$ErrorActionPreference='Stop';$me=[Security.Principal.WindowsIdentity]::GetCurrent().User.Value;$ok=@($me,'S-1-5-18','S-1-5-32-544');$shared=@((Get-Acl -LiteralPath $env:OWNER_ONLY_PATH).Access | Where-Object { $_.AccessControlType -eq 'Allow' } | ForEach-Object { $_.IdentityReference.Translate([Security.Principal.SecurityIdentifier]).Value } | Where-Object { $ok -notcontains $_ });if($shared.Count){'shared ' + ($shared -join ',')}else{'owner-only'}"

export function ownerOnlyFile(path: string, platform: string = process.platform): boolean {
  if (platform !== 'win32') return (statSync(path).mode & 0o777) === 0o600
  const { PSModulePath: _modules, ...env } = process.env
  const verdict = execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', WINDOWS_OWNER_ONLY], { encoding: 'utf8', env: { ...env, OWNER_ONLY_PATH: path }, windowsHide: true, timeout: 30_000 }).trim()
  return verdict === 'owner-only'
}
