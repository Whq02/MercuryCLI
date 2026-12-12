import type { DoorPart } from '../seam.js'
import { LOG_VERSION } from './entries.js'
import { createWatches } from './watch.js'

export const chatPart: DoorPart = door => {
  const watches = createWatches(door)
  door.chatLogs({ version: LOG_VERSION, facts: watches.facts })
  door.hear('watch', watches.watch)
  door.hear('unwatch', watches.unwatch)
  door.onChatLeft(watches.left)
  door.onEnd(watches.end)
}
