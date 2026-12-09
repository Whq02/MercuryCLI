import * as React from 'react'
import { LlmHostDialog } from '../llmhost/LlmHostDialog.js'
import { useSettingsPopupFrame } from '../../screen/settings/Settings.js'
import type { LocalCommandResult } from '../catalogue/command.js'
import { openSettingsPopup, type SettingsPopupGeometry } from '../../screen/cockpit/settingsPopup.js'
import { runCloudPanel } from './panelRoad.js'
import { CLOUD_WORDS as words } from './words.js'

const FACE = { reading: words.reading, ended: words.opening, search: words.search, searching: words.searching, refresh: words.refresh }

function CloudPopupBody({ geometry }: { geometry: SettingsPopupGeometry }): React.ReactNode {
  const frame = useSettingsPopupFrame()
  return <LlmHostDialog width={geometry.inner} rowBudget={geometry.rowBudget} road={runCloudPanel} face={FACE} onLine={frame.setLine} onHint={frame.setHint} onOwnsEscape={frame.setOwnsEscape} onClose={frame.close} />
}

export const call = async (): Promise<LocalCommandResult> => {
  openSettingsPopup({
    view: 'cloud',
    width: hostColumns => hostColumns,
    rows: 33,
    line: words.opening,
    hint: words.hint,
    bodyOwnsEscape: true,
    body: geometry => <CloudPopupBody geometry={geometry} />,
  })
  return { type: 'skip' }
}
