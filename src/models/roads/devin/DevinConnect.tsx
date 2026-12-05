import * as React from 'react'
import { useRef, useState } from 'react'
import { useLoad } from '../../../screen/effects/effects.js'
import { Box, Text, useInput } from '../../../screen/themedRenderer.js'
import TextInput from '../../../screen/composer/text-input/TextInput.js'
import { Select } from '../../../screen/select/index.js'
import { SignInCopyLine, useSignInCopy } from '../../sign-in/flow-cards/SignInCopyLine.js'
import { useMercuryTokens } from '../../../screen/widgets/useMercuryTokens.js'
import { keyPasteGuardNote } from '../../../screen/widgets/faces/keyPasteGuards.js'
import { usePopupCompact } from '../../../screen/overlays/popupFormContext.js'
import { signInRowsInto } from '../../sign-in/slot/rows.js'
import { DEVIN_ENV_KEY, beginDevinConnect, type DevinConnectHandles } from './devinAccounts.js'
import {
  DEVIN_CONNECT_CANCELLED_RECEIPT,
  DEVIN_CONNECT_INTRO,
  DEVIN_CONNECT_ROWS,
  DEVIN_CONNECT_STOPPED_RECEIPT,
  DEVIN_HEADLESS_WORDS,
  devinConnectFailedReceipt,
  finishDevinConnect,
  storeDevinApiKeyLogin,
} from './devinLogin.js'

export function DevinConnect({ onResult, onSignIn }: { onResult: (result: { ok: boolean; receipt: string }) => void; onSignIn: (row: `sign-in/${string}`) => void }): React.ReactNode {
  const tokens = useMercuryTokens()
  const { compact } = usePopupCompact()
  const [leg, setLeg] = useState<'choice' | 'browser' | 'headless' | 'key'>('choice')
  const [paste, setPasteState] = useState('')
  const pasteRef = useRef('')
  const setPaste = (next: string): void => {
    pasteRef.current = next
    setPasteState(next)
  }
  const [cursorOffset, setCursorOffset] = useState(0)
  const [exchanging, setExchanging] = useState(false)
  const [listenerNote, setListenerNote] = useState<string | undefined>(undefined)
  const [authorizeUrl, setAuthorizeUrl] = useState<string | undefined>(undefined)
  const copying = useSignInCopy()
  const handlesRef = useRef<DevinConnectHandles | undefined>(undefined)
  const settledRef = useRef(false)

  const settle = (receipt: string, ok = false): void => {
    if (settledRef.current) return
    settledRef.current = true
    onResult({ ok, receipt })
  }

  useLoad(signal => {
    if (leg !== 'browser' && leg !== 'headless') return
    const handles = beginDevinConnect({
      mode: leg,
      onListenerIssue: message => {
        if (!signal.aborted) setListenerNote(message)
      },
      onAuthorizeUrl: address => {
        if (!signal.aborted) setAuthorizeUrl(address)
      },
    })
    handlesRef.current = handles
    if (handles.authorizeUrl !== '') setAuthorizeUrl(handles.authorizeUrl)
    handles.result
      .then(async ref => {
        const outcome = await finishDevinConnect(ref)
        settle(outcome.receipt, outcome.ok)
      })
      .catch(error => settle(devinConnectFailedReceipt(error)))
    return () => {
      handlesRef.current = undefined
      handles.cancel('cancelled from the connect surface')
    }
  }, [leg])

  useInput((input, key, event) => {
    if (leg === 'choice') return
    if (key.escape) {
      if (leg === 'key') {
        setLeg('choice')
        return
      }
      handlesRef.current?.cancel('cancelled from the connect surface')
      settle(DEVIN_CONNECT_STOPPED_RECEIPT)
      return
    }
    if (input === 'c' && !key.ctrl && !key.meta && leg !== 'key' && pasteRef.current === '' && !exchanging && authorizeUrl) {
      event.stopImmediatePropagation()
      copying.copy(authorizeUrl)
    }
  })

  const submitPaste = (raw: string): void => {
    const value = raw.trim()
    if (!value) return
    setExchanging(true)
    handlesRef.current?.completeWithRedirect(value)
  }

  if (leg === 'choice') {
    return (
      <Box flexDirection="column" paddingX={compact ? 0 : 1} gap={compact ? 0 : 1}>
        <Text bold color={tokens.accent} wrap="truncate-end">
          Connect Devin
        </Text>
        {compact ? null : <Text color={tokens.textSecondary}>{DEVIN_CONNECT_INTRO}</Text>}
        <Select
          options={[...DEVIN_CONNECT_ROWS, ...signInRowsInto('devin')]}
          onChange={value => (value.startsWith('sign-in/') ? onSignIn(value as `sign-in/${string}`) : setLeg(value === 'browser' ? 'browser' : value === 'headless' ? 'headless' : 'key'))}
          onCancel={() => settle(DEVIN_CONNECT_CANCELLED_RECEIPT)}
        />
      </Box>
    )
  }

  if (leg === 'key') {
    return <DevinKeyLeg onResult={settle} />
  }

  return (
    <Box flexDirection="column" paddingX={compact ? 0 : 1}>
      {compact ? null : (
        <Text bold color={tokens.accent}>
          Connect Devin ({leg === 'browser' ? 'browser sign-in' : 'headless code'})
        </Text>
      )}
      {compact && !exchanging ? null : (
        <Text color={tokens.textSecondary}>
          {exchanging
            ? 'Exchanging the authorization code — Devin returns the sign-in…'
            : leg === 'browser'
              ? 'A browser window should be opening. Sign in to Devin and the loopback listener completes automatically.'
              : DEVIN_HEADLESS_WORDS}
        </Text>
      )}
      {listenerNote ? <Text color={tokens.warning}>{listenerNote}</Text> : null}
      {authorizeUrl && !exchanging ? (
        <>
          {compact ? null : <Text color={tokens.textMuted}>{leg === 'browser' ? 'If nothing opened, visit:' : 'URL:'}</Text>}
          <Text color={tokens.info} wrap={compact && copying.copyNote === null ? 'truncate-end' : 'wrap'}>
            {authorizeUrl}
          </Text>
          <Box>
            <Text color={tokens.textMuted}>{leg === 'browser' ? 'or paste the redirected URL: ' : 'paste the code: '}</Text>
            <TextInput value={paste} onChange={setPaste} onSubmit={submitPaste} cursorOffset={cursorOffset} onChangeCursorOffset={setCursorOffset} columns={48} />
          </Box>
        </>
      ) : null}
      <SignInCopyLine said={copying} />
      <Text color={tokens.textMuted}>c copies the URL · ESC cancels.</Text>
    </Box>
  )
}

function DevinKeyLeg({ onResult }: { onResult: (receipt: string, ok?: boolean) => void }): React.ReactNode {
  const tokens = useMercuryTokens()
  const { compact } = usePopupCompact()
  const [key, setKey] = useState('')
  const [cursor, setCursor] = useState(0)
  const [note, setNote] = useState<string | null>(null)
  const [storing, setStoring] = useState(false)
  const submit = (raw: string): void => {
    const value = raw.trim()
    if (!value) return
    const guard = keyPasteGuardNote(value, { stores: 'a Devin API key' })
    if (guard !== null) {
      setNote(guard)
      return
    }
    setStoring(true)
    void storeDevinApiKeyLogin(value).then(outcome => {
      if (!outcome.stored) {
        setStoring(false)
        setNote(outcome.receipt)
        return
      }
      onResult(outcome.receipt, outcome.ok)
    })
  }
  return (
    <Box flexDirection="column" gap={compact ? 0 : 1} paddingX={compact ? 0 : 1}>
      {compact ? (
        <Text bold color={tokens.accent} wrap="truncate-end">Devin key · esc back</Text>
      ) : (
        <Text>
          Paste your Devin API key. Stored auth-scoped (mode 600), never logged; a {DEVIN_ENV_KEY} env var always wins over the store.
        </Text>
      )}
      <Box>
        <Text>Key: </Text>
        <TextInput value={key} onChange={setKey} onSubmit={submit} mask="*" columns={48} cursorOffset={cursor} onChangeCursorOffset={setCursor} />
      </Box>
      {storing ? <Text dimColor>Storing and reading the model list…</Text> : null}
      {note !== null ? <Text color={tokens.warning}>{note}</Text> : null}
      {compact ? null : <Text dimColor>esc back</Text>}
    </Box>
  )
}
