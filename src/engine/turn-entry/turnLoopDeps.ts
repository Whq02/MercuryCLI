import { randomUUID } from 'node:crypto'
import { autoFoldIfNeeded } from '../compaction/autoFold.js'
import { pruneMessages } from '../compaction/pruneToolResults.js'
import { routedCallModel } from '../../models/roads/callModelRouter.js'

export type TurnLoopDeps = {
  uuid: () => string
  callModel: typeof routedCallModel
  autoFold: typeof autoFoldIfNeeded
  prune: typeof pruneMessages
}

export function productionDeps(): TurnLoopDeps {
  return {
    uuid: randomUUID,
    callModel: routedCallModel,
    autoFold: autoFoldIfNeeded,
    prune: pruneMessages,
  }
}
