import * as React from 'react'
import { MercuryModelPicker, type ModelChoice } from './MercuryModelPicker.js'
import { getSdkBetas } from '../../../boot/process-state/processState.js'
import { useSetAppStateMaybe } from '../../../screen/app-state/AppState.js'
import { getEngineModel } from '../../../models/catalogue/engineModel.js'
import { settleModelSelection } from '../../../models/catalogue/modelTransition.js'
import { getModelOptions, isCatalogueDoorRow, isProviderActionRow, signInFamilyOfRow } from '../../../models/catalogue/modelOptions.js'
import { nextBirthModel, setNextSessionFacts } from '../../../daemon/switchboard/bootBirthFacts.js'
import { type EffortValue, getDisplayedEffortLabel, getEffortEnvOverride, getInitialEffortSetting, modelSupportsEffort, selectableEffortLevels, toPersistableEffort, unpinAllLaunchEffort } from '../../../models/effort/effort.js'
import { updateSettingsForSource } from '../../../platform/settings/settings.js'
import { flagEnv } from '../../../platform/substrate/flagRegistry.js'
import { useCatalogueEpoch } from '../../../screen/model-picker/useCatalogueEpoch.js'
import { persistModelChoice } from '../persistModelChoice.js'
import { useCatalogueRefreshOnOpen } from './roads.js'
import { providerHeadingsOf } from './headings.js'
import { resolveCurrentRowId, modelChoiceOf, expandRowsOf, seatGroupOf, orderedModelChoices, noteModelUse, retryNamedCompatRow } from './rows.js'

export function MercuryModelDefaultPicker({ onDone, onSignIn }: { onDone: () => void; onSignIn?: (family: string | undefined) => void }): React.ReactNode {
  const setAppState = useSetAppStateMaybe()
  useCatalogueEpoch()
  const betas = getSdkBetas()
  const model = nextBirthModel() ?? getEngineModel()
  const efforts = modelSupportsEffort(model) ? [...selectableEffortLevels(model)] : []
  const [effort, setEffort] = React.useState<string>(() => getDisplayedEffortLabel(model, getInitialEffortSetting()))
  const [slotVersion] = React.useState(0)
  const [notice, setNotice] = React.useState<string | undefined>(undefined)
  useCatalogueRefreshOnOpen(setNotice)
  const options = getModelOptions()
  const listedModels: ModelChoice[] = options.map(opt => modelChoiceOf(opt, betas))
  const currentRowId = resolveCurrentRowId(listedModels, model)
  const models = orderedModelChoices(listedModels, currentRowId)
  const topGroup = seatGroupOf(listedModels, currentRowId)
  function handleEffort(mode: string): void {
    const persistable = toPersistableEffort(mode as EffortValue)
    if (persistable === undefined) return
    const { error } = updateSettingsForSource('userSettings', { engine: { effort: persistable } })
    if (error) {
      setNotice(`Could not save the effort level: ${error.message}`)
      return
    }
    unpinAllLaunchEffort()
    setNextSessionFacts({ effort: null })
    setEffort(mode)
    const override = getEffortEnvOverride()
    setNotice(override !== undefined && override !== persistable
      ? `Saved ${persistable} as your default, but MERCURY_EFFORT_LEVEL=${flagEnv('MERCURY_EFFORT_LEVEL') ?? ''} overrides this session — clear it to let ${persistable} take over.`
      : undefined)
    setAppState?.(prev => ({ ...prev, effortValue: persistable }))
  }
  function handleSelect(id: string, door?: string): void {
    if (isCatalogueDoorRow(id)) return
    if (isProviderActionRow(id)) {
      if (!retryNamedCompatRow(id, setNotice)) onSignIn?.(signInFamilyOfRow(id))
      return
    }
    const saved = persistModelChoice(id)
    if (saved.outcome !== 'saved' && saved.outcome !== 'session') {
      setNotice(saved.sentence)
      return
    }
    noteModelUse(id, door)
    setNextSessionFacts({ model: null })
    if (setAppState !== null) {
      setAppState(prev => {
        const settled = settleModelSelection(prev, id, {
          turnActive: prev.foregroundTurnActive || prev.pendingModelSwitch !== null,
        })
        return settled.patch === null ? prev : { ...prev, ...settled.patch }
      })
    }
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
