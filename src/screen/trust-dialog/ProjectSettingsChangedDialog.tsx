import * as React from 'react'
import { useState } from 'react'
import { Box, Text, useInput } from '../themedRenderer.js'
import { useTerminalSize } from '../fullscreen-layout/useTerminalSize.js'
import { useMercuryTokens } from '../widgets/useMercuryTokens.js'
import { useOpenEventGate } from '../widgets/useOpenEventGate.js'
import { escapeControlCharacters } from '../../platform/text/hiddenCodePoints.js'
import type { ConsentChange } from '../../platform/settings/projectConsent.js'

const CHOICES = ['Use these settings', 'Keep the approved settings'] as const

export function ProjectSettingsChangedDialog({ folder, changes, onDone }: { folder: string; changes: readonly ConsentChange[]; onDone(approved: boolean): void }): React.ReactNode {
  const tokens = useMercuryTokens()
  const { rows } = useTerminalSize()
  const pastOpenEvent = useOpenEventGate()
  const [cursor, setCursor] = useState<number | null>(null)
  const lines = changes.flatMap(change => change.rows)
  const fits = lines.length + CHOICES.length + 4 <= rows
  useInput((_input, key, event) => {
    if (key.escape) {
      event.stopImmediatePropagation()
      onDone(false)
      return
    }
    if (!fits) return
    if (key.upArrow || key.downArrow) {
      event.stopImmediatePropagation()
      setCursor(at => (at === null ? (key.downArrow ? 0 : CHOICES.length - 1) : Math.max(0, Math.min(CHOICES.length - 1, at + (key.downArrow ? 1 : -1)))))
    } else if (key.return) {
      event.stopImmediatePropagation()
      if (pastOpenEvent() && cursor !== null) onDone(cursor === 0)
    }
  })
  return (
    <Box flexDirection="column">
      <Text bold color={tokens.textPrimary}>{`Project settings changed · ${escapeControlCharacters(folder)}`}</Text>
      {fits ? (
        <>
          <Text color={tokens.textSecondary}>These are not the settings you approved. Nothing below applies until you say so; the approved ones keep applying.</Text>
          {lines.map((line, index) => <Text key={index} color={tokens.textSecondary}>{line}</Text>)}
          {CHOICES.map((choice, index) => <Text key={choice} color={cursor === index ? tokens.textPrimary : tokens.textSecondary} bold={cursor === index}>{cursor === index ? '› ' : '  '}{choice}</Text>)}
          <Text color={tokens.textMuted}>↑↓ choose · ↵ continue · esc keeps the approved settings</Text>
        </>
      ) : (
        <Text color={tokens.warning} wrap="wrap">Enlarge the terminal to see every change before approving · esc keeps the approved settings</Text>
      )}
    </Box>
  )
}
