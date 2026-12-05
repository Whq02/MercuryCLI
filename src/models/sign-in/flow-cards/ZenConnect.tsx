import * as React from 'react'
import { useState } from 'react'
import { Box, Text, useInput } from '../../../screen/themedRenderer.js'
import TextInput from '../../../screen/composer/text-input/TextInput.js'
import { useMercuryTokens } from '../../../screen/widgets/useMercuryTokens.js'
import { storeZenApiKeyLogin } from '../../roads/zen/zenLogin.js'
import { keyPasteGuardNote } from '../../../screen/widgets/faces/keyPasteGuards.js'
import { useKeyPageLine } from './keyPage.js'
import { KeyCardTitle } from './KeyCardTitle.js'
import { usePopupCompact } from '../../../screen/overlays/popupFormContext.js'

export const ZEN_CONNECT_BILLING_LINE = 'One key reaches every model the gateway lists, at the vendor\'s pay-as-you-go prices; an OpenCode Go plan on the same key bills its own base.'
export const ZEN_CONNECT_STORE_LINE = 'Checked on the usage endpoint first (a refused key is never stored); stored auth-scoped (mode 600), never logged. OPENCODE_API_KEY wins over the store.'

export function ZenConnect({ onResult, onBack }: {
  onResult: (result: { ok: boolean; receipt: string }) => void
  onBack: () => void
}): React.ReactNode {
  const tokens = useMercuryTokens()
  const { compact } = usePopupCompact()
  const pageLine = useKeyPageLine('zen')
  const [value, setValue] = useState('')
  const [cursor, setCursor] = useState(0)
  const [note, setNote] = useState<string | null>(null)
  const [storing, setStoring] = useState(false)
  useInput((_input, key) => { if (key.escape && !storing) onBack() })
  const submit = (raw: string): void => {
    if (storing) return
    const key = raw.trim()
    if (!key) return
    const guard = keyPasteGuardNote(key, { stores: 'an OpenCode Zen API key (sk-…)' })
    if (guard !== null) { setNote(guard); return }
    setStoring(true)
    void storeZenApiKeyLogin(key).then(outcome => {
      if (!outcome.stored) { setStoring(false); setNote(outcome.receipt); return }
      onResult({ ok: outcome.ok, receipt: outcome.receipt })
    })
  }
  return (
    <Box flexDirection="column" gap={compact ? 0 : 1} paddingX={compact ? 0 : 1}>
      <KeyCardTitle family="zen" short="Zen key">Connect OpenCode Zen — API key</KeyCardTitle>
      {compact ? null : <Text>{pageLine}</Text>}
      {compact ? null : <Text>{ZEN_CONNECT_BILLING_LINE}</Text>}
      {compact ? null : <Text>{ZEN_CONNECT_STORE_LINE}</Text>}
      <Box>
        <Text>Key: </Text>
        <TextInput value={value} onChange={setValue} onSubmit={submit} mask="*" columns={48} cursorOffset={cursor} onChangeCursorOffset={setCursor} />
      </Box>
      {storing ? <Text dimColor>Checking the key with OpenCode Zen…</Text> : null}
      {note !== null ? <Text color={tokens.warning}>{note}</Text> : null}
      {compact ? null : <Text dimColor>esc back</Text>}
    </Box>
  )
}

export default ZenConnect
