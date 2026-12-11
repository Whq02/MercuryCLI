import { getCwd } from '../../../platform/files/cwd.js'
import { getInstructionSliceForProfile } from '../../../sessions/instructions/instructionFiles.js'
import { isInstructionProfile, resolveRequestedInstructionProfile } from '../../../sessions/instructions/profile.js'
import type { InstructionProfile } from '../../../sessions/instruction-contracts/contracts.js'
import { INSTRUCTIONS_CONTEXT_KEY } from '../../../engine/attachments/userContextReminder.js'
import type { Message } from '../../../engine/message-shapes/message.js'
import type { AgentId } from '../../../sessions/transcripts/ids.js'
import type { Tool, ToolUseContext } from '../../kit/tool.js'
import type { MCPServerConnection } from '../../../integrations/mcp-shapes/mcpServerRecords.js'
import { getSystemContext, getUserContext, isInstructionDiscoveryDisabled } from '../../../engine/requestContext.js'
import { createFileStateCacheWithSizeLimit } from '../../../platform/files/fileStateCache.js'
import { registerAgentHooks } from '../../../integrations/event-hooks/registerFrontmatterHooks.js'
import { fireHooks } from '../../../integrations/event-hooks/fire.js'
import { hasHooksFor } from '../../../integrations/event-hooks/matching.js'
import { hookMayMeetCopy, worktreeHoldOf } from './worktreeReadiness.js'
import { HOOK_EVENTS } from '../../../integrations/event-hooks/contract.js'
import { hookRowsOfResult } from '../../../integrations/event-hooks/rows.js'
import { createAttachmentMessage } from '../../../engine/attachments/attachments.js'
import { logForDebugging } from '../../../platform/logs/debugLog.js'
import { contractLine } from '../structuredResult.js'
import { errorMessage } from '../../../platform/errors/errors.js'
import { passedOver } from '../../../platform/errors/passedOver.js'
import { createHookContextMessage, extractTextContent } from '../../../engine/messages/messages.js'
import { getCrewmateTranscriptPath, readCrewmateMetadata, registerCrewmateTranscriptDestination, writeCrewmateMetadata } from '../../../sessions/transcripts/sessionStorage.js'
import { swarmBrief } from '../../../crew/board/seam.js'
import { promptTierOf } from '../../../engine/system-prompt/promptTier.js'
import { asSystemPrompt } from '../../../engine/system-prompt/systemPromptType.js'
import { isRestrictedToExtensionsOnly, isSourceAdminTrusted } from '../../../platform/settings/extensionOnlyPolicy.js'
import type { MercuryCrewmateSeat } from '../../../engine/system-prompt/mercuryContract.js'
import type { AgentDefinition } from '../../../crew/agents/agentDefinition.js'
import type { StrictToolAsk } from '../../../models/roads/toolRules.js'
import { REVIEW_BRIEF } from '../reviewerPolicy.js'
import { CODE_MODE_WORDS } from '../../../engine/system-prompt/codeMode.js'
import { codeModeOfSession } from '../../../sessions/transcripts/writer.js'
import { EVAL_TOOL_NAME } from '../../kit/names/eval.js'
import { crewmatePostureOf, crewmateToolsOf, childContextOf, runStartRecordOf } from './setup.js'
import { type CrewmateRun, sdkStatusOf } from './watch.js'
import type { connectCrewmateMcpServers, landCrewmateTranscriptRows, resolveCrewmateEffort, RecoveryAccountant, RunCrewmateParams } from '../runCrewmate.js'

type PrepareNeeds = Pick<RunCrewmateParams, 'lane' | 'name' | 'description' | 'override' | 'agentDefinition' | 'instructionProfileOverride' | 'toolUseContext' | 'isAsync' | 'canShowPermissionPrompts' | 'allowedTools' | 'effortOverride' | 'useExactTools' | 'promptMessages' | 'cwd' | 'availableTools' | 'structuredOutputSpec' | 'worktreePath' | 'thinkingConfigOverride' | 'querySource' | 'contentReplacementState' | 'seatHolder' | 'onWait' | 'preserveToolUseResults' | 'onTurnProgress' | 'onCacheSafeParams' | 'model' | 'launchedAt'> & {
  agentId: AgentId
  abortController: AbortController
  slimAgentGateOn: () => boolean
  withoutInstructionBlob: (context: { [k: string]: string }) => { [k: string]: string }
  readOnlyScout: boolean
  resolveAgentEffort: typeof resolveCrewmateEffort
  hookScope: { sessionId: string; crewmateId: AgentId }
  resolvedAgentModel: string
  rootSetAppState: ToolUseContext['setAppState']
  preloadSkills: (definition: AgentDefinition, toolUseContext: ToolUseContext) => Promise<Message[]>
  connectAgentMcpServers: typeof connectCrewmateMcpServers
  mcp: { clients: MCPServerConnection[]; tools: Tool[]; cleanup: () => Promise<void> }
  reviewReceipt: string | undefined
  buildAgentSystemPrompt: (definition: AgentDefinition, toolUseContext: ToolUseContext, resolvedAgentModel: string, enabledToolNames: ReadonlySet<string>, agentId: AgentId, seat: MercuryCrewmateSeat) => Promise<string[]>
  seat: MercuryCrewmateSeat
  isFork: boolean
  readFileState: ReturnType<typeof createFileStateCacheWithSizeLimit>
  childContextRef: { current: ToolUseContext | undefined }
  agentKind: NonNullable<RunCrewmateParams['agentKind']>
  run: CrewmateRun
  accountant: RecoveryAccountant
  touchThrough: (declaredMs: number) => void
  initialMessages: Message[]
  landAgentTranscriptRows: typeof landCrewmateTranscriptRows
  resolvedEffort: ReturnType<typeof resolveCrewmateEffort>
  strictTool: StrictToolAsk | undefined
}

export async function prepareCrewmateRun({ agentId, name, description, abortController, override, agentDefinition, slimAgentGateOn, withoutInstructionBlob, instructionProfileOverride, readOnlyScout, toolUseContext, isAsync, canShowPermissionPrompts, allowedTools, effortOverride, useExactTools, resolveAgentEffort, hookScope, promptMessages, resolvedAgentModel, cwd, rootSetAppState, preloadSkills, connectAgentMcpServers, mcp, availableTools, structuredOutputSpec, reviewReceipt, worktreePath, buildAgentSystemPrompt, seat, thinkingConfigOverride, isFork, querySource, readFileState, contentReplacementState, childContextRef, agentKind, seatHolder, onWait, preserveToolUseResults, run, onTurnProgress, accountant, touchThrough, initialMessages, onCacheSafeParams, landAgentTranscriptRows, model, launchedAt, lane, resolvedEffort, strictTool }: PrepareNeeds) {
  let userContext = override?.userContext ?? (await getUserContext())
  const systemContext = { ...(override?.systemContext ?? (await getSystemContext())) }

  if (
    agentDefinition.omitProjectInstructions &&
    slimAgentGateOn() &&
    !override?.userContext
  ) {
    userContext = withoutInstructionBlob(userContext)
  }

  const sessionResolution = resolveRequestedInstructionProfile()
  const requestedProfile =
    (instructionProfileOverride &&
    isInstructionProfile(instructionProfileOverride)
      ? instructionProfileOverride
      : undefined) ??
    agentDefinition.instructionProfile ??
    sessionResolution.profile
  let instructionCapture:
    | { profile: InstructionProfile; digest: string }
    | undefined
  if (
    !agentDefinition.omitProjectInstructions &&
    !isInstructionDiscoveryDisabled() &&
    isInstructionProfile(requestedProfile)
  ) {
    if (requestedProfile !== sessionResolution.profile) {
      try {
        const slice = await getInstructionSliceForProfile(requestedProfile)
        if (override?.userContext === undefined) {
          userContext = { ...userContext }
          if (slice.instructionPrompt) {
            userContext[INSTRUCTIONS_CONTEXT_KEY] = slice.instructionPrompt
          } else {
            userContext = withoutInstructionBlob(userContext)
          }
        }
        instructionCapture = {
          profile: requestedProfile,
          digest: slice.bundle.bundleDigest,
        }
      } catch (error) {
        logForDebugging(
          `runAgent: instruction slice for '${requestedProfile}' failed: ${errorMessage(error)}`,
        )
      }
    } else {
      instructionCapture = { profile: requestedProfile, digest: '' }
    }
  }

  if (readOnlyScout) {
    for (const key of Object.keys(systemContext)) {
      if (/gitstatus/i.test(key)) delete systemContext[key]
    }
  }

  const { posture, agentGetAppState } = crewmatePostureOf({ toolUseContext, agentDefinition, isAsync, canShowPermissionPrompts, allowedTools, effortOverride, useExactTools, resolveAgentEffort })

  const hookContextMessages: Message[] = []
  try {
    if (agentDefinition.hooks !== undefined || HOOK_EVENTS.some(event => hookMayMeetCopy(event) && hasHooksFor(event, hookScope, toolUseContext.getAppState()))) await worktreeHoldOf({ agentId, abortController })
    const started = await fireHooks(
      'crewmate.start',
      { ...(name !== undefined ? { name } : {}), prompt: promptMessages.map(message => {
        if (message.type !== 'user' && message.type !== 'assistant') return ''
        const content = message.message.content
        return typeof content === 'string' ? content : extractTextContent(content, '\n')
      }).filter(Boolean).join('\n'), model: resolvedAgentModel, directory: cwd ?? getCwd() },
      { scope: hookScope, signal: abortController.signal, toolUseContext, crewmateType: agentDefinition.agentType },
    )
    for (const row of hookRowsOfResult(started)) hookContextMessages.push(createAttachmentMessage(row) as Message)
    for (const context of started.answer.contexts) hookContextMessages.push(createHookContextMessage(context))
  } catch (error) {
    logForDebugging(`runAgent: the crewmate.start hooks failed: ${errorMessage(error)}`)
  }

  if (
    agentDefinition.hooks &&
    (!isRestrictedToExtensionsOnly('hooks') ||
      isSourceAdminTrusted(agentDefinition.source))
  ) {
    registerAgentHooks(rootSetAppState, hookScope, agentDefinition.hooks, agentDefinition.agentType)
  }

  const skillMessages = await preloadSkills(agentDefinition, toolUseContext)

  const agentMcp = await connectAgentMcpServers(
    agentDefinition.mcpServers,
    agentDefinition,
    [
      ...toolUseContext.options.mcpClients,
      ...(toolUseContext.getAppState?.().mcp.clients ?? []),
    ],
  )
  mcp.clients = agentMcp.clients
  mcp.tools = agentMcp.tools
  mcp.cleanup = agentMcp.cleanup

  const tools = crewmateToolsOf({ availableTools, mcp, structuredOutputSpec, reviewReceipt, worktreePath, readOnlyScout })

  const enabledToolNames = new Set(tools.map(tool => tool.name))
  const systemPrompt: string[] =
    override?.systemPrompt ??
    (await buildAgentSystemPrompt(
      agentDefinition,
      toolUseContext,
      resolvedAgentModel,
      enabledToolNames,
      agentId,
      seat,
    ))
  if (reviewReceipt !== undefined) systemPrompt.push(REVIEW_BRIEF, `Your declared review receipt is ${reviewReceipt}. Only its Review section is editable. Run bun verification under scripts, bash suite runners, or bun run typecheck in the frozen worktree; a with-box-lock.sh wrapper with a literal temporary BASE is accepted. Verification commands have a fresh temporary home and filesystem confinement: sources and the report are read-only, temporary results are writable. Ordinary permission checks still apply; unavailable confinement refuses without running.`)
  if (structuredOutputSpec !== undefined) systemPrompt.push(contractLine(structuredOutputSpec))
  const swarmWords = swarmBrief(agentId, override?.swarmBrief, promptTierOf(resolvedAgentModel) === 'short')
  if (swarmWords !== null) systemPrompt.push(swarmWords)
  if (codeModeOfSession() && enabledToolNames.has(EVAL_TOOL_NAME)) systemPrompt.push(CODE_MODE_WORDS)

  const { childContext, thinkingOverride } = childContextOf({ toolUseContext, posture, thinkingConfigOverride, agentId, agentDefinition, abortController, agentGetAppState, isAsync, tools, resolvedAgentModel, mcp, isFork, querySource, readFileState, contentReplacementState, childContextRef, worktreePath, agentKind, seatHolder, description, onWait, preserveToolUseResults, strictTool })
  childContext.setSDKStatus = sdkStatusOf(run, { onQueryProgress: onTurnProgress, accountant, touchThrough })

  const messages: Message[] = [
    ...initialMessages,
    ...hookContextMessages,
    ...skillMessages,
  ]

  if (onCacheSafeParams) {
    onCacheSafeParams({
      systemPrompt: asSystemPrompt(systemPrompt),
      userContext,
      systemContext,
      toolUseContext: childContext,
      forkContextMessages: messages,
    })
  }

  try {
    registerCrewmateTranscriptDestination(
      agentId,
      getCrewmateTranscriptPath(agentId),
    )
  } catch (error) {
    logForDebugging(`runAgent: the transcript of crewmate ${agentId} could not be registered, so its rows may land beside the session's: ${errorMessage(error)}`)
    passedOver(error)
  }
  await landAgentTranscriptRows(messages, agentId)

  let latestRecord: Awaited<ReturnType<typeof readCrewmateMetadata>> = null
  let recordUnread = false
  try {
    latestRecord = await readCrewmateMetadata(agentId)
  } catch (error) {
    recordUnread = true
    logForDebugging(`runAgent: the record of crewmate ${agentId} could not be read, so it is left as it is and this launch is not recorded: ${errorMessage(error)}`)
    passedOver(error)
  }
  if (!recordUnread) {
    await writeCrewmateMetadata(agentId, runStartRecordOf({ latestRecord, model, effortOverride, agentDefinition, worktreePath, cwd, description, name, launchedAt, lane, swarmWords, thinkingOverride, structuredOutputSpec, instructionCapture, resolvedAgentModel, resolvedEffort })).catch((error: unknown) => {
      logForDebugging(`runAgent: the record of crewmate ${agentId} could not be saved, so a resume falls back to the default agent type, model and directory: ${errorMessage(error)}`)
    })
  }
  return { userContext, systemContext, systemPrompt, childContext, messages }
}
