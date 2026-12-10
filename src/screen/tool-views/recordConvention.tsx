import React from 'react'
import { MessageResponse } from './kit/MessageResponse.js'
import { Text } from '../themedRenderer.js'
import { truncate } from '../../platform/text/format.js'
import {
  RECORD_CONVENTION_TOOL_META,
  type RecordConventionMetaInput,
} from '../../tools/kit/meta/recordConvention.js'
import type { RecordConventionOutput } from '../../tools/record-convention/RecordConventionTool.js'
import type { ToolView } from './contract.js'

function renderRecordConventionToolUseMessage(
  input: Partial<RecordConventionMetaInput>,
): React.ReactNode {
  return input.rule ? truncate(input.rule, 72, true) : ''
}

function renderRecordConventionResultMessage(
  output: RecordConventionOutput,
): React.ReactNode {
  return (
    <MessageResponse>
      {output.action === 'recorded' || output.action === 'updated' ? (
        <Text>
          {output.action === 'recorded' ? 'Recorded' : 'Merged'} into{' '}
          <Text bold>{output.path?.split(/[\\/]/).pop() ?? 'the estate'}</Text>
          <Text dimColor> · /memory finds it by its words</Text>
        </Text>
      ) : (
        <Text dimColor>{output.detail}</Text>
      )}
    </MessageResponse>
  )
}

export const recordConventionToolView: ToolView<RecordConventionMetaInput, RecordConventionOutput> = {
  name: RECORD_CONVENTION_TOOL_META.name,
  userFacingName: RECORD_CONVENTION_TOOL_META.userFacingName,
  getActivityDescription: RECORD_CONVENTION_TOOL_META.getActivityDescription,
  renderToolUseMessage: renderRecordConventionToolUseMessage,
  renderToolResultMessage: renderRecordConventionResultMessage,
}
