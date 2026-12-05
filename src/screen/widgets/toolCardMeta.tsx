
import * as React from 'react'
import { Text } from '../themedRenderer.js'


export function toolCardCountColor(): string | undefined {
  return 'text'
}


export function ToolCardMeta({ text }: { text?: string | null }): React.ReactNode {
  if (!text) return null
  return (
    <Text color="inactive">
      {' · '}
      {text}
    </Text>
  )
}
