import * as React from 'react'

import { CtrlOToExpand } from '../../messages/CtrlOToExpand.js'
import { ToolCardMeta, toolCardCountColor } from '../../widgets/toolCardMeta.js'
import { useMercuryTokens } from '../../widgets/useMercuryTokens.js'
import { Box, Text } from '../../themedRenderer.js'
import { MessageResponse } from './MessageResponse.js'

function labelForCount(count: number, pluralLabel: string): string {
  if (count !== 1) return pluralLabel
  if (/(?:ches|shes|sses|xes|zes)$/.test(pluralLabel)) return pluralLabel.slice(0, -2)
  return pluralLabel.endsWith('s') ? pluralLabel.slice(0, -1) : pluralLabel
}

type SearchResultSummaryProps = {
  count: number
  label: string
  secondaryCount?: number
  secondaryLabel?: string
  body?: string
  verbose: boolean
  trailer?: string
}

export function SearchResultSummary({
  count,
  label,
  secondaryCount,
  secondaryLabel,
  body,
  verbose,
  trailer,
}: SearchResultSummaryProps): React.ReactNode {
  const tokens = useMercuryTokens()
  const hasBody = Boolean(body)
  const showExpandHint = count > 0 && hasBody && !verbose

  const summary = (
    <Text>
      Found{' '}
      <Text bold color={toolCardCountColor()}>
        {count}
      </Text>{' '}
      {labelForCount(count, label)}
      {secondaryCount !== undefined && secondaryLabel ? (
        <>
          {' '}across{' '}
          <Text bold color={toolCardCountColor()}>
            {secondaryCount}
          </Text>{' '}
          {labelForCount(secondaryCount, secondaryLabel)}
        </>
      ) : null}
      <ToolCardMeta text={trailer} />
      {showExpandHint ? (
        <Text color={tokens.textMuted}>
          {' '}
          <CtrlOToExpand />
        </Text>
      ) : null}
    </Text>
  )

  return (
    <MessageResponse>
      <Box flexDirection="column">
        {summary}
        {verbose && hasBody ? (
          <Box paddingLeft={2}>
            <Text>{body}</Text>
          </Box>
        ) : null}
      </Box>
    </MessageResponse>
  )
}
