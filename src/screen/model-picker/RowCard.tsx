import * as React from 'react'
import { Text } from '../themedRenderer.js'
import { AMBER, FAINT, IVORY, SAND, TEAL } from '../theme/mercuryPalette.js'
import type { MercuryThemeTokens } from '../theme/mercuryTokens.js'

export type CardTone = 'faint' | 'ivory' | 'teal' | 'amber' | 'info' | 'failure' | 'secondary' | 'accent' | 'sand'
export type CardLine = readonly { text: string; tone: CardTone; bold?: boolean }[]

export function cardInk(tone: CardTone, tokens: MercuryThemeTokens, accent: string): string {
  switch (tone) {
    case 'faint':
      return FAINT
    case 'ivory':
      return IVORY
    case 'teal':
      return TEAL
    case 'amber':
      return AMBER
    case 'sand':
      return SAND
    case 'info':
      return tokens.info
    case 'failure':
      return tokens.failureText
    case 'secondary':
      return tokens.textSecondary
    case 'accent':
      return accent
  }
}

export function RowCard({ lines, tokens, accent }: { lines: readonly CardLine[]; tokens: MercuryThemeTokens; accent: string }): React.ReactNode {
  return lines.map((line, at) => (
    <Text key={at} wrap="truncate-end">
      {line.map((seg, k) => (
        <Text key={k} color={cardInk(seg.tone, tokens, accent)} bold={seg.bold === true}>
          {seg.text}
        </Text>
      ))}
    </Text>
  ))
}
