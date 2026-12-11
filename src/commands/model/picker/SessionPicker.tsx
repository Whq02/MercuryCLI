import * as React from 'react'
import { MercuryModelPicker, type ModelChoice } from './MercuryModelPicker.js'
import { getSdkBetas } from '../../../boot/process-state/processState.js'
import { getEngineModel } from '../../../models/catalogue/engineModel.js'
import { getModelOptions, isCatalogueDoorRow, isProviderActionRow, signInFamilyOfRow } from '../../../models/catalogue/modelOptions.js'
import { nextBirthModel } from '../../../daemon/switchboard/bootBirthFacts.js'
import { modelSupportsEffort, selectableEffortLevels } from '../../../models/effort/effort.js'
import { useCatalogueEpoch } from '../../../screen/model-picker/useCatalogueEpoch.js'
import { useCatalogueRefreshOnOpen } from './roads.js'
import { providerHeadingsOf } from './headings.js'
import { resolveCurrentRowId, modelChoiceOf, expandRowsOf, seatGroupOf, orderedModelChoices, noteModelUse, retryNamedCompatRow } from './rows.js'

export function MercurySessionModelPicker({
  currentModel,
  currentEffort,
  onSelect,
  onEffort,
  onDone,
  onSignIn,
}: {
  currentModel: string | undefined
  currentEffort: string | undefined
  onSelect: (modelId: string, displayName: string) => void
  onEffort: (effort: string) => void
  onDone: () => void
  onSignIn?: (family: string | undefined) => void
}): React.ReactNode {
  useCatalogueEpoch()
  const betas = getSdkBetas()
  const model = currentModel ?? nextBirthModel() ?? getEngineModel()
  const efforts = modelSupportsEffort(model) ? [...selectableEffortLevels(model)] : []
  const effort = currentEffort ?? 'default'
  const [slotVersion] = React.useState(0)
  const [notice, setNotice] = React.useState<string | undefined>(undefined)
  useCatalogueRefreshOnOpen(setNotice)
  const options = getModelOptions()
  const listedModels: ModelChoice[] = options.map(opt => modelChoiceOf(opt, betas))
  const currentRowId = resolveCurrentRowId(listedModels, model)
  const models = orderedModelChoices(listedModels, currentRowId)
  const topGroup = seatGroupOf(listedModels, currentRowId)
  function handleEffort(mode: string): void {
    onEffort(mode)
  }
  function handleSelect(id: string, door?: string): void {
    if (isCatalogueDoorRow(id)) return
    if (isProviderActionRow(id)) {
      if (!retryNamedCompatRow(id, setNotice)) onSignIn?.(signInFamilyOfRow(id))
      return
    }
    noteModelUse(id, door)
    onSelect(id, models.find(m => m.id === id)?.name ?? id)
    onDone()
  }
  return (
    <MercuryModelPicker
      models={models}
      current={currentRowId}
      ctxPct={null}
      efforts={efforts}
      effort={effort}
      onEffort={handleEffort}
      notice={notice}
      headings={providerHeadingsOf(slotVersion)}
      {...(topGroup !== undefined ? { topGroup } : {})}
      expandRows={group => expandRowsOf(group, betas)}
      onSelect={handleSelect}
      onClose={onDone}
    />
  )
}
