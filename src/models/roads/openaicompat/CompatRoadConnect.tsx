import * as React from 'react'
import { useState } from 'react'
import { Box, Text, useInput } from '../../../screen/themedRenderer.js'
import TextInput from '../../../screen/composer/text-input/TextInput.js'
import { useMercuryTokens } from '../../../screen/widgets/useMercuryTokens.js'
import { keyPasteGuardNote } from '../../../screen/widgets/faces/keyPasteGuards.js'
import { useKeyPageLine } from '../../sign-in/flow-cards/keyPage.js'
import { KeyCardTitle } from '../../sign-in/flow-cards/KeyCardTitle.js'
import type { KeyFamilyValue } from '../../sign-in/flow-cards/loginFamilyRows.js'
import { usePopupCompact } from '../../../screen/overlays/popupFormContext.js'

export interface CompatRoadConnectProps {
  onResult: (result: { ok: boolean; receipt: string }) => void
  onBack: () => void
}

interface CompatRoadCard {
  family: Exclude<KeyFamilyValue, 'gemini'>
  short: string
  title: string
  stores: string
  lines: readonly string[]
  storing?: string
  store: (key: string) => Promise<{ ok: boolean; stored: boolean; receipt: string }>
}

export function CompatRoadConnect({ road, onResult, onBack }: CompatRoadConnectProps & { road: CompatRoadCard }): React.ReactNode {
  const tokens = useMercuryTokens()
  const { compact } = usePopupCompact()
  const pageLine = useKeyPageLine(road.family)
  const [value, setValue] = useState('')
  const [cursor, setCursor] = useState(0)
  const [note, setNote] = useState<string | null>(null)
  const [storing, setStoring] = useState(false)
  useInput((_input, key) => { if (key.escape && !storing) onBack() })
  const submit = (raw: string): void => {
    if (storing) return
    const key = raw.trim()
    if (!key) return
    const guard = keyPasteGuardNote(key, { stores: road.stores })
    if (guard !== null) { setNote(guard); return }
    setStoring(true)
    void road.store(key).then(outcome => {
      if (!outcome.stored) { setStoring(false); setNote(outcome.receipt); return }
      onResult({ ok: outcome.ok, receipt: outcome.receipt })
    })
  }
  return (
    <Box flexDirection="column" gap={compact ? 0 : 1} paddingX={compact ? 0 : 1}>
      <KeyCardTitle family={road.family} short={road.short}>{road.title}</KeyCardTitle>
      {compact ? null : <Text>{pageLine}</Text>}
      {compact ? null : road.lines.map(line => <Text key={line}>{line}</Text>)}
      <Box>
        <Text>Key: </Text>
        <TextInput value={value} onChange={setValue} onSubmit={submit} mask="*" columns={48} cursorOffset={cursor} onChangeCursorOffset={setCursor} />
      </Box>
      {storing && road.storing !== undefined ? <Text dimColor>{road.storing}</Text> : null}
      {note !== null ? <Text color={tokens.warning}>{note}</Text> : null}
      {compact ? null : <Text dimColor>esc back</Text>}
    </Box>
  )
}
