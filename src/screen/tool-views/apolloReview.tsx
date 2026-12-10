import * as React from 'react'
import { Box, Text } from '../themedRenderer.js'
import { GLYPH } from '../theme/glyphs.js'
import { useMercuryTokens } from '../widgets/useMercuryTokens.js'
import { FilePathLink } from './kit/FilePathLink.js'
import { MessageResponse } from './kit/MessageResponse.js'
import { getDisplayPath } from '../../platform/files/file.js'
import { APOLLO_REVIEW_TOOL_META } from '../../tools/kit/meta/apolloReview.js'
import type { Output } from '../../tools/apollo-review/ApolloReviewTool.js'
import type { ToolView } from './contract.js'

export function ApolloReviewCard({
  summary,
  blockers,
  specFiles,
  runNote,
}: {
  summary: string
  blockers: readonly string[]
  specFiles: readonly string[]
  runNote?: string
}): React.ReactElement {
  const tokens = useMercuryTokens()
  const clean = blockers.length === 0
  return (
    <Box flexDirection="column">
      <Text>
        <Text color={tokens.accent}>{GLYPH.modeApollo}</Text>{' '}
        <Text bold color={tokens.textPrimary}>
          Apollo pre-flight review
        </Text>
      </Text>
      <Box marginLeft={2} flexDirection="column">
        <Text color={tokens.textSecondary} wrap="wrap">
          {summary}
        </Text>
        <Box marginTop={1} flexDirection="column">
          {clean ? (
            <Text color={tokens.success}>No blockers — the spec is ready to build.</Text>
          ) : (
            <>
              <Text color={tokens.warning}>
                {blockers.length === 1 ? '1 blocker remains:' : `${blockers.length} blockers remain:`}
              </Text>
              {blockers.map(blocker => (
                <Text key={blocker} color={tokens.textSecondary} wrap="wrap">
                  <Text color={tokens.warning}>· </Text>
                  {blocker}
                </Text>
              ))}
            </>
          )}
        </Box>
        {specFiles.length > 0 ? (
          <Box marginTop={1} flexDirection="column">
            <Text color={tokens.textInstruction}>The spec, in plain language:</Text>
            {specFiles.map(file => (
              <Text key={file} color={tokens.textMuted}>
                {'  '}
                <FilePathLink filePath={file}>{getDisplayPath(file)}</FilePathLink>
              </Text>
            ))}
          </Box>
        ) : null}
        {runNote ? (
          <Box marginTop={1}>
            <Text color={tokens.textInstruction}>
              Run it: <Text color={tokens.textSecondary}>{runNote}</Text>
            </Text>
          </Box>
        ) : null}
      </Box>
    </Box>
  )
}

function SettledLine({ output }: { output: Output }): React.ReactElement {
  const tokens = useMercuryTokens()
  if (output.blockers.length > 0) {
    return (
      <Text color={tokens.textMuted}>
        The build waits until the blockers are settled.
      </Text>
    )
  }
  if (output.interviewContinues) {
    return (
      <Text color={tokens.textInstruction}>
        Not yet — the interview continues with more questions.
      </Text>
    )
  }
  return (
    <Text color={tokens.success}>
      Build approved — continuing under {output.buildModeTitle ?? 'the build posture'}.
    </Text>
  )
}

function renderToolResultMessage(output: Output): React.ReactNode {
  if (!output) return null
  return (
    <MessageResponse>
      <Box flexDirection="column">
        <ApolloReviewCard
          summary={output.summary}
          blockers={output.blockers}
          specFiles={output.specFiles}
          runNote={output.runNote}
        />
        <Box marginLeft={2} marginTop={1}>
          <SettledLine output={output} />
        </Box>
      </Box>
    </MessageResponse>
  )
}

function renderToolUseRejectedMessage(): React.ReactNode {
  return <Text dimColor>Build not started — the user held the review.</Text>
}

export const apolloReviewToolView: ToolView<Record<string, unknown>, Output> = {
  name: APOLLO_REVIEW_TOOL_META.name,
  userFacingName: APOLLO_REVIEW_TOOL_META.userFacingName,
  renderToolUseMessage: () => null,
  renderToolResultMessage,
  renderToolUseRejectedMessage,
}
