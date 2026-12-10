import * as React from 'react'
import { useState } from 'react'
import { Box, Text, useInput, wrapText } from '../../screen/themedRenderer.js'
import { useTerminalSize } from '../../screen/fullscreen-layout/useTerminalSize.js'
import { useMercuryTokens } from '../../screen/widgets/useMercuryTokens.js'
import type { CloudSeatCardPlan } from './seatAsk.js'

export function CloudSeatAskCard({
  plan,
  onDecision,
}: {
  readonly plan: CloudSeatCardPlan
  readonly onDecision: (approved: boolean) => void
}): React.ReactNode {
  const tokens = useMercuryTokens()
  const { columns, rows } = useTerminalSize()
  const [cursor, setCursor] = useState<-1 | 0 | 1>(-1)
  const innerWidth = Math.max(24, columns - 6)
  const wrappedTitle = wrapText(plan.title, innerWidth, 'wrap').split('\n')
  const wrappedSub = wrapText(plan.subtitle, innerWidth, 'wrap').split('\n')
  const wrappedLines = plan.lines.flatMap(line => wrapText(line, innerWidth, 'wrap').split('\n'))
  const neededRows = wrappedTitle.length + wrappedSub.length + wrappedLines.length + 7
  const fitsWhole = rows >= neededRows

  useInput((_input, key, event) => {
    if (key.escape || (key.ctrl && _input === 'c')) {
      event.stopImmediatePropagation()
      onDecision(false)
      return
    }
    if (!fitsWhole) return
    if (key.downArrow) {
      event.stopImmediatePropagation()
      setCursor(prev => (prev === -1 ? 0 : prev === 0 ? 1 : 0))
      return
    }
    if (key.upArrow) {
      event.stopImmediatePropagation()
      setCursor(prev => (prev === -1 ? 1 : prev === 1 ? 0 : 1))
      return
    }
    if (key.return) {
      event.stopImmediatePropagation()
      if (cursor === 0) onDecision(true)
      else if (cursor === 1) onDecision(false)
    }
  })

  if (!fitsWhole) {
    return (
      <Box flexDirection="column" borderStyle="round" borderColor={tokens.warning} paddingX={1}>
        <Text bold color={tokens.warning}>{plan.title}</Text>
        <Text color={tokens.textSecondary}>Enlarge the terminal to see the full setup plan before confirming · esc closes</Text>
      </Box>
    )
  }

  return (
    <Box flexDirection="column" borderStyle="round" borderColor={tokens.focus} paddingX={1}>
      <Text bold color={tokens.textPrimary}>{plan.title}</Text>
      <Text color={tokens.textSecondary}>{plan.subtitle}</Text>
      <Box flexDirection="column" marginY={1}>
        {plan.lines.map((line, index) => (
          <Text key={index} color={tokens.textPrimary} wrap="wrap">{line}</Text>
        ))}
      </Box>
      <Text bold={cursor === 0} color={cursor === 0 ? tokens.focus : tokens.textPrimary}>
        {cursor === 0 ? '❯ ' : '  '}{plan.yesLabel}
      </Text>
      <Text bold={cursor === 1} color={cursor === 1 ? tokens.focus : tokens.textSecondary}>
        {cursor === 1 ? '❯ ' : '  '}{plan.cancelLabel}
      </Text>
      <Box marginTop={1}>
        <Text color={tokens.textMuted}>{plan.legend}</Text>
      </Box>
    </Box>
  )
}
