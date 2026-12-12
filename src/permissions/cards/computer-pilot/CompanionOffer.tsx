import * as React from 'react'
import { Box, Text, useInput } from '../../../screen/themedRenderer.js'
import { PermissionDialog } from '../PermissionDialog.js'
import { useKeysHeldPastFirstPaint } from '../cardArrival.js'
import { deliberateAnswerKey } from '../deliberateAnswerKey.js'

export const COMPANION_OFFER_WORDS = {
  title: 'Computer Pilot',
  question: 'Add a small message bar for when Mercury uses your screen?',
  body: 'It lets you type to Mercury or stop it without coming back to this window. Mercury cannot see it or click it.',
} as const

export function CompanionOffer({ onAnswer }: { readonly onAnswer: (add: boolean) => void }): React.ReactNode {
  useKeysHeldPastFirstPaint()
  const answered = React.useRef(false)
  const answer = (add: boolean): void => {
    if (answered.current) return
    answered.current = true
    onAnswer(add)
  }
  useInput((input, key, event) => {
    if (key.return || (deliberateAnswerKey(key) && (input === 'y' || input === 'Y'))) {
      event.stopImmediatePropagation()
      answer(true)
      return
    }
    if (key.escape || (deliberateAnswerKey(key) && (input === 'n' || input === 'N'))) {
      event.stopImmediatePropagation()
      answer(false)
    }
  })
  return (
    <PermissionDialog title={COMPANION_OFFER_WORDS.title} color="permission">
      <Box flexDirection="column" marginY={1}>
        <Text>{COMPANION_OFFER_WORDS.question}</Text>
        <Text wrap="wrap">{COMPANION_OFFER_WORDS.body}</Text>
      </Box>
      <Box gap={8}>
        <Text>
          <Text bold>[y]</Text> add it · <Text bold>↵</Text> add it
        </Text>
        <Text dimColor>[n] not now · esc not now</Text>
      </Box>
    </PermissionDialog>
  )
}
