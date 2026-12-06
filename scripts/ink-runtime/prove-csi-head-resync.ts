import assert from 'node:assert/strict'
import { InputEvent } from '../../src/screen/renderer/events/input-event.ts'
import { decode, expectText } from './input-resync-world.ts'

for (const [name, tail] of [['ctrl-left', '1;5D'], ['focus-in', 'I'], ['focus-out', 'O'], ['up', 'A']] as const) {
  expectText(`${name}: bare CSI head at flush consumes its complete tail`, ['\x1b[', null, tail, 'ok'], 'ok')
  expectText(`${name}: tail survives further read and flush boundaries`, ['\x1b[', null, ...[...tail].flatMap(ch => [ch, null]), 'ok'], 'ok')
}
for (const control of ['\x03', '\r', '\x7f', '\x1b[A']) {
  assert.deepEqual(decode(['\x1b[', null, control]), decode([control]), `a bare CSI head followed by control ${JSON.stringify(control)} must resync and decode the control as if typed alone; fix the CSI head flush and resync path in parseMultipleKeypresses in src/screen/renderer/input/input-decoder.ts`)
  console.log(`PASS control ${JSON.stringify(control)} leaves resync without being swallowed`)
}
expectText('ordinary typed bracket text is unchanged', ['[1;5Dok'], '[1;5Dok')
const pasted = decode(['\x1b[200~', '\x1b[1;5D', '\x1b[201~'])
assert.equal(pasted.length, 1, `a bracketed paste holding a CSI sequence must decode to one paste atom, got ${pasted.length}; fix the paste handling in parseMultipleKeypresses in src/screen/renderer/input/input-decoder.ts`)
assert.equal(pasted[0]?.kind === 'key' && pasted[0].isPasted, true, 'the paste atom must be a key with isPasted set; fix the paste handling in parseMultipleKeypresses in src/screen/renderer/input/input-decoder.ts')
assert.equal(pasted[0]?.sequence, '\x1b[1;5D', 'the paste atom must keep the pasted CSI text literally in its sequence; fix the paste handling in parseMultipleKeypresses in src/screen/renderer/input/input-decoder.ts')
console.log('PASS bracketed paste retains the sequence as one literal paste atom')
const typedBy = (bytes: string): string =>
  decode([bytes, null]).flatMap(atom => atom.kind === 'key' ? [new InputEvent(atom).input] : []).join('')

for (const [head, tail] of [['\x1b[1;', '5D'], ['\x1b[1;5', 'D'], ['\x1b[114;1:', '2u'], ['\x1b[27;5;', '97~']] as const) {
  const whole = typedBy(head + tail)
  expectText(`${JSON.stringify(head)}: the held parameters complete into their key and the typing after it lands`, [head, null, tail + 'ok'], whole + 'ok')
  expectText(`${JSON.stringify(head)}: repeated flushes keep the hold until the tail completes it`, [head, null, null, ...[...tail].flatMap(ch => [ch, null]), 'ok'], whole + 'ok')
  assert.deepEqual(decode([head, null, tail]), decode([head + tail]), `${JSON.stringify(head)}: a flush between the parameters and the tail must decode to the same atoms as the whole sequence; fix the held-parameter state in parseMultipleKeypresses (src/screen/renderer/input/input-decoder.ts)`)
  console.log(`PASS ${JSON.stringify(head)}: the key split at the flush is the same key as the whole`)
}
for (const control of ['\x03', '\r', '\x7f', '\x1b[D']) {
  assert.deepEqual(decode(['\x1b[1;', null, control]), decode([control]), `control ${JSON.stringify(control)} after a held CSI parameter prefix must decode as it does alone; fix how parseMultipleKeypresses (src/screen/renderer/input/input-decoder.ts) releases a held prefix on a control byte`)
  console.log(`PASS control ${JSON.stringify(control)} is not a parameter tail`)
}
console.log('CSI HEAD RESYNC HOLDS')
