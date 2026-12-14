import { PHONE_IMAGES } from '../../../platform/images/phoneImages.js'
import type { Connection, DoorPart } from '../seam.js'
import { turnsOf, type Weight, WEIGHTLESS } from '../turns.ts'
import type { Receipt, SentPrompt } from '../wire/session.ts'
import { archiveChat } from './archive.js'
import { createActs } from './acts.js'
import { LOG_VERSION } from './entries.js'
import { linesOf } from './lines.js'
import { createWatches } from './watch.js'

export { linesBornWith } from './lines.js'

const HELD_FOR_ONE_AT_MOST = { acts: 1024, words: 16 * 1024 * 1024, pictures: 2 * PHONE_IMAGES.count * Math.ceil(PHONE_IMAGES.bytes / 3) * 4 }
const STILL_WORKING = 'The computer is still working through earlier requests here. Try again in a moment.'

function weightOf(prompt: SentPrompt): Weight {
  if (typeof prompt.content === 'string') return { words: prompt.content.length, pictures: 0 }
  let words = 0
  let pictures = 0
  for (const block of prompt.content) {
    if (block.type === 'text') words += block.text.length
    else pictures += block.data.length
  }
  return { words, pictures }
}

export const chatPart: DoorPart = door => {
  const lines = linesOf(door.folder)
  const watches = createWatches(door, lines)
  const acts = createActs(door, lines, watches)
  const turn = turnsOf(HELD_FOR_ONE_AT_MOST)
  const inTurn =
    <F extends { readonly op: string }>(of: (frame: F) => readonly string[], weighs: (frame: F) => Weight, act: (from: Connection, frame: F) => Promise<void>, whenFull: Receipt) =>
    (from: Connection, frame: F): void => {
      if (!turn(of(frame), weighs(frame), () => act(from, frame))) from.tell({ kind: 'receipt', op: frame.op, receipt: whenFull })
    }
  const nothing = (): Weight => WEIGHTLESS
  door.chatLogs({ version: LOG_VERSION, listed: watches.listed, facts: watches.facts, ready: watches.ready })
  door.offer(() => ({ images: PHONE_IMAGES }))
  door.hear('watch', watches.watch)
  door.hear('earlier', watches.earlier)
  door.hear('unwatch', watches.unwatch)
  door.hear('start', inTurn(frame => [frame.prompt.id], frame => weightOf(frame.prompt), acts.start, { to: 'not_delivered', words: STILL_WORKING }))
  door.hear('say', inTurn(frame => [frame.chat, frame.prompt.id], frame => weightOf(frame.prompt), acts.say, { to: 'not_delivered', words: STILL_WORKING }))
  door.hear('withdraw', inTurn(frame => [frame.chat], nothing, acts.withdraw, { to: 'not_delivered', words: STILL_WORKING }))
  door.hear('interrupt', inTurn(frame => [frame.chat], nothing, acts.interrupt, { to: 'interrupt', result: { interrupted: false } }))
  door.hear('answer', inTurn(frame => [frame.chat], nothing, acts.answer, { to: 'not_answered', words: STILL_WORKING }))
  door.hear('archive', inTurn(frame => [frame.chat], nothing, (from, frame) => archiveChat(door, from, frame), { to: 'not_delivered', words: STILL_WORKING }))
  door.hear('set_model', inTurn(frame => [frame.chat], nothing, acts.setModel, { to: 'not_switched', words: STILL_WORKING }))
  door.onAsksRead(watches.asks)
  door.onChatLeft(watches.left)
  door.onEnd(watches.end)
}
