import { getEngineModelOverride, setEngineModelOverride } from '../../../boot/process-state/processState.js'
import { restoreConversationModel } from '../../../sessions/resume/sessionRestore.js'
import { resolveRecordedModel, bootModelRefusalLine, recordedModelUnusableWords } from '../model.js'
import { parseUserSpecifiedModel } from '../../../models/catalogue/engineModel.js'
import { carriedSignOuts } from '../../../models/roads/providerUsage.js'
import { errorMessage } from '../../../platform/errors/errors.js'
import { emitLoadError } from '../resume.js'
import { gracefulShutdownSync } from '../../../platform/processes/gracefulShutdown.js'
import { noticeRow } from '../../../engine/rows/project.js'
import { BOOT_ENDS, type BootMade, type BootStep, type RunnerPorts } from '../runnerPorts.js'

async function run(ports: RunnerPorts): Promise<BootMade<never>> {
  const { enqueueRow, live, liveScope, loaded, messages, options, wire } = ports
  if ((options.continue || options.resume) && !getEngineModelOverride()) {
    const recorded = restoreConversationModel({ messages, model: loaded.model })
    if (recorded && !options.userSpecifiedModel) {
      const signOuts = recorded === loaded.model ? loaded.modelSignOuts : undefined
      try {
        live.bootModel = await resolveRecordedModel(recorded, signOuts)
        live.bootModelSignOuts = carriedSignOuts(live.bootModel, signOuts)
        setEngineModelOverride(live.bootModel)
      } catch (error) {
        if (recorded.toLowerCase().startsWith('compat/')) {
          if (wire) {
            live.bootModel = parseUserSpecifiedModel(recorded)
            live.bootModelSignOuts = carriedSignOuts(live.bootModel, signOuts)
            setEngineModelOverride(live.bootModel)
            live.bootModelRefusal = bootModelRefusalLine(live.bootModel, errorMessage(error))
          } else {
            emitLoadError(`The resumed session's model '${recorded}' is not usable: ${errorMessage(error)}`, options.outputFormat)
            gracefulShutdownSync(1)
            return BOOT_ENDS
          }
        } else {
          enqueueRow(noticeRow(liveScope(), 'warning', recordedModelUnusableWords(recorded, errorMessage(error), wire)))
        }
      }
    }
  }
  return {}
}

export const restoreRecordedModel: BootStep<never> = { name: 'restoreRecordedModel', makes: [], run }
