import { type Infer, listOf, record, text } from './shape.ts'

export const REACH_PATH = '/stand-in/reach'

export const reach = record({
  addresses: listOf(text),
})

export type Reach = Infer<typeof reach>
