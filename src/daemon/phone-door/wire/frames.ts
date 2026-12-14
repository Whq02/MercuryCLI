import { type ChatId, directory, type FolderId, type ProfileId } from './directory.ts'
import type { DeviceId } from './pairing.ts'
import { type AskId, entry, partialRow, permissionAnswer, receipt, sentPrompt } from './session.ts'
import {
  count,
  flag,
  id,
  type Infer,
  instant,
  listOf,
  maybe,
  record,
  text,
  variants,
} from './shape.ts'

export const WIRE = 1

const chat = id<ChatId>()

const within = record({ turn: text, n: count, at: instant })

const imageBounds = record({ count, bytes: count, side: count, types: listOf(text) })

const clipBounds = record({ bytes: count, types: listOf(text) })

export const phoneFrame = variants('kind', {
  hello: { wire: count, device: id<DeviceId>(), life: text },
  ping: { n: count },
  watch: { chat, after: count, least: maybe(count) },
  earlier: { chat, before: count, least: count },
  unwatch: {},
  start: { op: text, profile: id<ProfileId>(), folder: id<FolderId>(), prompt: sentPrompt },
  say: { op: text, chat, prompt: sentPrompt },
  withdraw: { op: text, chat, id: text },
  interrupt: { op: text, chat, turn: text },
  answer: { op: text, chat, ask: id<AskId>(), answer: permissionAnswer },
  archive: { op: text, chat },
  set_mute: { op: text, chat, muted: flag },
  set_model: { op: text, chat, model: text },
  transcribe: { op: text, audio: record({ media_type: text, data: text }) },
  cancel: { op: text },
})

export const machineFrame = variants('kind', {
  welcome: {
    wire: count,
    epoch: text,
    features: maybe(
      record({
        archive: maybe(flag),
        mute: maybe(flag),
        images: maybe(imageBounds),
        voice: maybe(clipBounds),
      }),
    ),
  },
  directory: { directory },
  pong: { n: count, at: instant },
  watching: { chat, head: count, first: maybe(count), within: maybe(within) },
  page: { chat, first: count, before: count, within: maybe(within) },
  gone: { chat },
  entry: { chat, n: count, at: instant, entry },
  partial: { chat, offset: count, row: partialRow },
  receipt: { op: text, receipt },
})

export type Within = Infer<typeof within>
export type PhoneFrame = Infer<typeof phoneFrame>
export type MachineFrame = Infer<typeof machineFrame>
