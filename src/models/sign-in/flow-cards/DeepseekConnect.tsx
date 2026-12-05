import * as React from 'react'
import { useState } from 'react'
import { Box, Text, useInput } from '../../../screen/themedRenderer.js'
import TextInput from '../../../screen/composer/text-input/TextInput.js'
import { useMercuryTokens } from '../../../screen/widgets/useMercuryTokens.js'
import { storeDeepseekApiKeyLogin } from '../../roads/deepseek/deepseekLogin.js'
import { keyPasteGuardNote } from '../../../screen/widgets/faces/keyPasteGuards.js'
import { useKeyPageLine } from './keyPage.js'
import { KeyCardTitle } from './KeyCardTitle.js'
import { usePopupCompact } from '../../../screen/overlays/popupFormContext.js'


export function DeepseekConnect({
  onResult,
  onBack,
}: {
  onResult: (result: { ok: boolean; receipt: string }) => void
  onBack: () => void
}): React.ReactNode {
  const tokens = useMercuryTokens()
  const { compact } = usePopupCompact()
  const pageLine = useKeyPageLine('deepseek')
  const [value, setValue] = useState('')
  const [cursor, setCursor] = useState(0)
  const [note, setNote] = useState<string | null>(null)
  const [storing, setStoring] = useState(false)
  useInput((_input, key) => {
    if (key.escape && !storing) onBack()
  })
  const submit = (raw: string): void => {
    const key = raw.trim()
    if (!key) return
    const guard = keyPasteGuardNote(key, { stores: 'a DeepSeek API key' })
    if (guard !== null) {
      setNote(guard)
      return
    }
    setStoring(true)
    void storeDeepseekApiKeyLogin(key).then(outcome => {
      if (!outcome.stored) {
        setStoring(false)
        setNote(outcome.receipt)
        return
      }
      onResult({ ok: outcome.ok, receipt: outcome.receipt })
    })
  }
  return (
    <Box flexDirection="column" gap={compact ? 0 : 1} paddingX={compact ? 0 : 1}>
      <KeyCardTitle family="deepseek" short="DeepSeek key">Connect DeepSeek — API key</KeyCardTitle>
      {compact ? null : <Text>{pageLine}</Text>}
      {compact ? null : (
        <Text>
          DeepSeek signs in with API keys only. Stored auth-scoped (mode 600), never logged; a DEEPSEEK_API_KEY
          env var always wins over the store.
        </Text>
      )}
      <Box>
        <Text>Key: </Text>
        <TextInput
          value={value}
          onChange={setValue}
          onSubmit={submit}
          mask="*"
          columns={48}
          cursorOffset={cursor}
          onChangeCursorOffset={setCursor}
        />
      </Box>
      {storing ? <Text dimColor>Checking the key against the DeepSeek balance endpoint…</Text> : null}
      {note !== null ? <Text color={tokens.warning}>{note}</Text> : null}
      {compact ? null : <Text dimColor>esc back</Text>}
    </Box>
  )
}

export default DeepseekConnect
