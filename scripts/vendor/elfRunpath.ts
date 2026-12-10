const PT_LOAD = 1
const PT_DYNAMIC = 2
const PT_INTERP = 3
const PT_NOTE = 4
const PT_GNU_STACK = 0x6474e551
const PF_X = 1
const DT_NULL = 0
const DT_NEEDED = 1
const DT_STRTAB = 5
const DT_STRSZ = 10
const DT_RPATH = 15
const DT_RUNPATH = 29
const SHT_NULL = 0
const SHT_SYMTAB = 2
const SHT_STRTAB = 3
const SHT_NOBITS = 8
const SHT_DYNSYM = 11
const SHF_ALLOC = 2
const ET_DYN = 3
const EHDR_SIZE = 64
const PHDR_SIZE = 56
const SHDR_SIZE = 64
const DYN_SIZE = 16
const SYM_SIZE = 24
const E_SHOFF = 40
const STRINGS_ALIGNMENT = 16
const SMALLEST_ALIGNMENT: Readonly<Record<number, number>> = { 62: 0x1000, 183: 0x10000 }

interface Segment {
  at: number
  type: number
  flags: number
  offset: number
  vaddr: number
  filesz: number
  memsz: number
  align: number
}

interface Section {
  at: number
  type: number
  alloc: boolean
  addr: number
  offset: number
  size: number
  addralign: number
}

interface Layout {
  shoff: number
  segments: Segment[]
  loads: Segment[]
  sections: Section[]
  dynamic: Array<{ at: number; tag: number; value: number }>
  spareDynamicSlots: number
  stringsAddr: number
  stringsOffset: number
  stringsSize: number
  interpreter: string | null
  notes: Buffer[]
  needed: string[]
  runpath: string | null
  rpath: string | null
}

type Range = readonly [start: number, end: number]

function refuse(why: string): never {
  throw new Error(`the loader path cannot be set: ${why}`)
}

function word(bytes: Buffer, at: number): number {
  const value = bytes.readBigUInt64LE(at)
  if (value > BigInt(Number.MAX_SAFE_INTEGER)) refuse(`the 64-bit field at ${at} is too large to read`)
  return Number(value)
}

const setWord = (bytes: Buffer, at: number, value: number): void => {
  bytes.writeBigUInt64LE(BigInt(value), at)
}
const roundUp = (value: number, to: number): number => Math.ceil(value / to) * to
const powerOfTwo = (value: number): boolean => value > 0 && Number.isInteger(Math.log2(value))

function layoutOf(bytes: Buffer): Layout {
  if (bytes.length < EHDR_SIZE || bytes.readUInt32BE(0) !== 0x7f454c46 || bytes[4] !== 2 || bytes[5] !== 1) refuse('the file is not a 64-bit little-endian ELF program')
  if (bytes.readUInt16LE(16) !== ET_DYN) refuse('the program is not position-independent')
  const smallest = SMALLEST_ALIGNMENT[bytes.readUInt16LE(18)]
  if (smallest === undefined) refuse(`machine ${bytes.readUInt16LE(18)} is neither x86-64 nor aarch64`)
  const phoff = word(bytes, 32)
  const shoff = word(bytes, E_SHOFF)
  const phnum = bytes.readUInt16LE(56)
  const shnum = bytes.readUInt16LE(60)
  if (bytes.readUInt16LE(52) !== EHDR_SIZE || bytes.readUInt16LE(54) !== PHDR_SIZE || bytes.readUInt16LE(58) !== SHDR_SIZE) refuse('a header size is not the ELF64 one')
  if (phnum === 0 || phoff + phnum * PHDR_SIZE > bytes.length) refuse('the program header table lies outside the file')
  if (shnum === 0 || shoff + shnum * SHDR_SIZE > bytes.length) refuse('the section header table is absent or lies outside the file')
  const segments = Array.from({ length: phnum }, (_, i) => {
    const at = phoff + i * PHDR_SIZE
    return { at, type: bytes.readUInt32LE(at), flags: bytes.readUInt32LE(at + 4), offset: word(bytes, at + 8), vaddr: word(bytes, at + 16), filesz: word(bytes, at + 32), memsz: word(bytes, at + 40), align: word(bytes, at + 48) }
  })
  const loads = segments.filter(segment => segment.type === PT_LOAD)
  if (loads.length === 0) refuse('the program has no loadable segment')
  loads.forEach((load, i) => {
    if (!powerOfTwo(load.align) || load.align < smallest) refuse(`a loadable segment is aligned to ${load.align}, below the ${smallest} this machine's largest pages need`)
    if ((load.vaddr - load.offset) % load.align !== 0) refuse('a loadable segment\'s file offset and address are not congruent modulo its alignment')
    if (load.filesz > load.memsz || load.offset + load.filesz > bytes.length) refuse('a loadable segment reaches outside the file or its own memory')
    const earlier = loads[i - 1]
    if (earlier === undefined) return
    if (roundUp(earlier.vaddr + earlier.memsz, smallest) > Math.floor(load.vaddr / smallest) * smallest) refuse('the loadable segments are not in ascending order, each on pages of its own')
    if (earlier.offset + earlier.filesz > load.offset) refuse('two loadable segments share bytes of the file, or lie in the file in another order than in memory')
  })
  for (const segment of segments) {
    if (segment.type === PT_LOAD || segment.type === PT_GNU_STACK || segment.memsz === 0) continue
    const held = loads.some(load => segment.vaddr >= load.vaddr && segment.vaddr + segment.memsz <= load.vaddr + load.memsz && segment.vaddr - load.vaddr === segment.offset - load.offset && segment.offset + segment.filesz <= load.offset + load.filesz)
    if (!held) refuse(`the segment of type 0x${segment.type.toString(16)} at ${segment.offset} is not inside one loadable segment`)
  }
  const offsetOf = (addr: number, size: number): number => {
    const load = loads.find(candidate => addr >= candidate.vaddr && addr + size <= candidate.vaddr + candidate.filesz)
    if (load === undefined) refuse(`the address 0x${addr.toString(16)} is not backed by the file`)
    return addr - load.vaddr + load.offset
  }
  const sections = Array.from({ length: shnum }, (_, i) => {
    const at = shoff + i * SHDR_SIZE
    return { at, type: bytes.readUInt32LE(at + 4), alloc: (word(bytes, at + 8) & SHF_ALLOC) !== 0, addr: word(bytes, at + 16), offset: word(bytes, at + 24), size: word(bytes, at + 32), addralign: word(bytes, at + 48) }
  })
  const dynamicSegments = segments.filter(segment => segment.type === PT_DYNAMIC)
  const dynamicSegment = dynamicSegments[0]
  if (dynamicSegment === undefined || dynamicSegments.length !== 1 || dynamicSegment.filesz % DYN_SIZE !== 0) refuse('the program has no single dynamic segment')
  const slots = Array.from({ length: dynamicSegment.filesz / DYN_SIZE }, (_, i) => {
    const at = dynamicSegment.offset + i * DYN_SIZE
    return { at, tag: word(bytes, at), value: word(bytes, at + 8) }
  })
  const end = slots.findIndex(slot => slot.tag === DT_NULL)
  if (end === -1 || slots.slice(end).some(slot => slot.tag !== DT_NULL || slot.value !== 0)) refuse('the dynamic section does not end in empty slots')
  const dynamic = slots.slice(0, end)
  const only = (tag: number): number | undefined => {
    const found = dynamic.filter(slot => slot.tag === tag)
    if (found.length > 1) refuse(`the dynamic tag ${tag} occurs ${found.length} times`)
    return found[0]?.value
  }
  const stringsAddr = only(DT_STRTAB)
  const stringsSize = only(DT_STRSZ)
  if (stringsAddr === undefined || stringsSize === undefined || stringsSize === 0) refuse('the dynamic section names no string table')
  const stringsOffset = offsetOf(stringsAddr, stringsSize)
  if (bytes[stringsOffset + stringsSize - 1] !== 0) refuse('the dynamic string table does not end in a NUL')
  const text = (index: number): string => {
    if (index >= stringsSize) refuse(`a dynamic string lies at ${index}, past the table's ${stringsSize} bytes`)
    return bytes.toString('latin1', stringsOffset + index, bytes.indexOf(0, stringsOffset + index))
  }
  const optional = (tag: number): string | null => {
    const index = only(tag)
    return index === undefined ? null : text(index)
  }
  const interpreters = segments.filter(segment => segment.type === PT_INTERP)
  if (interpreters.length > 1) refuse('the program names more than one interpreter')
  const interpreter = interpreters[0]
  return {
    shoff,
    segments,
    loads,
    sections,
    dynamic,
    spareDynamicSlots: slots.length - end - 1,
    stringsAddr,
    stringsOffset,
    stringsSize,
    interpreter: interpreter === undefined ? null : bytes.toString('latin1', interpreter.offset, interpreter.offset + interpreter.filesz),
    notes: segments.filter(segment => segment.type === PT_NOTE).map(note => bytes.subarray(note.offset, note.offset + note.filesz)),
    needed: dynamic.filter(slot => slot.tag === DT_NEEDED).map(slot => text(slot.value)),
    runpath: optional(DT_RUNPATH),
    rpath: optional(DT_RPATH),
  }
}

export function withRunpath(upstream: Buffer, runpath: string): Buffer {
  if (runpath === '' || runpath.includes('\0') || Buffer.byteLength(runpath, 'latin1') !== Buffer.byteLength(runpath, 'utf8')) refuse('the path is empty or not plain ASCII')
  const before = layoutOf(upstream)
  if (before.runpath !== null || before.rpath !== null) refuse(`the program already carries a loader path (${before.runpath ?? before.rpath})`)
  if (before.spareDynamicSlots < 1) refuse('the dynamic section has no spare slot')
  const last = before.loads[before.loads.length - 1]!
  if ((last.flags & PF_X) !== 0) refuse('the last loadable segment holds code')
  const cut = last.offset + last.filesz
  const stringSections = before.sections.flatMap((section, index) => section.alloc && section.type === SHT_STRTAB && section.addr === before.stringsAddr ? [{ section, index }] : [])
  const strings = stringSections[0]
  if (strings === undefined || stringSections.length !== 1 || strings.section.offset !== before.stringsOffset || strings.section.size !== before.stringsSize) refuse('no single section header describes the dynamic string table')
  if (before.shoff < cut) refuse('the section header table lies before the end of the last loadable segment')
  for (const section of before.sections) {
    if (section.type === SHT_NOBITS || section.size === 0) continue
    const end = section.offset + section.size
    if (section.alloc ? end > cut : section.offset < cut && end > cut) refuse(`the section at ${section.offset} is loaded past the end of the last loadable segment, or straddles it`)
  }
  const trailing = before.sections.filter(section => !section.alloc && section.type !== SHT_NULL && section.offset >= cut)

  const path = Buffer.from(`${runpath}\0`, 'latin1')
  const stringsAddr = roundUp(last.vaddr + last.memsz, STRINGS_ALIGNMENT)
  const stringsOffset = stringsAddr - last.vaddr + last.offset
  const stringsSize = before.stringsSize + path.length
  const shift = roundUp(stringsOffset + stringsSize - cut, Math.max(8, ...trailing.map(section => section.addralign)))
  const out = Buffer.alloc(upstream.length + shift)
  upstream.copy(out, 0, 0, cut)
  upstream.copy(out, stringsOffset, before.stringsOffset, before.stringsOffset + before.stringsSize)
  path.copy(out, stringsOffset + before.stringsSize)
  upstream.copy(out, cut + shift, cut)

  const changed: Range[] = []
  const write = (at: number, value: number): void => {
    setWord(out, at, value)
    changed.push([at, at + 8])
  }
  const moved = (at: number): number => (at < cut ? at : at + shift)
  write(E_SHOFF, before.shoff + shift)
  write(last.at + 32, stringsAddr + stringsSize - last.vaddr)
  write(last.at + 40, stringsAddr + stringsSize - last.vaddr)
  const slot = (tag: number): number => before.dynamic.find(row => row.tag === tag)!.at
  const spare = before.dynamic[before.dynamic.length - 1]!.at + DYN_SIZE
  write(slot(DT_STRTAB) + 8, stringsAddr)
  write(slot(DT_STRSZ) + 8, stringsSize)
  write(spare, DT_RUNPATH)
  write(spare + 8, before.stringsSize)
  for (const section of trailing) write(moved(section.at) + 24, section.offset + shift)
  write(moved(strings.section.at) + 16, stringsAddr)
  write(moved(strings.section.at) + 24, stringsOffset)
  write(moved(strings.section.at) + 32, stringsSize)
  for (const table of before.sections) {
    if (table.type !== SHT_SYMTAB && table.type !== SHT_DYNSYM) continue
    for (let at = table.offset; at + SYM_SIZE <= table.offset + table.size; at += SYM_SIZE) {
      if (upstream.readUInt16LE(at + 6) !== strings.index) continue
      if (table.type === SHT_DYNSYM) refuse('a dynamic symbol is defined inside the dynamic string table')
      write(moved(at) + 8, word(upstream, at + 8) - before.stringsAddr + stringsAddr)
    }
  }

  const after = layoutOf(out)
  if (after.runpath !== runpath || after.rpath !== null) refuse('the edited program does not read back the path it was given')
  if (after.interpreter !== before.interpreter || after.needed.join('\n') !== before.needed.join('\n')) refuse('the edited program names another interpreter or other libraries')
  if (after.notes.length !== before.notes.length || after.notes.some((note, i) => !note.equals(before.notes[i]!))) refuse('the edited program\'s notes are not the ones it came with')
  if (!out.subarray(after.stringsOffset, after.stringsOffset + before.stringsSize).equals(upstream.subarray(before.stringsOffset, before.stringsOffset + before.stringsSize))) refuse('the edited program\'s dynamic strings are not the ones it came with')
  const same = (a: Segment, b: Segment): boolean => a.type === b.type && a.flags === b.flags && a.offset === b.offset && a.vaddr === b.vaddr && a.align === b.align && (b === last || (a.filesz === b.filesz && a.memsz === b.memsz))
  if (after.segments.length !== before.segments.length || after.segments.some((segment, i) => !same(segment, before.segments[i]!))) refuse('the edit changed a program header other than the last loadable segment\'s size')
  const upstreams = (start: number, end: number): boolean => {
    if (end <= cut) return out.subarray(start, end).equals(upstream.subarray(start, end))
    if (start >= cut + shift) return out.subarray(start, end).equals(upstream.subarray(start - shift, end - shift))
    return upstreams(start, cut) && upstreams(cut + shift, end)
  }
  let at = 0
  for (const [start, end] of [...changed].sort((a, b) => a[0] - b[0])) {
    if (start < at || (start < cut + shift && end > cut) || !upstreams(at, start)) refuse(`the edit changed bytes before ${start} that it did not mean to`)
    at = end
  }
  if (!upstreams(at, out.length)) refuse('the edit changed bytes after the headers that it did not mean to')
  if (out.subarray(cut, stringsOffset).some(byte => byte !== 0) || out.subarray(stringsOffset + stringsSize, cut + shift).some(byte => byte !== 0)) refuse('the bytes around the new string table are not empty')
  return out
}
