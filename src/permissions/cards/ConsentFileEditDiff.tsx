
import * as React from 'react'
import { useState } from 'react'
import { useTerminalSize } from '../../screen/fullscreen-layout/useTerminalSize.js'
import { useKeybinding } from '../../screen/keys/useKeybinding.js'
import { EditDiff } from '../../screen/tool-views/kit/EditDiff.js'
import { consentBodyBudget, consentContentWidth } from './consentBodyBudget.js'

type Edit = { old_string?: string; new_string?: string; replace_all?: boolean }

export function ConsentFileEditDiff({
  file_path,
  edits,
}: {
  file_path: string
  edits: Edit[]
}): React.ReactNode {
  const { columns, rows } = useTerminalSize()
  const [expanded, setExpanded] = useState(false)
  useKeybinding('confirm:toggleFullPreview', () => setExpanded(prev => !prev), {
    context: 'Confirmation',
  })
  return (
    <EditDiff
      file_path={file_path}
      edits={edits}
      availableWidth={consentContentWidth(columns)}
      consentBudget={expanded ? null : consentBodyBudget(rows)}
    />
  )
}
