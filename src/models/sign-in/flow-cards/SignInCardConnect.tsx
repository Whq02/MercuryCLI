import * as React from 'react'
import { useRef, useState } from 'react'
import { useLoad } from '../../../screen/effects/effects.js'
import { Box, Text, useInput } from '../../../screen/themedRenderer.js'
import wrapText from '../../../screen/renderer/wrap-text.js'
import { useTerminalSize } from '../../../screen/fullscreen-layout/useTerminalSize.js'
import TextInput from '../../../screen/composer/text-input/TextInput.js'
import { Select } from '../../../screen/select/index.js'
import { openBrowser } from '../../../platform/host-os/browser.js'
import { useMercuryTokens } from '../../../screen/widgets/useMercuryTokens.js'
import { usePopupCompact } from '../../../screen/overlays/popupFormContext.js'
import { signInCard, signInCardLegend, signInCardLines, type SignInCard, type SignInCardView } from '../slot/card.js'
import type { SignIn } from '../slot/signIn.js'
import { SignInCopyLine, useSignInCopy } from './SignInCopyLine.js'

export function SignInCardConnect({ signIn, room, onResult, onBack }: {
  signIn: SignIn
  room?: number
  onResult: (result: { ok: boolean; receipt: string }) => void
  onBack: () => void
}): React.ReactNode {
  const tokens = useMercuryTokens()
  const { compact } = usePopupCompact()
  const { columns } = useTerminalSize()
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
  const waits = view.page?.waits === true
  const titled = !compact || view.note === undefined
  const width = Math.max(1, columns - (compact ? 0 : 2))
  const tall = (words: string): number => wrapText(words, width, 'wrap').split('\n').length
  const whole = signInCardLines(view)
  const parts = [...(titled ? [1] : []), ...whole.map(tall), ...(asking === undefined ? [] : [tall(asking.label), asking.choices?.length ?? 1, ...(asking.hint === undefined ? [] : [tall(asking.hint)])]), 1]
  const packed = parts.reduce((rows, part) => rows + part, 0)
  const brief = waits && (compact || (room !== undefined && packed + 1 > room))
  const tight = compact || waits || (room !== undefined && packed + parts.length - 1 > room)
  return (
    <Box flexDirection="column" gap={tight ? 0 : 1} paddingX={compact ? 0 : 1}>
      {titled ? <Text bold color={tokens.accent} wrap="truncate-end">{view.title}</Text> : null}
      {(brief ? signInCardLines(view, true) : whole).map((line, index) => (
        <Text key={index} wrap={brief && line === view.page?.url && copying.copyNote === null ? 'truncate-end' : 'wrap'} {...(line === view.page?.url ? { color: tokens.info } : {})}>{line}</Text>
      ))}
      {asking !== undefined ? <Text wrap="wrap">{asking.label}</Text> : null}
      {asking?.choices !== undefined ? <Select options={[...asking.choices]} onChange={submit} onCancel={leave} /> : null}
      {asking !== undefined && asking.choices === undefined ? (
        <TextInput value={value} onChange={setValue} onSubmit={submit} {...(asking.secret ? { mask: '*' } : {})} columns={48} cursorOffset={cursor} onChangeCursorOffset={setCursor} />
      ) : null}
      {asking?.hint !== undefined && !compact ? <Text color={tokens.textMuted} wrap="wrap">{asking.hint}</Text> : null}
      <SignInCopyLine said={copying} />
      {compact && !waits ? null : <Text dimColor>{signInCardLegend(view, value.length)}</Text>}
    </Box>
  )
}
