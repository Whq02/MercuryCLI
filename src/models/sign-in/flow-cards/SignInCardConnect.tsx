import * as React from 'react'
import { useRef, useState } from 'react'
import { useLoad } from '../../../screen/effects/effects.js'
import { Box, Text, useInput } from '../../../screen/themedRenderer.js'
import TextInput from '../../../screen/composer/text-input/TextInput.js'
import { Select } from '../../../screen/select/index.js'
import { openBrowser } from '../../../platform/host-os/browser.js'
import { useMercuryTokens } from '../../../screen/widgets/useMercuryTokens.js'
import { usePopupCompact } from '../../../screen/overlays/popupFormContext.js'
import { signInCard, signInCardLegend, signInCardLines, type SignInCard, type SignInCardView } from '../slot/card.js'
import type { SignIn } from '../slot/signIn.js'
import { SignInCopyLine, useSignInCopy } from './SignInCopyLine.js'

export function SignInCardConnect({ signIn, onResult, onBack }: {
  signIn: SignIn
  onResult: (result: { ok: boolean; receipt: string }) => void
  onBack: () => void
}): React.ReactNode {
  const tokens = useMercuryTokens()
  const { compact } = usePopupCompact()
  const card = useRef<SignInCard | null>(null)
  const [view, setView] = useState<SignInCardView | null>(null)
  const [value, setValue] = useState('')
  const [cursor, setCursor] = useState(0)
  const copying = useSignInCopy()
  useLoad(signal => {
    const started = signInCard(signIn, url => void openBrowser(url), next => {
      if (signal.aborted) return
      if (next.done === undefined) setView(next)
      else if (next.done.stopped) onBack()
      else onResult(next.done)
    })
    card.current = started
    setView(started.view())
    signal.addEventListener('abort', () => started.stop(), { once: true })
  }, [signIn])
  const leave = (): void => {
    card.current?.stop()
    onBack()
  }
  const submit = (raw: string): void => {
    if (card.current?.answer(raw) !== true) return
    setValue('')
    setCursor(0)
  }
  useInput((input, key, event) => {
    if (key.escape && view?.asking?.choices === undefined) {
      leave()
      return
    }
    if (input === 'c' && !key.ctrl && !key.meta && view?.page?.waits === true && value === '') {
      event.stopImmediatePropagation()
      copying.copy(view.page.url)
    }
  })
  if (view === null) return null
  const asking = view.asking
  return (
    <Box flexDirection="column" gap={compact ? 0 : 1} paddingX={compact ? 0 : 1}>
      <Text bold color={tokens.accent} wrap="truncate-end">{view.title}</Text>
      {signInCardLines(view).map((line, index) => <Text key={index} wrap="wrap" {...(line === view.page?.url ? { color: tokens.info } : {})}>{line}</Text>)}
      {asking !== undefined ? <Text wrap="wrap">{asking.label}</Text> : null}
      {asking?.choices !== undefined ? <Select options={[...asking.choices]} onChange={submit} onCancel={leave} /> : null}
      {asking !== undefined && asking.choices === undefined ? (
        <TextInput value={value} onChange={setValue} onSubmit={submit} {...(asking.secret ? { mask: '*' } : {})} columns={48} cursorOffset={cursor} onChangeCursorOffset={setCursor} />
      ) : null}
      {asking?.hint !== undefined && !compact ? <Text color={tokens.textMuted} wrap="wrap">{asking.hint}</Text> : null}
      <SignInCopyLine said={copying} />
      {compact ? null : <Text dimColor>{signInCardLegend(view, value.length)}</Text>}
    </Box>
  )
}
