import { ASK_ADVISOR_TOOL_NAME } from '../../ask-advisor/constants.js'
import { COMPUTER_TOOL_NAME } from '../../../integrations/desktop/toolName.js'
import { CREW_BOARD_TOOL_NAME } from '../../kit/names/crewBoard.js'
import type { InstructionProfile } from '../../../sessions/instruction-contracts/contracts.js'
import { createChildContext } from '../../../crew/agents/forkedAgent.js'
import { claimDiagnosticsRoot } from '../../../integrations/lsp/LSPDiagnosticRegistry.js'
import { processOwnerForLane } from '../../../engine/run-owner/resolveOwner.js'
import { getOwnerContext } from '../../../engine/run-owner/ownerContext.js'
import type { AgentId } from '../../../sessions/transcripts/ids.js'
import type { Tool, ToolUseContext, Tools } from '../../kit/tool.js'
import type { MCPServerConnection } from '../../../integrations/mcp-shapes/mcpServerRecords.js'
import { defaultCrewmateEffort } from '../../../crew/agents/crewmateDefaults.js'
import { createFileStateCacheWithSizeLimit } from '../../../platform/files/fileStateCache.js'
import { logForDebugging } from '../../../platform/logs/debugLog.js'
import { getSchemaBoundStructuredOutputTool } from '../../structured-output/StructuredOutputTool.js'
import type { PermissionMode } from '../../../permissions/rules/permissionMode.js'
import { recordAtRunStart } from '../../../crew/crewmates/crewmateRecord.js'
import { swarmBrief } from '../../../crew/board/seam.js'
import { type ThinkingConfig, sessionThinkingConfig } from '../../../models/effort/thinking.js'
import type { StrictToolAsk } from '../../../models/roads/toolRules.js'
import { restrictReviewerTools } from '../reviewerPolicy.js'
import { restrictScoutTools } from '../scoutPolicy.js'
import { composeCrewmateAppState, definitionModeWithinConsent, resolveCrewmatePromptPosture } from '../crewmatePermissionPosture.js'
import type { resolveCrewmateEffort, RunCrewmateParams } from '../runCrewmate.js'

type PostureNeeds = Pick<RunCrewmateParams, 'toolUseContext' | 'agentDefinition' | 'isAsync' | 'canShowPermissionPrompts' | 'allowedTools' | 'effortOverride' | 'useExactTools'> & {
  resolveAgentEffort: typeof resolveCrewmateEffort
}

export function crewmatePostureOf({ toolUseContext, agentDefinition, isAsync, canShowPermissionPrompts, allowedTools, effortOverride, useExactTools, resolveAgentEffort }: PostureNeeds) {
  const parentGetAppState = toolUseContext.getAppState
  const definitionMode = agentDefinition.permissionMode as
    | PermissionMode
    | undefined
  const parentPermissionContext = parentGetAppState?.()?.toolPermissionContext
  if (
    definitionMode !== undefined &&
    parentPermissionContext !== undefined &&
    definitionModeWithinConsent(definitionMode, parentPermissionContext) === undefined
  ) {
    logForDebugging(
      `runAgent: ${agentDefinition.agentType} declares permissionMode ${definitionMode} — Sovereign Mode requires launching with --sovereign; the agent keeps the session's posture`,
    )
  }
  const posture = resolveCrewmatePromptPosture({
    isAsync,
    canShowPermissionPrompts,
    definitionMode,
    parentAvoidsPrompts:
      parentGetAppState?.()?.toolPermissionContext
        .shouldAvoidPermissionPrompts === true,
    parentNonInteractive: toolUseContext.options.isNonInteractiveSession,
    parentHostHoldsAsks: toolUseContext.options.hostHoldsAsks,
  })
  const avoidPrompts = posture.avoidPrompts
  const agentGetAppState: typeof parentGetAppState = () => {
    const state = parentGetAppState()
    return composeCrewmateAppState(state, {
      definitionMode,
      definitionTools: agentDefinition,
      avoidPrompts,
      isAsync,
      allowedTools,
      effortValue: resolveAgentEffort({
        effortOverride,
        useExactTools,
        definitionEffort: agentDefinition.effort,
        defaultEffort: defaultCrewmateEffort(),
      }),
    })
  }
  return { posture, agentGetAppState }
}

type ToolsNeeds = Pick<RunCrewmateParams, 'availableTools' | 'structuredOutputSpec' | 'worktreePath'> & {
  mcp: { tools: Tool[] }
  reviewReceipt: string | undefined
  readOnlyScout: boolean
}

export function crewmateToolsOf({ availableTools, mcp, structuredOutputSpec, reviewReceipt, worktreePath, readOnlyScout }: ToolsNeeds): Tools {
  let tools: Tools = availableTools.filter(tool => tool.name !== COMPUTER_TOOL_NAME).map(tool => (tool.name === CREW_BOARD_TOOL_NAME ? { ...tool, alwaysLoad: true } : tool))
  if (mcp.tools.length > 0) {
    const merged = [...tools]
    for (const mcpTool of mcp.tools) {
      if (!merged.some(existing => existing.name === mcpTool.name)) {
        merged.push(mcpTool)
      }
    }
    tools = merged
  }

  if (structuredOutputSpec !== undefined) {
    const bound = getSchemaBoundStructuredOutputTool(structuredOutputSpec.schema)
    if (bound.ok) {
      tools = [...tools.filter(t => t.name !== bound.tool.name), bound.tool]
    } else {
      logForDebugging(
        `runAgent: structured-output schema failed to bind (${bound.error}) — dispatch proceeds without the tool`,
        { level: 'error' },
      )
    }
  }

  if (reviewReceipt !== undefined) tools = restrictReviewerTools(tools, reviewReceipt, worktreePath!)
  if (readOnlyScout) tools = restrictScoutTools(tools)
  tools = tools.filter(tool => tool.name !== ASK_ADVISOR_TOOL_NAME)
  return tools
}

type ChildContextNeeds = Pick<RunCrewmateParams, 'toolUseContext' | 'thinkingConfigOverride' | 'agentDefinition' | 'isAsync' | 'querySource' | 'contentReplacementState' | 'worktreePath' | 'seatHolder' | 'description' | 'onWait' | 'preserveToolUseResults'> & {
  posture: ReturnType<typeof resolveCrewmatePromptPosture>
  agentId: AgentId
  abortController: AbortController
  agentGetAppState: ToolUseContext['getAppState']
  tools: Tools
  resolvedAgentModel: string
  mcp: { clients: MCPServerConnection[] }
  isFork: boolean
  readFileState: ReturnType<typeof createFileStateCacheWithSizeLimit>
  childContextRef: { current: ToolUseContext | undefined }
  agentKind: NonNullable<RunCrewmateParams['agentKind']>
  strictTool: StrictToolAsk | undefined
}

export function childContextOf({
  toolUseContext,
  posture,
  thinkingConfigOverride,
  agentId,
  agentDefinition,
  abortController,
  agentGetAppState,
  isAsync,
  tools,
  resolvedAgentModel,
  mcp,
  isFork,
  querySource,
  readFileState,
  contentReplacementState,
  childContextRef,
  worktreePath,
  agentKind,
  seatHolder,
  description,
  onWait,
  preserveToolUseResults,
  strictTool,
}: ChildContextNeeds): { childContext: ToolUseContext; thinkingOverride: { thinkingConfig: ThinkingConfig } } {
  const thinkingConfig: ThinkingConfig =
    thinkingConfigOverride ?? toolUseContext.options.thinkingConfig ?? sessionThinkingConfig()
  const thinkingOverride = { thinkingConfig }
  const parentOptions = toolUseContext.options
  const childContext = createChildContext(toolUseContext, {
    agentId,
    agentType: agentDefinition.agentType,
    abortController,
    getAppState: agentGetAppState,
    shareSetAppState: !isAsync,
    shareSetResponseLength: true,
    options: {
      isNonInteractiveSession: posture.isNonInteractiveSession,
      ...(parentOptions.runDeadline !== undefined ? { runDeadline: parentOptions.runDeadline } : {}),
      ...(posture.hostHoldsAsks ? { hostHoldsAsks: true } : {}),
      ...(parentOptions.appendSystemPrompt !== undefined
        ? { appendSystemPrompt: parentOptions.appendSystemPrompt }
        : {}),
      debug: parentOptions.debug,
      verbose: parentOptions.verbose,
      mcpResources: parentOptions.mcpResources,
      agentDefinitions: parentOptions.agentDefinitions,
      tools,
      commands: [],
      engineModel: resolvedAgentModel,
      thinkingConfig,
      mcpClients: [...(parentOptions.mcpClients ?? []), ...mcp.clients],
      ...(isFork ? { querySource } : {}),
      ...(strictTool !== undefined ? { strictTool } : {}),
    },
    readFileState,
    ...(agentDefinition.standingRule ? { standingRule: agentDefinition.standingRule } : {}),
    ...(contentReplacementState !== undefined ? { contentReplacementState } : {}),
  })
  childContextRef.current = childContext
  if (worktreePath !== undefined) {
    claimDiagnosticsRoot(processOwnerForLane(agentId), worktreePath)
  }
  childContext.agentKind = agentKind
  childContext.seatHolder = seatHolder ?? description ?? agentDefinition.agentType
  if (onWait !== undefined) {
    childContext.onSeatWait = onWait
  }
  if (preserveToolUseResults) {
    childContext.preserveToolResults = true
  }
  return { childContext, thinkingOverride }
}

type RecordNeeds = Pick<RunCrewmateParams, 'model' | 'effortOverride' | 'agentDefinition' | 'worktreePath' | 'cwd' | 'description' | 'name' | 'launchedAt' | 'lane' | 'structuredOutputSpec'> & {
  latestRecord: Parameters<typeof recordAtRunStart>[0]
  swarmWords: ReturnType<typeof swarmBrief>
  thinkingOverride: { thinkingConfig: ThinkingConfig }
  instructionCapture: { profile: InstructionProfile; digest?: string | null } | null | undefined
  resolvedAgentModel: string
  resolvedEffort: ReturnType<typeof resolveCrewmateEffort>
}

export function runStartRecordOf({ latestRecord, model, effortOverride, agentDefinition, worktreePath, cwd, description, name, launchedAt, lane, swarmWords, thinkingOverride, structuredOutputSpec, instructionCapture, resolvedAgentModel, resolvedEffort }: RecordNeeds) {
  const choice = getOwnerContext()?.modelChoice
  return recordAtRunStart(latestRecord, { model, effortOverride }, {
    fresh: {
      agentType: agentDefinition.agentType,
      ...(worktreePath ? { worktreePath } : {}),
      ...(cwd ? { cwd } : {}),
      ...(description ? { description } : {}),
      ...(name ? { name } : {}),
      ...(launchedAt !== undefined ? { launchedAt } : {}),
      ...(lane !== undefined ? { lane } : {}),
      ...(swarmWords !== null ? { swarmBrief: swarmWords } : {}),
      thinkingConfig: thinkingOverride.thinkingConfig,
      ...(structuredOutputSpec ? { structuredOutputSpec } : {}),
      ...(instructionCapture
        ? {
            instructionProfile: instructionCapture.profile,
            ...(instructionCapture.digest
              ? { instructionDigest: instructionCapture.digest }
              : {}),
          }
        : {}),
    },
    model: resolvedAgentModel,
    ...(choice?.model === resolvedAgentModel && choice.signOuts !== undefined ? { modelSignOuts: choice.signOuts } : {}),
    effortOverride,
    effort: resolvedEffort !== undefined ? String(resolvedEffort) : undefined,
  })
}
