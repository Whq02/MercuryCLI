import { conversationIdHere } from '../../engine/connector/focusedConnector.js'
import { availableGgufMemory } from '../../models/local-setup/ggufServer.js'
import { passedOver } from '../../platform/errors/passedOver.js'
import { getGlobalConfig } from '../../platform/settings/config.js'
import type { CopyeditEngineRow } from '../../tools/copyedit/engine.js'
import { disconnectedCopyeditBank, locateCopyeditFile, type CopyeditFilePlace, type CopyeditFileState } from '../../tools/copyedit/engines/local/files.js'
import { bestCopyeditFit, copyeditFit, copyeditOnCpu, readCopyeditMachine, type CopyeditFit, type CopyeditMachine } from '../../tools/copyedit/engines/local/fit.js'
import { COPYEDIT_ROWS } from '../../tools/copyedit/engines/table.js'
import { copyeditSwitchOf } from '../../tools/copyedit/session.js'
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

interface CopyeditFactsIo {
  rows?: readonly CopyeditEngineRow[]
  machine?: CopyeditMachine
  available?: number | undefined
  bank?: string
  on?: string | undefined
  remembered?: string | undefined
  disconnected?: string | undefined
  voice?: CopyeditVoice | { error: string } | undefined
  state?: (row: CopyeditEngineRow) => CopyeditFileState
}

async function availableNow(): Promise<number | undefined> {
  try {
    return await availableGgufMemory({})
  } catch (error) {
    passedOver(error)
    return undefined
  }
}

export async function readCopyeditFacts(io: CopyeditFactsIo = {}): Promise<CopyeditFacts> {
  const rows = io.rows ?? COPYEDIT_ROWS
  const machine = io.machine ?? (await readCopyeditMachine())
  const best = bestCopyeditFit(rows, machine)
  return {
    machine,
    available: 'available' in io ? io.available : await availableNow(),
    slow: rows.length > 0 && rows.every(row => copyeditOnCpu(row, machine)),
    on: 'on' in io ? io.on : copyeditSwitchOf(conversationIdHere()),
    remembered: 'remembered' in io ? io.remembered : getGlobalConfig().copyeditEngine,
    disconnected: 'disconnected' in io ? io.disconnected : disconnectedCopyeditBank(),
    voice: 'voice' in io ? io.voice : copyeditVoiceOfUser(),
    rows: rows.map(row => {
      const place = locateCopyeditFile(row, io.bank)
      return { row, fit: copyeditFit(row, machine), place: io.state === undefined ? place : { folder: place.folder, state: io.state(row) }, best: row.id === best }
    }),
  }
}
