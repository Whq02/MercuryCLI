import * as React from 'react'
import { useContext } from 'react'
import { useClaim } from '../../screen/effects/effects.js'
import { ScreenInstanceContext } from '../../screen/renderer/elements/ScreenInstanceContext.js'
import { useKeybinding } from '../../screen/keys/useKeybinding.js'
import { armComposerSeed } from '../../screen/cockpit/composerSeed.js'
import { armPermissionFocus } from '../rules/permissionFocus.js'
import type { Tool } from '../../tools/kit/tool.js'
import type { AssistantMessage } from '../../engine/message-shapes/message.js'
import type { ContentBlockParam } from '../../engine/message-shapes/wire.js'
import type { PermissionUpdate } from '../rules/permissions.js'
import type { PermissionDecision } from '../rules/permissionResult.js'
import { BASH_TOOL_NAME } from '../../tools/kit/names/bash.js'
import { MONITOR_TOOL_NAME } from '../../tools/kit/names/monitor.js'
import { POWERSHELL_TOOL_NAME } from '../../tools/kit/names/powershell.js'
import { WEB_FETCH_TOOL_NAME } from '../../tools/kit/names/webFetch.js'
import { CHANGESET_TOOL_NAME } from '../../tools/kit/names/changeSet.js'
import { EDIT_TOOL_NAME } from '../../tools/kit/names/edit.js'
import { WRITE_TOOL_NAME } from '../../tools/kit/names/write.js'
import { READ_TOOL_NAME } from '../../tools/kit/names/read.js'
import { GLOB_TOOL_NAME } from '../../tools/kit/names/glob.js'
import { GREP_TOOL_NAME } from '../../tools/kit/names/grep.js'
import { NOTEBOOK_EDIT_TOOL_NAME } from '../../tools/kit/names/notebookEdit.js'
import { SKILL_TOOL_NAME } from '../../tools/kit/names/skill.js'
import { BROWSER_TOOL_NAME } from '../../tools/kit/names/browser.js'
import { APOLLO_REVIEW_TOOL_NAME } from '../../tools/kit/names/apolloReview.js'
import { ASK_USER_QUESTION_TOOL_NAME } from '../../tools/kit/names/askUserQuestion.js'
import { RECORD_CONVENTION_TOOL_NAME } from '../../tools/kit/names/recordConvention.js'
import { GIT_TOOL_NAME } from '../../tools/kit/names/git.js'
import { CORRECT_TOOL_NAME, RETAIN_TOOL_NAME } from '../../tools/kit/names/memory.js'
import { ApolloReviewPermissionRequest } from './apollo-review/ApolloReviewPermissionRequest.js'
import { isMemoryRuleCard, MemoryRulePermissionRequest } from './memory-rule/MemoryRulePermissionRequest.js'
import { QuestionPermissionRequest } from './ask-user-question/QuestionPermissionRequest.js'
import { ChangeSetPermissionRequest } from './change-set/ChangeSetPermissionRequest.js'
import { BashPermissionRequest, MonitorPermissionRequest } from './bash/ShellPermissionRequest.js'
import { PowerShellPermissionRequest } from './powershell/PowerShellPermissionRequest.js'
import { FallbackPermissionRequest } from './FallbackPermissionRequest.js'
import { useKeysHeldUntilFirstPaint } from './cardArrival.js'
import { MediaPermissionRequest } from './MediaPermissionRequest.js'
import { mediaGenerationKind } from '../../integrations/media/generation.js'
import { FileEditPermissionRequest } from './file-edit/FileEditPermissionRequest.js'
import { FileWritePermissionRequest } from './file-write/FileWritePermissionRequest.js'
import { FilesystemPermissionRequest } from './filesystem/FilesystemPermissionRequest.js'
import { NotebookEditPermissionRequest } from './notebook-edit/NotebookEditPermissionRequest.js'
import { RecordConventionPermissionRequest } from './record-convention/RecordConventionPermissionRequest.js'
import { GitPermissionRequest } from './git/GitPermissionRequest.js'
import { SkillPermissionRequest } from './skill/SkillPermissionRequest.js'
import { WebFetchPermissionRequest } from './web-fetch/WebFetchPermissionRequest.js'
import { BrowserPermissionRequest } from './browser/BrowserPermissionRequest.js'
import { ComputerPermissionRequest } from './computer/ComputerPermissionRequest.js'
import { COMPUTER_TOOL_NAME } from '../../integrations/desktop/toolName.js'
import { Box, Text } from '../../screen/themedRenderer.js'
import { truncateToLines } from '../../platform/text/strings.js'
import { ConsentBodyText } from './ConsentBodyText.js'
import { PermissionDialog } from './PermissionDialog.js'
import { PermissionPrompt, type PermissionPromptOption } from './PermissionPrompt.js'
import type { ExternalSeatPermissionAsk } from './externalSeatAsk.js'

import type { ToolUseContext } from '../../tools/kit/tool.js'

export type ToolUseConfirm<Input = Record<string, unknown>> = {
  assistantMessage: AssistantMessage
  tool: Tool
  description: string
  input: Input
  toolUseContext: ToolUseContext
  toolUseID: string
  permissionResult: PermissionDecision
  permissionPromptStartTimeMs: number
  cwd?: string
  crewmate?: string
  onUserInteraction: () => void
  onAbort: () => void
  onDismissCheckmark?: () => void
  onAllow: (
    updatedInput: Input,
    permissionUpdates: PermissionUpdate[],
    feedback?: string,
    contentBlocks?: ContentBlockParam[],
  ) => void | Promise<void>
  onReject: (
    feedback?: string,
    contentBlocks?: ContentBlockParam[],
  ) => void | Promise<void>
  recheckPermission: () => Promise<void>
}

export type PermissionRequestProps<Input = Record<string, unknown>> = {
  toolUseConfirm: ToolUseConfirm<Input>
  toolUseContext: ToolUseContext
  onDone: () => void
  onReject: () => void
  verbose: boolean
}


function usePermissionCardShell(onInterrupt: () => void, armSeed: boolean): void {
  useKeybinding('app:interrupt', onInterrupt, { context: 'Confirmation' })
  useClaim(() => armPermissionFocus(), [])
  const ink = useContext(ScreenInstanceContext)
  useClaim(() => ink?.registerArrowKeyOwner(() => true), [ink])
  useKeysHeldUntilFirstPaint()
  useClaim(() => (armSeed ? armComposerSeed() : undefined), [armSeed])
}

export function ExternalSeatPermissionRequest({
  ask,
  onDone,
}: {
  ask: ExternalSeatPermissionAsk
  onDone: () => void
}): React.ReactNode {
  const handleCancel = (): void => {
    onDone()
    ask.onCancel()
  }

  usePermissionCardShell(handleCancel, false)
  const kindTag = (kind: ExternalSeatPermissionAsk['options'][number]['kind']): string => {
    switch (kind) {
      case 'allow_once':
        return '[allow once]'
      case 'allow_always':
        return '[allow always]'
      case 'reject_once':
        return '[deny once]'
      case 'reject_always':
        return '[deny always]'
    }
  }

  const options: PermissionPromptOption<string>[] = ask.options.map(opt => ({
    value: opt.optionId,
    label: `${kindTag(opt.kind)} ${opt.name}`,
  }))
  const handleSelect = (optionId: string): void => {
    onDone()
    ask.onSelect(optionId)
  }

  const headerLine = ask.toolKind ? `${ask.toolKind}: ${ask.title}` : ask.title

  return (
    <PermissionDialog
      title={`${ask.displayName} permission`}
      crewmate={`△ ${ask.displayName} (${ask.adapterKind})`}
    >
      <Box flexDirection="column">
        <ConsentBodyText text={headerLine} />
        {ask.targets.length > 0 ? (
          <ConsentBodyText text={ask.targets.join('\n')} />
        ) : null}
        {ask.detail ? (
          <Text dimColor>{truncateToLines(ask.detail, 3)}</Text>
        ) : null}
        <Text dimColor>
          {`${ask.displayName} runs its own tools outside Mercury's tool runner.`}
        </Text>
        <PermissionPrompt
          options={options}
          onSelect={handleSelect}
          onCancel={handleCancel}
        />
      </Box>
    </PermissionDialog>
  )
}

export function PermissionRequest(props: PermissionRequestProps): React.ReactNode {
  const { toolUseConfirm, onDone, onReject } = props

  usePermissionCardShell(
    () => {
      onDone()
      onReject()
      toolUseConfirm.onReject()
    },
    toolUseConfirm.tool.name !== ASK_USER_QUESTION_TOOL_NAME,
  )
  const tool = toolUseConfirm.tool
  const key = toolUseConfirm.toolUseID
  const mediaKind = mediaGenerationKind(tool)
  if (mediaKind) return <MediaPermissionRequest key={key} {...props} kind={mediaKind} />

  if (tool.name === EDIT_TOOL_NAME) return <FileEditPermissionRequest key={key} {...props} />
  if (tool.name === CHANGESET_TOOL_NAME) return <ChangeSetPermissionRequest key={key} {...props} />
  if (tool.name === WRITE_TOOL_NAME) return <FileWritePermissionRequest key={key} {...props} />
  if (tool.name === BASH_TOOL_NAME) return <BashPermissionRequest key={key} {...props} />
  if (tool.name === MONITOR_TOOL_NAME) return <MonitorPermissionRequest key={key} {...props} />
  if (tool.name === POWERSHELL_TOOL_NAME) return <PowerShellPermissionRequest key={key} {...props} />
  if (tool.name === WEB_FETCH_TOOL_NAME) return <WebFetchPermissionRequest key={key} {...props} />
  if (tool.name === BROWSER_TOOL_NAME) return <BrowserPermissionRequest key={key} {...props} />
  if (tool.name === COMPUTER_TOOL_NAME) return <ComputerPermissionRequest key={key} {...props} />
  if (tool.name === NOTEBOOK_EDIT_TOOL_NAME) return <NotebookEditPermissionRequest key={key} {...props} />
  if (tool.name === RECORD_CONVENTION_TOOL_NAME) return <RecordConventionPermissionRequest key={key} {...props} />
  if ((tool.name === CORRECT_TOOL_NAME || tool.name === RETAIN_TOOL_NAME) && isMemoryRuleCard(toolUseConfirm)) return <MemoryRulePermissionRequest key={key} {...props} />
  if (tool.name === GIT_TOOL_NAME) return <GitPermissionRequest key={key} {...props} />
  if (tool.name === APOLLO_REVIEW_TOOL_NAME) return <ApolloReviewPermissionRequest key={key} {...props} />
  if (tool.name === SKILL_TOOL_NAME) return <SkillPermissionRequest key={key} {...props} />
  if (tool.name === ASK_USER_QUESTION_TOOL_NAME) {
    return <QuestionPermissionRequest key={key} {...props} />
  }
  if (tool.name === GLOB_TOOL_NAME || tool.name === GREP_TOOL_NAME || tool.name === READ_TOOL_NAME) {
    return <FilesystemPermissionRequest key={key} {...props} />
  }
  return <FallbackPermissionRequest key={key} {...props} />
}
