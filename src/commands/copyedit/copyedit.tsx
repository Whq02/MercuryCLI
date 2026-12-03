import { getFocusedSessionConnector } from '../../engine/connector/focusedConnector.js'
import { errorMessage } from '../../platform/errors/errors.js'
import { logError } from '../../platform/logs/errorLog.js'
import { claimModelPickerPopup } from '../../screen/cockpit/modelPickerPopup.js'
import { CopyeditPanel } from '../../screen/copyedit/CopyeditPanel.js'
import { ModelPickerPopupLease } from '../../screen/overlays/ModelPickerPopupSlot.js'
import { copyeditFileRefusal, installCopyeditFile, locateCopyeditFile } from '../../tools/copyedit/engines/local/files.js'
import { copyeditFit } from '../../tools/copyedit/engines/local/fit.js'
import { copyeditRow } from '../../tools/copyedit/engines/table.js'
import { copyeditEngineOfSession, copyeditMachine, copyeditRows, turnCopyeditOff, turnCopyeditOn } from '../../tools/copyedit/session.js'
import type { LocalJSXCommandCall } from '../catalogue/command.js'

const VERBS = ['use', 'off', 'status']
const USAGE = 'usage: /copyedit use <engine>|off|status — /copyedit opens the engines'
const OFF = 'Copyedit is off — /copyedit picks an engine.'

function statusWords(): string {
  const id = copyeditEngineOfSession()
  if (id === undefined) return OFF
  const row = copyeditRow(id, copyeditRows())
  return row === undefined ? `Copyedit is on with ${id}, which is no longer one of its engines — /copyedit picks another.` : `Copyedit is on with ${row.label} — /copyedit off turns it off.`
}

export async function runCopyeditVerb(raw: string): Promise<string> {
  const [verb = '', id = '', ...rest] = raw.trim().split(/\s+/)
  if (verb === 'status' && id === '') return statusWords()
  if (verb === 'off' && id === '') {
    void turnCopyeditOff().catch(logError)
    return OFF
  }
  if (verb !== 'use' || id === '' || rest.length > 0) return USAGE
  const row = copyeditRow(id, copyeditRows())
  if (row === undefined) return `No Copyedit engine is named ${id} — /copyedit lists them.`
  const fit = copyeditFit(row, await copyeditMachine())
  if (!fit.fits) return fit.sentence
  const place = locateCopyeditFile(row)
  if (place.state === 'absent') return copyeditFileRefusal(row, place)!
  try {
    await installCopyeditFile(row, { signal: new AbortController().signal })
  } catch (error) {
    return errorMessage(error)
  }
  turnCopyeditOn(row.id)
  return statusWords()
}

export const call: LocalJSXCommandCall = async (onDone, context, raw) => {
  const words = raw.trim()
  if (context.options.isNonInteractiveSession) {
    onDone(await runCopyeditVerb(words))
    return null
  }
  if (words === '') {
    claimModelPickerPopup()
    return (
      <ModelPickerPopupLease>
        <CopyeditPanel onDone={said => onDone(said, { display: said === undefined ? 'skip' : 'system' })} />
      </ModelPickerPopupLease>
    )
  }
  if (!VERBS.includes(words.split(/\s+/)[0]!)) {
    onDone(USAGE, { display: 'system' })
    return null
  }
  const receipt = await getFocusedSessionConnector().sendWords(`/copyedit ${words}`)
  onDone(receipt.state === 'refused' ? receipt.detail : undefined, { display: receipt.state === 'refused' ? 'system' : 'skip' })
  return null
}
