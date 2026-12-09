import { loginsActionFor } from '../../screen/concourse-model/workerModels.js'
import { carriedSignOuts, choiceSignOuts, withdrawnChoiceFamily, withdrawnChoiceWords } from '../../models/roads/providerUsage.js'
import { setModelChoice } from '../../boot/process-state/processState.js'
import { saveSessionModel } from '../../sessions/transcripts/sessionStorage.js'
import { modelRefusalBeforeAnyRequest } from '../../models/roads/callModelRouter.js'
import { compatModelRefusal } from '../../models/roads/openaicompat/compatAccounts.js'
import { resolveEngineDispatch, unrecognisedModelWordRefusal } from '../../crew/crewmates/engineDispatch.js'
import { daemonChoiceSignOuts, getEngineModel, parseUserSpecifiedModel } from '../../models/catalogue/engineModel.js'
import { isChooseAModel } from '../../models/facts/chooseAModel.js'
import { resetSettingsCache } from '../../platform/settings/settingsCache.js'
import { isAgyModel } from '../../models/catalogue/agyModel.js'
import { armedRelay } from '../../models/agent-host/remote/relayArm.js'

function compatRefusalAfterReread(model: string): string | undefined {
  const refusal = compatModelRefusal(model)
  if (refusal === undefined || !refusal.includes('has no configured endpoint')) return refusal
  resetSettingsCache()
  return compatModelRefusal(model)
}
export async function resolveHeadlessModel(requested: string): Promise<string> {
  const word = requested.trim().toLowerCase()
  let model: string
  if (word === 'compat' || word === 'local' || word === 'huggingface') {
    const dispatch = await resolveEngineDispatch(word)
    if (dispatch === null) throw new Error(unrecognisedModelWordRefusal(word) ?? `The '${word}' class cannot resolve.`)
    model = dispatch.model
  } else model = parseUserSpecifiedModel(requested)
  if (isAgyModel(model) || armedRelay() !== undefined) return model
  const refusal = model.toLowerCase().startsWith('compat/')
    ? compatRefusalAfterReread(model)
    : await modelRefusalBeforeAnyRequest(model)
  if (refusal) throw new Error(refusal)
  return model
}

export async function resolveRecordedModel(recorded: string, signOutsAtChoice: number | undefined): Promise<string> {
  const model = await resolveHeadlessModel(recorded)
  const family = withdrawnChoiceFamily(model, signOutsAtChoice)
  if (family !== undefined) throw new Error(withdrawnChoiceWords(model, 'it'))
  return model
}

export function recordedModelUnusableWords(recorded: string, why: string, hosted: boolean): string {
  const instead = getEngineModel()
  return isChooseAModel(instead)
    ? `The resumed session's model '${recorded}' is not usable (${why}), and no default model is set; ${hosted ? '/model chooses one' : 'name one with --model'}.`
    : `The resumed session's model '${recorded}' is not usable (${why}) — this run uses ${instead} instead.`
}

export function requestedModelSignOuts(requested: string, model: string): number | undefined {
  const carried = daemonChoiceSignOuts(requested)
  return carried !== undefined ? carriedSignOuts(model, carried) : choiceSignOuts(model)
}

export function saveSessionModelChoice(model: string, signOuts: number | undefined): void {
  setModelChoice(model, signOuts)
  saveSessionModel(model, signOuts)
}

export function bootModelRefusalLine(model: string, refusal: string): string {
  const wayOn = model.toLowerCase().startsWith('compat/')
    ? loginsActionFor('openai-compat').replace(/^ask the operator to /, '')
    : 'pick another model with /model'
  return `${refusal.trim().replace(/\.$/, '')} — ${wayOn}`
}
