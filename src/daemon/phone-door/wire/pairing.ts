import { id, type Id, type Infer, listOf, oneOf, orNull, record, text } from './shape.ts'

export type MachineId = Id<'machine'>
export type DeviceId = Id<'device'>

export const PAIRING_PATH = '/phone/pairing'

const pairedMachine = record({
  id: id<MachineId>(),
  name: text,
  door: text,
})

export const pairing = record({
  device: orNull(id<DeviceId>()),
  machines: listOf(pairedMachine),
})

export const challenge = record({ pair: oneOf(['code', 'closed']) })

export const pairByCode = record({ device: id<DeviceId>(), code: text })

export type PairedMachine = Infer<typeof pairedMachine>
export type Pairing = Infer<typeof pairing>
export type Challenge = Infer<typeof challenge>
export type PairByCode = Infer<typeof pairByCode>
