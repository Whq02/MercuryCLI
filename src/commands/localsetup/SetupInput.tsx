import * as React from 'react'
import { useState } from 'react'
import { useLayoutClaim } from '../../screen/effects/effects.js'
import { Box, Text, useInput } from '../../screen/themedRenderer.js'
import { truncateToWidth } from '../../platform/text/truncate.js'
import { useMercuryTokens } from '../../screen/widgets/useMercuryTokens.js'
import { useOpenEventGate } from '../../screen/widgets/useOpenEventGate.js'
import TextInput from '../../screen/composer/text-input/TextInput.js'

export const SETUP_ADDRESS_WORDS = 'Type the address of a server that is already running; Mercury asks it what it serves and remembers the address, never a key.'
export const SETUP_ADDRESS_PLACEHOLDER = 'http://192.168.1.20:8080'
export const SETUP_FOLDER_PLACEHOLDER = '/Volumes/Drive/models'
const SETUP_INPUT_KEYS = '↵ takes it · esc back to the list'

export function SetupInput({ said, placeholder, width, onHint, onSubmit, onBack }: { said: string; placeholder: string; width: number; onHint: (hint: string | null) => void; onSubmit: (text: string) => Promise<string | undefined>; onBack: () => void }): React.ReactNode {
  const tokens = useMercuryTokens()
  const pastOpenEvent = useOpenEventGate()
  const [text, setText] = useState('')
  const [cursor, setCursor] = useState(0)
  const [refused, setRefused] = useState<string | undefined>(undefined)
  const [busy, setBusy] = useState(false)
  useLayoutClaim(() => {
    onHint(SETUP_INPUT_KEYS)
    return () => onHint(null)
  }, [onHint])
  useInput((_typed, key, event) => {
    if (!key.escape) return
    event.stopImmediatePropagation()
    onBack()
  })
  const submit = (): void => {
    if (!pastOpenEvent() || busy || text.trim() === '') return
    setBusy(true)
    void onSubmit(text.trim()).then(words => {
      setBusy(false)
      setRefused(words)
    })
  }
  return (
    <Box flexDirection="column" width={width} flexShrink={0}>
      <Text color={tokens.textSecondary} wrap="wrap">{said}</Text>
      <Box height={1} />
      <TextInput value={text} onChange={value => setText(value.replace(/[\r\n\t]+/g, '').slice(0, 400))} onSubmit={submit} focus showCursor multiline={false} disableCursorMovementForUpDownKeys disableEscapeDoublePress disablePageKeyCursorMovement columns={width} cursorOffset={cursor} onChangeCursorOffset={setCursor} placeholder={placeholder} />
      {busy ? <Text color={tokens.info}>{truncateToWidth('asking…', width)}</Text> : refused !== undefined ? <Text color={tokens.warning} wrap="wrap">{refused}</Text> : null}
    </Box>
  )
}
