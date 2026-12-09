import { registerCodeReviewSkill } from './code-review.js'
import { registerDebugSkill } from './debug.js'
import { registerDeepResearchSkill } from './deep-research.js'
import { registerKeybindingsSkill } from './keybindings.js'
import { registerMercuryDocsSkill } from './mercuryDocs.js'
import { registerSkillifySkill } from './skillify.js'
import { registerUpdateConfigSkill } from './updateConfig.js'
import { registerExtensionMakerSkill } from './extension-maker.js'
import { registerImageGenerationSkill } from './image-generation.js'
import { registerMcpSmithySkill } from './mcp-smithy.js'
import { registerProviderApisSkill } from './provider-apis.js'
import { registerSkillForgeSkill } from './skill-forge.js'
import { registerLoopSkill } from './loop.js'
import { registerScheduleSkill } from './schedule.js'
import { registerResearchSkill } from './research.js'
import { registerCloudRunnersSkill } from './cloud-runners.js'

export function initBundledSkills(): void {
  registerUpdateConfigSkill()
  registerKeybindingsSkill()
  registerDebugSkill()
  registerSkillifySkill()
  registerMercuryDocsSkill()
  registerCodeReviewSkill()
  registerDeepResearchSkill()
  registerExtensionMakerSkill()
  registerImageGenerationSkill()
  registerMcpSmithySkill()
  registerProviderApisSkill()
  registerSkillForgeSkill()
  registerLoopSkill()
  registerScheduleSkill()
  registerResearchSkill()
  registerCloudRunnersSkill()
}
