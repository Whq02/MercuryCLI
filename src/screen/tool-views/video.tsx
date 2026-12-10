import React from 'react'
import { pathToFileURL } from 'node:url'
import { Box, Text } from '../themedRenderer.js'
import Link from '../renderer/elements/Link.js'
import { WithCardTone } from '../widgets/toolCardGrammar.js'
import { FAINT } from '../theme/mercuryPalette.js'
import { FallbackToolUseErrorMessage } from './kit/FallbackToolUseErrorMessage.js'
import type { VideoInput, VideoOutput } from '../../integrations/video-shapes/types.js'
import type { ToolResultBlockParam } from '../../engine/message-shapes/wire.js'
import { VIDEO_TOOL_META } from '../../tools/kit/meta/video.js'
import type { ToolView } from './contract.js'

function VideoToolResult({ output }: { output: VideoOutput }): React.ReactNode {
  return (
    <WithCardTone state={output.outcome}>
      {({ glyph, tone }) => (
        <Box flexDirection="column">
          <Text color={tone}>{glyph} Video</Text>
          {output.result.split('\n').map((line, index) => (
            <Text key={index} color={FAINT}>
              {'  '}
              {line}
            </Text>
          ))}
          {output.framePath ? (
            <Text>
              {'  '}
              <Link url={pathToFileURL(output.framePath).href} fallback={output.framePath}>
                Open frame at 1s
              </Link>
            </Text>
          ) : null}
        </Box>
      )}
    </WithCardTone>
  )
}

export const videoToolView: ToolView<Partial<VideoInput>, VideoOutput> = {
  name: VIDEO_TOOL_META.name,
  userFacingName: VIDEO_TOOL_META.userFacingName,
  renderToolUseMessage: input => input?.prompt ?? 'Generate video',
  renderToolUseErrorMessage(
    result: ToolResultBlockParam['content'],
    options: { verbose: boolean },
  ) {
    return <FallbackToolUseErrorMessage result={result} verbose={options.verbose} />
  },
  renderToolResultMessage: (output: VideoOutput) => <VideoToolResult output={output} />,
}
