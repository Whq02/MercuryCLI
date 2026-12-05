import * as React from 'react'
import { useState } from 'react'
import { Box, Text, useInput } from '../../../screen/themedRenderer.js'
import TextInput from '../../../screen/composer/text-input/TextInput.js'
import { Select } from '../../../screen/select/index.js'
import { useMercuryTokens } from '../../../screen/widgets/useMercuryTokens.js'
import { usePopupCompact } from '../../../screen/overlays/popupFormContext.js'
import {
  ADD_ENDPOINT_START,
  UNNAMED_CONFIRM_ROWS,
  addEndpointBack,
  addEndpointConfirm,
  addEndpointHeading,
  addEndpointInfoLines,
  addEndpointPrompt,
  addEndpointRun,
  addEndpointSubmit,
  type AddEndpointMove,
} from './compatCardWords.js'

export function CompatAddConnect({ onResult, onBack }: {
  onResult: (result: { ok: boolean; receipt: string }) => void
  onBack: () => void
}): React.ReactNode {
  const tokens = useMercuryTokens()
  const { compact } = usePopupCompact()
  const [state, setState] = useState(ADD_ENDPOINT_START)
  const [value, setValue] = useState('')
  const [cursor, setCursor] = useState(0)

  const apply = (move: AddEndpointMove | null): void => {
    if (move === null) {
      onBack()
      return
    }
    if (move.done !== undefined) {
      onResult(move.done)
      return
    }
    setState(move.state)
    setValue(move.draft)
    setCursor(move.draft.length)
    if (move.next !== undefined) void addEndpointRun(move.state, move.next).then(apply)
  }

  useInput((_input, key) => {
    if (!key.escape || state.step === 'reading' || state.step === 'writing') return
    apply(addEndpointBack(state))
  })

  const prompt = addEndpointPrompt(state.step)
  return <Box flexDirection="column" gap={compact ? 0 : 1} paddingX={compact ? 0 : 1}>
    <Text>{addEndpointHeading(state)}</Text>
    {addEndpointInfoLines(state, value).map(line => <Text key={line}>{line}</Text>)}
    {prompt !== null ? (
      <Box>
        <Text>{prompt}</Text>
        <TextInput value={value} onChange={setValue} onSubmit={raw => apply(addEndpointSubmit(state, raw))} {...(state.step === 'key' ? { mask: '*' } : {})} columns={48} cursorOffset={cursor} onChangeCursorOffset={setCursor} />
      </Box>
    ) : null}
    {state.step === 'confirm' ? <Select options={[...UNNAMED_CONFIRM_ROWS]} onChange={choice => apply(addEndpointConfirm(state, choice))} onCancel={() => apply(addEndpointBack(state))} /> : null}
    {state.note !== null ? <Text color={tokens.warning}>{state.note}</Text> : null}
    {compact ? null : <Text dimColor>esc back</Text>}
  </Box>
}
