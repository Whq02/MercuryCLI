export interface PeImports {
  imports: string[]
  delayed: string[]
}

export function peImports(pe: Buffer): PeImports | null {
  if (pe.length < 0x40 || pe.toString('latin1', 0, 2) !== 'MZ') return null
  const header = pe.readUInt32LE(0x3c)
  if (pe.toString('latin1', header, header + 4) !== 'PE\0\0') return null
  const optional = header + 24
  const directories = optional + (pe.readUInt16LE(optional) === 0x20b ? 112 : 96)
  const directory = (index: number): number => pe.readUInt32LE(directories + index * 8)
  const sections = Array.from({ length: pe.readUInt16LE(header + 6) }, (_, i) => {
    const at = optional + pe.readUInt16LE(header + 20) + i * 40
    return { address: pe.readUInt32LE(at + 12), size: Math.max(pe.readUInt32LE(at + 8), pe.readUInt32LE(at + 16)), raw: pe.readUInt32LE(at + 20) }
  })
  const offset = (rva: number): number => {
    const section = sections.find(s => rva >= s.address && rva < s.address + s.size)
    if (section === undefined) throw new Error(`RVA ${rva} lies in no section`)
    return rva - section.address + section.raw
  }
  const name = (rva: number): string => {
    const at = offset(rva)
    return pe.toString('latin1', at, pe.indexOf(0, at)).toLowerCase()
  }
  const imports: string[] = []
  for (let at = directory(1) && offset(directory(1)); at && pe.readUInt32LE(at + 12) !== 0; at += 20) imports.push(name(pe.readUInt32LE(at + 12)))
  const delayed: string[] = []
  for (let at = directory(13) && offset(directory(13)); at && pe.readUInt32LE(at + 4) !== 0; at += 32) {
    if ((pe.readUInt32LE(at) & 1) === 0) throw new Error('a delay-load descriptor is addressed by VA, not RVA')
    delayed.push(name(pe.readUInt32LE(at + 4)))
  }
  return { imports, delayed }
}
