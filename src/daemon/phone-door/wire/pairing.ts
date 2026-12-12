import { id, type Id, type Infer, listOf, record, text } from './shape.ts'

export type MachineId = Id<'machine'>
export type DeviceId = Id<'device'>

export const PAIRING_PATH = '/stand-in/pairing'

const pairedMachine = record({
  id: id<MachineId>(),
  name: text,
  door: text,
})

export const pairing = record({
  machines: listOf(pairedMachine),
})

export type PairedMachine = Infer<typeof pairedMachine>
export type Pairing = Infer<typeof pairing>
