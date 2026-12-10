import type { ToolUseContext } from '../../kit/tool.js'
import { activateConditionalSkillsForPaths, addSkillDirectories, discoverSkillDirsForPaths } from '../../../integrations/skills/loadSkillsDir.js'
import { getCwd } from '../../../platform/files/cwd.js'
import { logError } from '../../../platform/logs/errorLog.js'
import { passedOverAs } from '../../../platform/errors/passedOver.js'

export async function discoverSkillsForPath(context: ToolUseContext, filePath: string): Promise<void> {
  try {
    const dirs = await discoverSkillDirsForPaths([filePath], getCwd())
    const fresh = dirs.filter(dir => !context.dynamicSkillDirTriggers?.has(dir))
    for (const dir of fresh) context.dynamicSkillDirTriggers?.add(dir)
    if (fresh.length > 0) {
      void Promise.resolve(addSkillDirectories(fresh)).catch(passedOverAs(undefined))
    }
    activateConditionalSkillsForPaths([filePath], getCwd())
  } catch (err) {
    logError(err)
  }
}
