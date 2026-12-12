import { dlopen, FFIType, ptr, type Pointer } from 'bun:ffi'

const { u32, i32, u64, ptr: pointer } = FFIType

const kernel32 = dlopen('kernel32.dll', {
  OpenJobObjectW: { args: [u32, i32, pointer], returns: u64 },
  CreateJobObjectW: { args: [pointer, pointer], returns: u64 },
  AssignProcessToJobObject: { args: [u64, u64], returns: i32 },
  CreateEventW: { args: [pointer, i32, i32, pointer], returns: u64 },
  CreateFileW: { args: [pointer, u32, u32, pointer, u32, u32, u64], returns: u64 },
  CreateProcessW: { args: [pointer, pointer, pointer, pointer, i32, u32, pointer, pointer, pointer, pointer], returns: i32 },
  ResumeThread: { args: [u64], returns: u32 },
  TerminateProcess: { args: [u64, u32], returns: i32 },
  WaitForSingleObject: { args: [u64, u32], returns: u32 },
  GetExitCodeProcess: { args: [u64, pointer], returns: i32 },
  GetCurrentProcessId: { args: [], returns: u32 },
  GetCurrentProcess: { args: [], returns: u64 },
  OpenProcess: { args: [u32, i32, u32], returns: u64 },
  DuplicateHandle: { args: [u64, u64, u64, pointer, u32, i32, u32], returns: i32 },
  CloseHandle: { args: [u64], returns: i32 },
  GetLastError: { args: [], returns: u32 },
  GetShortPathNameW: { args: [pointer, pointer, u32], returns: u32 },
  ReadProcessMemory: { args: [u64, u64, pointer, u64, pointer], returns: i32 },
})
const advapi32 = dlopen('advapi32.dll', {
  ConvertStringSecurityDescriptorToSecurityDescriptorW: { args: [pointer, u32, pointer, pointer], returns: i32 },
})
const ntdll = dlopen('ntdll.dll', {
  NtQuerySystemInformation: { args: [u32, pointer, u32, pointer], returns: i32 },
  NtQueryInformationProcess: { args: [u64, u32, pointer, u32, pointer], returns: i32 },
})
const k = kernel32.symbols

export const JOB_OBJECT_ASSIGN_PROCESS = 0x1
export const JOB_OBJECT_TERMINATE = 0x8
export const JOB_OBJECT_SET_ATTRIBUTES = 0x10
const JOB_OBJECT_QUERY = 0x4
const SYNCHRONIZE = 0x100000
const PROCESS_DUP_HANDLE = 0x40
const PROCESS_VM_READ = 0x10
const PROCESS_QUERY_INFORMATION = 0x400
const PROCESS_BASIC_INFORMATION = 0
const PEB_PROCESS_PARAMETERS = 0x20n
const PARAMETERS_ENVIRONMENT = 0x80n
const PARAMETERS_ENVIRONMENT_SIZE = 0x3f0n
const ERROR_ACCESS_DENIED = 5
const CREATE_SUSPENDED = 0x4
const CREATE_UNICODE_ENVIRONMENT = 0x400
const CREATE_NO_WINDOW = 0x08000000
const CREATE_BREAKAWAY_FROM_JOB = 0x01000000
const STARTF_USESTDHANDLES = 0x100
const GENERIC_WRITE = 0x40000000
const CREATE_ALWAYS = 2
const SYSTEM_EXTENDED_HANDLE_INFORMATION = 64
const STATUS_INFO_LENGTH_MISMATCH = 0xc0000004 | 0

const wide = (text: string): Buffer => Buffer.from(`${text}\0`, 'utf16le')
const local = (name: string): Buffer => wide(`Local\\${name}`)
const at = (buffer: Buffer): Pointer => ptr(buffer)

export type Handle = bigint

export function close(handle: Handle): void {
  if (handle !== 0n) k.CloseHandle(handle)
}

export function environmentOf(pid: number): { variables: string[] } | { unread: string } {
  const process = k.OpenProcess(PROCESS_QUERY_INFORMATION | PROCESS_VM_READ, 0, pid)
  if (process === 0n) return { unread: `process ${pid} did not open for reading (error ${k.GetLastError()})` }
  try {
    const read = (address: bigint, length: number): Buffer | null => {
      const out = Buffer.alloc(length)
      return k.ReadProcessMemory(process, address, at(out), BigInt(length), null) === 0 ? null : out
    }
    const basic = Buffer.alloc(48)
    const status = ntdll.symbols.NtQueryInformationProcess(process, PROCESS_BASIC_INFORMATION, at(basic), basic.length, null)
    if (status !== 0) return { unread: `NtQueryInformationProcess answered ${status >>> 0} for process ${pid}` }
    const parameters = read(basic.readBigUInt64LE(8) + PEB_PROCESS_PARAMETERS, 8)?.readBigUInt64LE(0)
    const environment = parameters === undefined ? undefined : read(parameters + PARAMETERS_ENVIRONMENT, 8)?.readBigUInt64LE(0)
    const size = parameters === undefined ? undefined : read(parameters + PARAMETERS_ENVIRONMENT_SIZE, 8)?.readBigUInt64LE(0)
    const block = environment === undefined || size === undefined ? null : read(environment, Number(size))
    if (block === null) return { unread: `the environment of process ${pid} could not be read (error ${k.GetLastError()})` }
    return { variables: block.toString('utf16le').split('\0').filter(variable => variable !== '') }
  } finally {
    close(process)
  }
}

export function shortPath(path: string): string {
  const out = Buffer.alloc(2 * 1024)
  const length = k.GetShortPathNameW(at(wide(path)), at(out), 1024)
  return length === 0 || length >= 1024 ? path : out.toString('utf16le', 0, length * 2)
}

export function openJobFor(name: string, access: number): { opened: boolean; error: number } {
  const job = k.OpenJobObjectW(access, 0, at(local(name)))
  const error = job === 0n ? k.GetLastError() : 0
  close(job)
  return { opened: job !== 0n, error }
}

export const accessDenied = (error: number): boolean => error === ERROR_ACCESS_DENIED

function descriptor(sddl: string): Pointer {
  const out = Buffer.alloc(8)
  if (advapi32.symbols.ConvertStringSecurityDescriptorToSecurityDescriptorW(at(wide(sddl)), 1, at(out), null) === 0) throw new Error(`the security descriptor ${sddl} was not made (error ${k.GetLastError()})`)
  return Number(out.readBigUInt64LE(0)) as Pointer
}

function attributes(sddl: string | null, inherit: boolean): Buffer {
  const made = Buffer.alloc(24)
  made.writeUInt32LE(24, 0)
  if (sddl !== null) made.writeBigUInt64LE(BigInt(descriptor(sddl)), 8)
  made.writeInt32LE(inherit ? 1 : 0, 16)
  return made
}

export function makeJob(name: string, sddl: string): Handle {
  const job = k.CreateJobObjectW(at(attributes(sddl, false)), at(local(name)))
  if (job === 0n) throw new Error(`the job ${name} was not made (error ${k.GetLastError()})`)
  return job
}

export function plantName(name: string): Handle {
  const event = k.CreateEventW(null, 1, 0, at(local(name)))
  if (event === 0n) throw new Error(`the name ${name.slice(0, 40)}… was not planted (error ${k.GetLastError()})`)
  return event
}

type Held = { value: bigint; access: number }
type HandleRow = { object: bigint; pid: bigint; value: bigint; access: number; type: number }

function systemHandles(): { count: number; entry: (index: number) => HandleRow } | { unread: string } {
  let size = 1 << 22
  let table = Buffer.alloc(size)
  const needed = Buffer.alloc(4)
  for (let status = ntdll.symbols.NtQuerySystemInformation(SYSTEM_EXTENDED_HANDLE_INFORMATION, at(table), size, at(needed)); status !== 0; status = ntdll.symbols.NtQuerySystemInformation(SYSTEM_EXTENDED_HANDLE_INFORMATION, at(table), size, at(needed))) {
    if (status !== STATUS_INFO_LENGTH_MISMATCH) return { unread: `NtQuerySystemInformation answered ${(status >>> 0).toString(16)}` }
    size = Math.max(size * 2, needed.readUInt32LE(0) + (1 << 16))
    table = Buffer.alloc(size)
  }
  return {
    count: Number(table.readBigUInt64LE(0)),
    entry: index => {
      const base = 16 + index * 40
      return { object: table.readBigUInt64LE(base), pid: table.readBigUInt64LE(base + 8), value: table.readBigUInt64LE(base + 16), access: table.readUInt32LE(base + 24), type: table.readUInt16LE(base + 30) }
    },
  }
}

export function jobHandlesOf(pid: number): { jobs: number; all: number } | { unread: string } {
  const mine = k.CreateJobObjectW(null, null)
  if (mine === 0n) return { unread: `no job was made to learn which handles are jobs (error ${k.GetLastError()})` }
  try {
    const table = systemHandles()
    if ('unread' in table) return table
    const own = BigInt(k.GetCurrentProcessId())
    let job = -1
    for (let index = 0; index < table.count && job < 0; index++) {
      const row = table.entry(index)
      if (row.pid === own && row.value === mine) job = row.type
    }
    if (job < 0) return { unread: 'the system did not show the type of a job' }
    let jobs = 0
    let all = 0
    for (let index = 0; index < table.count; index++) {
      const row = table.entry(index)
      if (row.pid !== BigInt(pid)) continue
      all++
      if (row.type === job) jobs++
    }
    return { jobs, all }
  } finally {
    close(mine)
  }
}

function handlesTo(name: string, pid: number): { held: Held[] } | { unread: string } {
  const mine = k.OpenJobObjectW(JOB_OBJECT_QUERY | SYNCHRONIZE, 0, at(local(name)))
  if (mine === 0n) return { unread: `the job ${name} did not open (error ${k.GetLastError()})` }
  try {
    const table = systemHandles()
    if ('unread' in table) return table
    const { count, entry } = table
    const own = BigInt(k.GetCurrentProcessId())
    let object = 0n
    for (let index = 0; index < count && object === 0n; index++) {
      const row = entry(index)
      if (row.pid === own && row.value === mine) object = row.object
    }
    if (object === 0n) return { unread: 'the system did not show where the job lives' }
    const held: Held[] = []
    for (let index = 0; index < count; index++) {
      const row = entry(index)
      if (row.pid === BigInt(pid) && row.object === object) held.push({ value: row.value, access: row.access })
    }
    return { held }
  } finally {
    close(mine)
  }
}

export function handleRightsTo(name: string, pid: number): { rights: number[] } | { unread: string } {
  const found = handlesTo(name, pid)
  return 'unread' in found ? found : { rights: found.held.map(one => one.access) }
}

export function copyJobHandle(name: string, pid: number, access: number): { copied: boolean; error: number } | { unread: string } {
  const found = handlesTo(name, pid)
  if ('unread' in found) return found
  const source = k.OpenProcess(PROCESS_DUP_HANDLE, 0, pid)
  if (source === 0n) return { unread: `process ${pid} did not open for copying its handles (error ${k.GetLastError()})` }
  try {
    let error = 0
    for (const one of found.held) {
      const out = Buffer.alloc(8)
      if (k.DuplicateHandle(source, one.value, k.GetCurrentProcess(), at(out), access, 0, 0) !== 0) {
        close(out.readBigUInt64LE(0))
        return { copied: true, error: 0 }
      }
      error = k.GetLastError()
    }
    return { copied: false, error }
  } finally {
    close(source)
  }
}

export function breakawayError(): number {
  const startup = Buffer.alloc(104)
  startup.writeUInt32LE(104, 0)
  const info = Buffer.alloc(24)
  const made = k.CreateProcessW(null, at(wide('cmd.exe /d /c exit 0')), null, null, 0, CREATE_BREAKAWAY_FROM_JOB | CREATE_NO_WINDOW, null, null, at(startup), at(info))
  if (made === 0) return k.GetLastError()
  const process = info.readBigUInt64LE(0)
  k.WaitForSingleObject(process, 10_000)
  close(process)
  close(info.readBigUInt64LE(8))
  return 0
}

export type Suspended = { pid: number; process: Handle; thread: Handle }

export function startSuspended(commandLine: string, env: Record<string, string>, cwd: string, outFile: string): Suspended {
  const out = k.CreateFileW(at(wide(outFile)), GENERIC_WRITE, 3, at(attributes(null, true)), CREATE_ALWAYS, 0, 0n)
  if (out === 0n || out === 0xffffffffffffffffn) throw new Error(`${outFile} did not open (error ${k.GetLastError()})`)
  const startup = Buffer.alloc(104)
  startup.writeUInt32LE(104, 0)
  startup.writeUInt32LE(STARTF_USESTDHANDLES, 60)
  startup.writeBigUInt64LE(out, 88)
  startup.writeBigUInt64LE(out, 96)
  const block = wide(`${Object.entries(env).map(([name, value]) => `${name}=${value}`).sort().join('\0')}\0`)
  const info = Buffer.alloc(24)
  const made = k.CreateProcessW(null, at(wide(commandLine)), null, null, 1, CREATE_SUSPENDED | CREATE_UNICODE_ENVIRONMENT | CREATE_NO_WINDOW, at(block), at(wide(cwd)), at(startup), at(info))
  const error = k.GetLastError()
  close(out)
  if (made === 0) throw new Error(`${commandLine} did not start (error ${error})`)
  return { pid: info.readUInt32LE(16), process: info.readBigUInt64LE(0), thread: info.readBigUInt64LE(8) }
}

export function assign(job: Handle, process: Handle): boolean {
  return k.AssignProcessToJobObject(job, process) !== 0
}

export function resumeAndWait(started: Suspended, ms: number): number | null {
  k.ResumeThread(started.thread)
  const waited = k.WaitForSingleObject(started.process, ms)
  const code = Buffer.alloc(4)
  if (waited !== 0) k.TerminateProcess(started.process, 1)
  const read = k.GetExitCodeProcess(started.process, at(code)) !== 0
  close(started.thread)
  close(started.process)
  return waited === 0 && read ? code.readUInt32LE(0) : null
}
