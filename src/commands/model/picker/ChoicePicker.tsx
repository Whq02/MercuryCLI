import * as React from 'react'
import { MercuryModelPicker, type ModelChoice } from './MercuryModelPicker.js'
import { getSdkBetas } from '../../../boot/process-state/processState.js'
import { getModelOptions, isCatalogueDoorRow, isProviderActionRow } from '../../../models/catalogue/modelOptions.js'
import { useCatalogueEpoch } from '../../../screen/model-picker/useCatalogueEpoch.js'
import { useCatalogueRefreshOnOpen } from './roads.js'
import { providerHeadingsOf } from './headings.js'
import { modelChoiceOf, expandRowsOf, seatGroupOf, orderedModelChoices, retryNamedCompatRow } from './rows.js'

export function MercuryModelChoicePicker({ leading, current, onSelect, onSignIn, onClose, line, hint, ctxPct = null }: {
  leading?: ModelChoice[]
  current: string
  onSelect: (id: string) => void
  onSignIn?: (id: string) => void
  onClose: () => void
  line?: string
  hint?: string
  ctxPct?: number | null
}): React.ReactNode {
  useCatalogueEpoch()
  const [notice, setNotice] = React.useState<string | undefined>(undefined)
  useCatalogueRefreshOnOpen(setNotice)
  const betas = getSdkBetas()
  const options = getModelOptions().filter(opt => onSignIn !== undefined || !isProviderActionRow(opt.value) || isCatalogueDoorRow(opt.value))
  const catalogue = options.map(opt => modelChoiceOf(opt, betas))
  const models: ModelChoice[] = [...(leading ?? []), ...orderedModelChoices(catalogue, current)]
  const topGroup = seatGroupOf(models, current)
  return (
    <MercuryModelPicker
      models={models}
      current={current}
      ctxPct={ctxPct}
      notice={notice ?? line}
      headings={providerHeadingsOf(0)}
      {...(topGroup !== undefined ? { topGroup } : {})}
      {...(hint !== undefined ? { hint } : {})}
      expandRows={group => expandRowsOf(group, betas)}
      onSelect={id => {
        if (isCatalogueDoorRow(id)) return
        if (isProviderActionRow(id)) {
          if (!retryNamedCompatRow(id, setNotice)) onSignIn?.(id)
          return
        }
        onSelect(id)
      }}
      onClose={onClose}
    />
  )
}
