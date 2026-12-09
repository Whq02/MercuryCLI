import type { ToolUseContext } from '../../tools/kit/tool.js'
import { isBuiltInAgent, type AgentDefinition } from '../../crew/agents/agentDefinition.js'
import {
  buildBehaviourContract,
  registerComposedContract,
  resolveBehaviourContract,
} from './behaviourContract.js'
import { mainSeatLaw } from './promptTier.js'
import { isWholeRecordedComposition } from './recordedComposition.js'
import { asSystemPrompt, type SystemPrompt } from './systemPromptType.js'


export function buildEffectiveSystemPrompt({
  mainThreadAgentDefinition,
  toolUseContext,
  customSystemPrompt,
  defaultSystemPrompt,
  appendSystemPrompt,
  overrideSystemPrompt,
}: {
  mainThreadAgentDefinition: AgentDefinition | undefined
  toolUseContext: Pick<ToolUseContext, 'options'>
  customSystemPrompt: string | undefined
  defaultSystemPrompt: string[]
  appendSystemPrompt: string | undefined
  overrideSystemPrompt?: string
}): SystemPrompt {
  if (overrideSystemPrompt) {
    return asSystemPrompt([overrideSystemPrompt])
  }

  if (isWholeRecordedComposition(defaultSystemPrompt)) {
    return asSystemPrompt([...defaultSystemPrompt])
  }

  const agentPrompt = mainThreadAgentDefinition
    ? isBuiltInAgent(mainThreadAgentDefinition)
      ? mainThreadAgentDefinition.getSystemPrompt({ toolUseContext })
      : mainThreadAgentDefinition.getSystemPrompt()
    : undefined

  const law = mainSeatLaw(toolUseContext.options.engineModel)
  const custom = agentPrompt ?? customSystemPrompt
  if (custom !== undefined) {
    const staticSections = [
      { name: 'constitution', cacheClass: 'product' as const, text: law },
      { name: 'constitution-override', cacheClass: 'project' as const, text: custom },
      ...(appendSystemPrompt
        ? [{ name: 'constitution-override', cacheClass: 'project' as const, text: appendSystemPrompt }]
        : []),
    ]
    const contract = buildBehaviourContract({
      staticSections,
      dynamicBoundary: [],
      dynamicSpecs: [],
      dynamicResolved: [],
      wrapperSections: [],
      modeSections: [],
      antiSycSections: [],
    })
    registerComposedContract(contract)
    return asSystemPrompt(contract.sections.map(s => s.text))
  }

  if (appendSystemPrompt) {
    const baseContract = resolveBehaviourContract(defaultSystemPrompt)
    const sections = [
      ...baseContract.sections.filter(s => s.cacheClass === 'product' || s.cacheClass === 'project'),
      {
        group: 'static' as const,
        name: 'constitution-override',
        scope: 'all' as const,
        owner: 'runtime (appendSystemPrompt)',
        cacheClass: 'project' as const,
        text: appendSystemPrompt,
      },
      ...baseContract.sections.filter(s => s.cacheClass !== 'product' && s.cacheClass !== 'project'),
    ]
    const contract = { sections, digest: baseContract.digest }
    registerComposedContract(contract)
    return asSystemPrompt(sections.map(s => s.text))
  }

  return asSystemPrompt([...defaultSystemPrompt])
}
