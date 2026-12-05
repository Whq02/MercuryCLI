import * as React from 'react'
import { useState } from 'react'
import { Box, Text, useInput } from '../../../screen/themedRenderer.js'
import { useLoad } from '../../../screen/effects/effects.js'
import { openBrowser } from '../../../platform/host-os/browser.js'
import TextInput from '../../../screen/composer/text-input/TextInput.js'
import { Select } from '../../../screen/select/index.js'
import { useMercuryTokens } from '../../../screen/widgets/useMercuryTokens.js'
import { usePopupCompact } from '../../../screen/overlays/popupFormContext.js'
import { keyPasteGuardNote } from '../../../screen/widgets/faces/keyPasteGuards.js'
import { storeCompatApiKeyLogin } from '../../roads/openaicompat/compatLogin.js'
import { compatKeyEnvName } from '../../roads/openaicompat/compatAccounts.js'
import type { KeyHost } from '../../hosts/keyHost.js'
import {
  ENDPOINT_ACTION_ROWS,
  ENDPOINT_REMOVE_ROWS,
  UNNAMED_CONFIRM_ROWS,
  compatCardHostOf,
  endpointRemoveLine,
  hostAddressRows,
  hostCardBack,
  hostCardChoose,
  hostCardKeyPage,
  hostCardConfirm,
  hostCardLines,
  hostCardPicksAddress,
  hostCardPrompt,
  hostCardRun,
  hostCardStart,
  hostCardSubmit,
  removeEndpoint,
  type HostCardMove,
} from './compatCardWords.js'

type Result = { ok: boolean; receipt: string }

export function CompatConnect({ name, onResult, onBack }: {
  name: string
  onResult: (result: Result) => void
  onBack: () => void
}): React.ReactNode {
  const host = compatCardHostOf(name)
  return host !== undefined ? <HostKeyCard host={host} onResult={onResult} onBack={onBack} /> : <EndpointCard name={name} onResult={onResult} onBack={onBack} />
}

function HostKeyCard({ host, onResult, onBack }: { host: KeyHost; onResult: (result: Result) => void; onBack: () => void }): React.ReactNode {
  const tokens = useMercuryTokens()
  const { compact } = usePopupCompact()
  const [start] = useState(() => hostCardStart(host))
  const [state, setState] = useState(start.state)
  const [value, setValue] = useState(start.draft)
  const [cursor, setCursor] = useState(start.draft.length)
  const apply = (move: HostCardMove | null): void => {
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
    if (move.next !== undefined) void hostCardRun(move.state).then(apply)
  }
  useLoad(signal => {
    const page = hostCardKeyPage(state)
    if (page === null) return
    setState(current => ({ ...current, page: 'asked' }))
    void openBrowser(page).then(opened => {
      if (opened && !signal.aborted) setState(current => current.page === 'asked' ? { ...current, page: 'opened' } : current)
    })
  }, [state.step])
  useInput((_input, key) => {
    if (key.escape && state.step !== 'storing' && !hostCardPicksAddress(state) && state.step !== 'confirm') apply(hostCardBack(state))
  })
  const submit = (raw: string): void => {
    const guard = state.step === 'key' && raw.trim() ? keyPasteGuardNote(raw.trim(), { stores: `the key for ${host.label}` }) : null
    if (guard !== null) {
      setState({ ...state, note: guard })
      return
    }
    apply(hostCardSubmit(state, raw))
  }
  const prompt = hostCardPrompt(state)
  return <Box flexDirection="column" gap={compact ? 0 : 1} paddingX={compact ? 0 : 1}>
    {hostCardLines(state).map(line => <Text key={line}>{line}</Text>)}
    {hostCardPicksAddress(state) ? <Select options={hostAddressRows(host)} defaultFocusValue={state.address} onChange={address => apply(hostCardChoose(state, address))} onCancel={() => apply(hostCardBack(state))} /> : null}
    {state.step === 'confirm' ? <Select options={[...UNNAMED_CONFIRM_ROWS]} onChange={choice => apply(hostCardConfirm(state, choice))} onCancel={() => apply(hostCardBack(state))} /> : null}
    {prompt !== null ? (
      <Box>
        <Text>{prompt}</Text>
        <TextInput value={value} onChange={setValue} onSubmit={submit} {...(state.step === 'key' ? { mask: '*' } : {})} columns={48} cursorOffset={cursor} onChangeCursorOffset={setCursor} />
      </Box>
    ) : null}
    {state.note !== null ? <Text color={tokens.warning}>{state.note}</Text> : null}
    {compact ? null : <Text dimColor>esc back</Text>}
  </Box>
}

function EndpointCard({ name, onResult, onBack }: { name: string; onResult: (result: Result) => void; onBack: () => void }): React.ReactNode {
  const tokens = useMercuryTokens()
  const { compact } = usePopupCompact()
  const [step, setStep] = useState<'action' | 'key' | 'remove'>('action')
  const [value, setValue] = useState('')
  const [cursor, setCursor] = useState(0)
  const [note, setNote] = useState<string | null>(null)
  const [storing, setStoring] = useState(false)
  useInput((_input, key) => {
    if (key.escape && step === 'key' && !storing) setStep('action')
  })
  const submit = (raw: string): void => {
    if (storing || !raw.trim()) return
    const guard = keyPasteGuardNote(raw.trim(), { stores: `the key for endpoint ${name}` })
    if (guard !== null) { setNote(guard); return }
    setStoring(true)
    void storeCompatApiKeyLogin(name, raw).then(outcome => {
      setValue('')
      if (!outcome.stored) { setStoring(false); setNote(outcome.receipt); return }
      onResult(outcome)
    })
  }
  if (step !== 'key') {
    return <Box flexDirection="column" gap={compact ? 0 : 1} paddingX={compact ? 0 : 1}>
      <Text>{step === 'remove' ? endpointRemoveLine(name) : `Endpoint ${name}`}</Text>
      {step === 'remove'
        ? <Select options={[...ENDPOINT_REMOVE_ROWS]} onChange={choice => (choice === 'remove' ? void removeEndpoint(name).then(onResult) : setStep('action'))} onCancel={() => setStep('action')} />
        : <Select options={[...ENDPOINT_ACTION_ROWS]} onChange={choice => setStep(choice === 'remove' ? 'remove' : 'key')} onCancel={onBack} />}
      {note !== null ? <Text color={tokens.warning}>{note}</Text> : null}
    </Box>
  }
  return <Box flexDirection="column" gap={compact ? 0 : 1} paddingX={compact ? 0 : 1}>
    <Text>Endpoint {name} — API key</Text>
    {compact ? null : <Text>Stored for this endpoint only, auth-scoped (mode 600). {compatKeyEnvName(name)} wins over the store.</Text>}
    <Box><Text>Key: </Text><TextInput value={value} onChange={setValue} onSubmit={submit} mask="*" columns={48} cursorOffset={cursor} onChangeCursorOffset={setCursor} /></Box>
    {storing ? <Text dimColor>Storing the key and reading the model list…</Text> : null}
    {note !== null ? <Text color={tokens.warning}>{note}</Text> : null}
    {compact ? null : <Text dimColor>esc back</Text>}
  </Box>
}
