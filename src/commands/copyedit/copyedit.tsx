import { getFocusedSessionConnector } from '../../engine/connector/focusedConnector.js'
import { errorMessage } from '../../platform/errors/errors.js'
import { getCwd } from '../../platform/files/cwd.js'
import { expandPath, toTildePath } from '../../platform/files/path.js'
import { logError } from '../../platform/logs/errorLog.js'
import { saveGlobalConfig } from '../../platform/settings/config.js'
import { claimModelPickerPopup } from '../../screen/cockpit/modelPickerPopup.js'
import { CopyeditPanel } from '../../screen/copyedit/CopyeditPanel.js'
import { ModelPickerPopupLease } from '../../screen/overlays/ModelPickerPopupSlot.js'
import { copyeditFileRefusal, installCopyeditFile, locateCopyeditFile } from '../../tools/copyedit/engines/local/files.js'
import { copyeditFit } from '../../tools/copyedit/engines/local/fit.js'
import { availableGgufMemory } from '../../models/local-setup/ggufServer.js'
import { START_REFUSED_WORDS, freeMemoryGapWords, localStartShort } from '../../models/local-fit/index.js'
import { gibWords } from '../../models/local-server/localServerMemory.js'
import { passedOverAs } from '../../platform/errors/passedOver.js'
import { copyeditRow } from '../../tools/copyedit/engines/table.js'
import { copyeditEngineOfSession, copyeditMachine, copyeditRows, turnCopyeditOff, turnCopyeditOn } from '../../tools/copyedit/session.js'
import { COPYEDIT_VOICE_SHAPE, copyeditVoiceOfUser, copyeditVoiceWords, readCopyeditVoice } from '../../tools/copyedit/voice.js'
import type { LocalJSXCommandCall } from '../catalogue/command.js'

const VERBS = ['use', 'voice', 'off', 'status']
const USAGE = 'usage: /copyedit use <engine>|voice <file>|voice off|off|status — /copyedit opens the engines'
const OFF = 'Copyedit is off — /copyedit picks an engine.'

function statusWords(): string {
  const id = copyeditEngineOfSession()
  if (id === undefined) return OFF
  const row = copyeditRow(id, copyeditRows())
  return row === undefined ? `Copyedit is on with ${id}, which is no longer one of its engines — /copyedit picks another.` : `Copyedit is on with ${row.label} — /copyedit off turns it off.`
}

function voiceVerb(words: string): string {
  if (words === '') return copyeditVoiceWords(copyeditVoiceOfUser()) ?? 'Copyedit has no voice: /copyedit voice <file> sets one.'
  if (words === 'off') {
    saveGlobalConfig(current => ({ ...current, copyeditVoice: undefined }))
    return 'Copyedit has no voice now: the engine writes in its own manner.'
  }
  const path = expandPath(words, getCwd())
  const voice = readCopyeditVoice(path)
  if ('error' in voice) return `Copyedit cannot use that voice: ${voice.error}. ${COPYEDIT_VOICE_SHAPE}`
  saveGlobalConfig(current => ({ ...current, copyeditVoice: path }))
  return `Copyedit now writes in the voice of ${toTildePath(path)}, from its ${voice.pairs.length} example${voice.pairs.length === 1 ? '' : 's'}: /copyedit voice off clears it.`
}

export async function runCopyeditVerb(raw: string): Promise<string> {
  const [verb = '', id = '', ...rest] = raw.trim().split(/\s+/)
  if (verb === 'voice') return voiceVerb(raw.trim().slice('voice'.length).trim())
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
  const available = await availableGgufMemory({}).catch(passedOverAs(undefined))
  const hint =
    available !== undefined && localStartShort({ needBytes: fit.neededBytes, onDiscreteCard: false }, available)
      ? ` ${row.label} needs ${gibWords(fit.neededBytes)} free and ${gibWords(available)} is free right now (${freeMemoryGapWords(fit.neededBytes, available)}): ${START_REFUSED_WORDS} — close other apps before a rewrite.`
      : ''
  return `${statusWords()}${hint}`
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
