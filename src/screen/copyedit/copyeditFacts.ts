import { conversationIdHere } from '../../engine/connector/focusedConnector.js'
import { getGlobalConfig } from '../../platform/settings/config.js'
import type { CopyeditEngineRow } from '../../tools/copyedit/engine.js'
import { disconnectedCopyeditBank, locateCopyeditFile, type CopyeditFilePlace, type CopyeditFileState } from '../../tools/copyedit/engines/local/files.js'
import { bestCopyeditFit, copyeditFit, copyeditOnCpu, readCopyeditMachine, type CopyeditFit, type CopyeditMachine } from '../../tools/copyedit/engines/local/fit.js'
import { COPYEDIT_ROWS } from '../../tools/copyedit/engines/table.js'
import { copyeditSwitchOf } from '../../tools/copyedit/session.js'

export interface CopyeditRowFacts {
  row: CopyeditEngineRow
  fit: CopyeditFit
  place: CopyeditFilePlace
  best: boolean
}

export interface CopyeditFacts {
  machine: CopyeditMachine
  slow: boolean
  on: string | undefined
  remembered: string | undefined
  disconnected: string | undefined
  rows: CopyeditRowFacts[]
}

interface CopyeditFactsIo {
  rows?: readonly CopyeditEngineRow[]
  machine?: CopyeditMachine
  bank?: string
  on?: string | undefined
  remembered?: string | undefined
  disconnected?: string | undefined
  state?: (row: CopyeditEngineRow) => CopyeditFileState
}

export async function readCopyeditFacts(io: CopyeditFactsIo = {}): Promise<CopyeditFacts> {
  const rows = io.rows ?? COPYEDIT_ROWS
  const machine = io.machine ?? (await readCopyeditMachine())
  const best = bestCopyeditFit(rows, machine)
  return {
    machine,
    slow: rows.length > 0 && rows.every(row => copyeditOnCpu(row, machine)),
    on: 'on' in io ? io.on : copyeditSwitchOf(conversationIdHere()),
    remembered: 'remembered' in io ? io.remembered : getGlobalConfig().copyeditEngine,
    disconnected: 'disconnected' in io ? io.disconnected : disconnectedCopyeditBank(),
    rows: rows.map(row => {
      const place = locateCopyeditFile(row, io.bank)
      return { row, fit: copyeditFit(row, machine), place: io.state === undefined ? place : { folder: place.folder, state: io.state(row) }, best: row.id === best }
    }),
  }
}
