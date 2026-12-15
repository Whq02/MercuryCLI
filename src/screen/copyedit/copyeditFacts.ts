import { conversationIdHere } from '../../engine/connector/focusedConnector.js'
import { readAvailableRamBytes } from '../../models/local-fit/index.js'
import { passedOver } from '../../platform/errors/passedOver.js'
import { getGlobalConfig } from '../../platform/settings/config.js'
import type { CopyeditEngineRow } from '../../tools/copyedit/engine.js'
import { disconnectedCopyeditBank, locateCopyeditFile, type CopyeditFilePlace } from '../../tools/copyedit/engines/local/files.js'
import { bestCopyeditFit, copyeditFit, copyeditOnCpu, type CopyeditFit, type CopyeditMachine } from '../../tools/copyedit/engines/local/fit.js'
import { COPYEDIT_ROWS } from '../../tools/copyedit/engines/table.js'
import { copyeditMachine, copyeditSwitchOf } from '../../tools/copyedit/session.js'
import { copyeditVoiceOfUser, type CopyeditVoice } from '../../tools/copyedit/voice.js'

export interface CopyeditRowFacts {
  row: CopyeditEngineRow
  fit: CopyeditFit
  place: CopyeditFilePlace
  best: boolean
}

export interface CopyeditFacts {
  machine: CopyeditMachine
  available: number | undefined
  slow: boolean
  on: string | undefined
  remembered: string | undefined
  disconnected: string | undefined
  voice: CopyeditVoice | { error: string } | undefined
  rows: CopyeditRowFacts[]
}

async function availableNow(): Promise<number | undefined> {
  try {
    return await readAvailableRamBytes()
  } catch (error) {
    passedOver(error)
    return undefined
  }
}

export async function readCopyeditFacts(): Promise<CopyeditFacts> {
  const rows = COPYEDIT_ROWS
  const machine = await copyeditMachine()
  const best = bestCopyeditFit(rows, machine)
  return {
    machine,
    available: await availableNow(),
    slow: rows.length > 0 && rows.every(row => copyeditOnCpu(row, machine)),
    on: copyeditSwitchOf(conversationIdHere()),
    remembered: getGlobalConfig().copyeditEngine,
    disconnected: disconnectedCopyeditBank(),
    voice: copyeditVoiceOfUser(),
    rows: rows.map(row => {
      const place = locateCopyeditFile(row)
      return { row, fit: copyeditFit(row, machine), place, best: row.id === best }
    }),
  }
}
