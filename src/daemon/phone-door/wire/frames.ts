import { type ChatId, directory } from './directory.ts'
import type { DeviceId } from './pairing.ts'
import { type AskId, entry, partialRow, permissionAnswer, receipt, sentPrompt } from './session.ts'
import { count, exactly, id, type Infer, instant, text, variants } from './shape.ts'

export const WIRE = 1

const chat = id<ChatId>()

export const phoneFrame = variants('kind', {
  hello: { wire: exactly(WIRE), device: id<DeviceId>(), life: text },
  ping: { n: count },
  watch: { chat, after: count },
  unwatch: {},
  say: { op: text, chat, prompt: sentPrompt },
  withdraw: { op: text, chat, id: text },
  interrupt: { op: text, chat, turn: text },
  answer: { op: text, chat, ask: id<AskId>(), answer: permissionAnswer },
  set_model: { op: text, chat, model: text },
})

export const machineFrame = variants('kind', {
  welcome: { wire: exactly(WIRE), epoch: text },
  directory: { directory },
  pong: { n: count },
  watching: { chat, head: count },
  gone: { chat },
  entry: { chat, n: count, at: instant, entry },
  partial: { chat, offset: count, row: partialRow },
  receipt: { op: text, receipt },
})

export type PhoneFrame = Infer<typeof phoneFrame>
export type MachineFrame = Infer<typeof machineFrame>
