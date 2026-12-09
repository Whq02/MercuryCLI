const assert = require('node:assert/strict')
const { readFileSync } = require('node:fs')

function dllsOf(file) {
  const pe = readFileSync(file)
  const header = pe.readUInt32LE(0x3c)
  assert.equal(pe.toString('latin1', header, header + 4), 'PE\0\0', `${file} is not a PE image`)
  const optional = header + 24
  assert.equal(pe.readUInt16LE(optional), 0x20b, `${file} is not a PE32+ image`)
  const directory = index => pe.readUInt32LE(optional + 112 + index * 8)
  const sections = Array.from({ length: pe.readUInt16LE(header + 6) }, (_, i) => {
    const at = optional + pe.readUInt16LE(header + 20) + i * 40
    return { address: pe.readUInt32LE(at + 12), size: Math.max(pe.readUInt32LE(at + 8), pe.readUInt32LE(at + 16)), raw: pe.readUInt32LE(at + 20) }
  })
  const offset = rva => {
    const section = sections.find(s => rva >= s.address && rva < s.address + s.size)
    assert.ok(section, `RVA ${rva} lies in no section of ${file}`)
    return rva - section.address + section.raw
  }
  const name = rva => {
    const at = offset(rva)
    return pe.toString('latin1', at, pe.indexOf(0, at)).toLowerCase()
  }
  const imports = []
  for (let at = directory(1) && offset(directory(1)); at && pe.readUInt32LE(at + 12) !== 0; at += 20) imports.push(name(pe.readUInt32LE(at + 12)))
  const delayed = []
  for (let at = directory(13) && offset(directory(13)); at && pe.readUInt32LE(at + 4) !== 0; at += 32) {
    assert.equal(pe.readUInt32LE(at) & 1, 1, `${file} has a delay-load descriptor addressed by VA, not RVA`)
    delayed.push(name(pe.readUInt32LE(at + 4)))
  }
  return { imports, delayed }
}

const [file, dll] = process.argv.slice(2)
const found = dllsOf(file)
console.log(JSON.stringify(found))
if (dll !== undefined) {
  assert.ok(found.delayed.includes(dll.toLowerCase()), `${dll} is not among the delay-load imports of ${file}`)
  assert.ok(!found.imports.includes(dll.toLowerCase()), `${dll} is a plain import of ${file}, so the image cannot load where ${dll} is absent`)
}
