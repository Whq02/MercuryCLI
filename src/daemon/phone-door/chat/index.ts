import { join } from 'node:path'
import { passedOver } from '../../../platform/errors/passedOver.js'
import type { DoorPart } from '../seam.js'
import { archiveChat } from './archive.js'
import { createActs } from './acts.js'
import { LOG_VERSION } from './entries.js'
import { openLines } from './lines.js'
import { createWatches } from './watch.js'

export const chatPart: DoorPart = door => {
  const lines = openLines(join(door.folder, 'chat', 'lines.jsonl'))
  const watches = createWatches(door, lines)
  const acts = createActs(door, lines, watches)
  door.chatLogs({ version: LOG_VERSION, listed: watches.listed, facts: watches.facts, ready: watches.ready })
  door.hear('watch', watches.watch)
  door.hear('earlier', watches.earlier)
  door.hear('unwatch', watches.unwatch)
  door.hear('start', (from, frame) => void acts.start(from, frame).catch(passedOver))
  door.hear('say', (from, frame) => void acts.say(from, frame).catch(passedOver))
  door.hear('withdraw', (from, frame) => void acts.withdraw(from, frame).catch(passedOver))
  door.hear('interrupt', (from, frame) => void acts.interrupt(from, frame).catch(passedOver))
  door.hear('answer', (from, frame) => void acts.answer(from, frame).catch(passedOver))
  door.hear('archive', (from, frame) => void archiveChat(door, from, frame).catch(passedOver))
  door.hear('set_model', (from, frame) => void acts.setModel(from, frame).catch(passedOver))
  door.onAsksRead(watches.asks)
  door.onChatLeft(watches.left)
  door.onEnd(watches.end)
}
