import * as React from 'react'
import { Box, Text } from '../themedRenderer.js'
import { MessageResponse } from './kit/MessageResponse.js'
import type { Theme } from '../theme/theme.js'
import {
  CREWMATE_REJECT_MESSAGE,
  CREWMATE_REJECT_MESSAGE_WITH_REASON_PREFIX,
  REJECT_MESSAGE,
  REJECT_MESSAGE_WITH_REASON_PREFIX,
  unwrapToolUseError,
} from '../../engine/message-shapes/rejectionText.js'
import {
  ASK_USER_QUESTION_TOOL_META,
  DISCUSS_OPTION_LABEL,
  lookupFor,
} from '../../tools/kit/meta/askUserQuestion.js'
import type { Output } from '../../tools/ask-question/AskUserQuestionTool.js'
import type { ToolView } from './contract.js'

function isDeclineErrorText(error: unknown): boolean {
  if (typeof error !== 'string') return false
  const unwrapped = unwrapToolUseError(error)
  return (
    unwrapped.startsWith(REJECT_MESSAGE) ||
    unwrapped.startsWith(REJECT_MESSAGE_WITH_REASON_PREFIX) ||
    unwrapped.startsWith(CREWMATE_REJECT_MESSAGE) ||
    unwrapped.startsWith(CREWMATE_REJECT_MESSAGE_WITH_REASON_PREFIX)
  )
}

function AnsweredQuestionsCard({
  entries,
}: {
  entries: Array<[string, string]>
}): React.ReactElement {
  return (
    <Box flexDirection="column" marginTop={1}>
      <Text>User answered Mercury&apos;s questions:</Text>
      <MessageResponse>
        <Box flexDirection="column">
          {entries.map(([question, answer]) => (
            <Text key={question} color={'inactive' as keyof Theme}>
              · {question} → {answer}
            </Text>
          ))}
        </Box>
      </MessageResponse>
    </Box>
  )
}

export const askUserQuestionToolView: ToolView<Record<string, unknown>, Output> = {
  name: ASK_USER_QUESTION_TOOL_META.name,
  userFacingName: ASK_USER_QUESTION_TOOL_META.userFacingName,
  renderToolUseMessage: () => null,
  renderToolUseProgressMessage: () => null,
  renderToolResultMessage(output: Output): React.ReactNode {
    const answers = output.answers ?? {}
    const discussionId =
      output.outcome?.kind === 'discussion-requested' ? output.outcome.questionId : undefined
    const entries: Array<[string, string]> = []
    const consumedKeys = new Set<string>()
    for (const question of output.questions) {
      if (question.id) consumedKeys.add(question.id)
      if (question.question) consumedKeys.add(question.question)
      if (
        discussionId !== undefined &&
        (question.id === discussionId || question.question === discussionId)
      ) {
        entries.push([question.question, DISCUSS_OPTION_LABEL])
        continue
      }
      const answer = lookupFor(answers, question)
      if (answer !== undefined) {
        entries.push([question.question, answer])
      }
    }
    if (
      discussionId !== undefined &&
      !entries.some(([, value]) => value === DISCUSS_OPTION_LABEL)
    ) {
      entries.push([discussionId, DISCUSS_OPTION_LABEL])
    }
    for (const [key, value] of Object.entries(answers)) {
      if (!consumedKeys.has(key)) {
        entries.push([key, value])
      }
    }
    return <AnsweredQuestionsCard entries={entries} />
  },
  renderToolUseRejectedMessage(): React.ReactNode {
    return <Text dimColor>User declined to answer</Text>
  },
  renderToolUseErrorMessage(error: unknown): React.ReactNode {
    if (!isDeclineErrorText(error)) return null
    return <Text dimColor>User declined to answer</Text>
  },
}
