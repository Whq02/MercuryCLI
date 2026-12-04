import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
const home = mkdtempSync(join(tmpdir(), 'resume-agent-rules-'))
process.env.MERCURY_CONFIG_DIR = home
process.env.MERCURY_CREDENTIAL_STORE = 'file'
process.env.MERCURY_LOCAL_PROBE_TARGETS = 'none'
process.env.NODE_ENV = 'test'
;(globalThis as Record<string, unknown>).MACRO = { VERSION: '1.0.0' }
const { enableConfigs } = await import('../../src/platform/settings/config.ts')
enableConfigs()
const { getEmptyToolPermissionContext } = await import('../../src/tools/kit/tool.ts')
const { assembleToolPool } = await import('../../src/tools/kit/toolList.ts')
const { getDenyRuleForTool, toolAlwaysAllowedRule, getAskRuleForTool } = await import('../../src/permissions/rules/decision/rules.ts')
const { wholeToolDenyRulesCovering } = await import('../../src/permissions/rules/ruleReason.ts')
const { resolveAgentTools, filterToolsForCrewmate } = await import('../../src/tools/crewmate/crewmateLifecycle.ts')
const { restrictScoutTools } = await import('../../src/tools/crewmate/scoutPolicy.ts')
let failures = 0
let checks = 0
const RETIRED = ['Send', 'Message'].join('')
const resumeRulesHint = 'to fix, keep ResumeCrewmate and CrewBoard each under the rules that name it, and no other name, in the function this check exercises: assembleToolPool in src/tools/kit/toolList.ts, getDenyRuleForTool, toolAlwaysAllowedRule and getAskRuleForTool in src/permissions/rules/decision/rules.ts, wholeToolDenyRulesCovering in src/permissions/rules/ruleReason.ts, resolveAgentTools and filterToolsForCrewmate in src/tools/crewmate/crewmateLifecycle.ts, restrictScoutTools in src/tools/crewmate/scoutPolicy.ts'
const check = (label: string, yes: boolean) => { checks++; if (!yes) failures++; console.log(`[${yes ? 'PASS' : 'FAIL'}] ${label}${yes ? '' : ` — ${resumeRulesHint}`}`) }
const base = getEmptyToolPermissionContext()
const pool = assembleToolPool(base, [])
const names = (tools: readonly { name: string }[]) => tools.map(tool => tool.name)
check(`the session pool holds ResumeCrewmate and CrewBoard, and no ${RETIRED}`, names(pool).includes('ResumeCrewmate') && names(pool).includes('CrewBoard') && !names(pool).includes(RETIRED))
for (const source of ['userSettings', 'cliArg'] as const) {
  const context = { ...base, alwaysDenyRules: { [source]: ['ResumeCrewmate'] } }
  const offered = names(assembleToolPool(context, []))
  check(`${source} ResumeCrewmate denial removes it from the pool and leaves CrewBoard`, !offered.includes('ResumeCrewmate') && offered.includes('CrewBoard'))
  check(`${source} denial keeps its exact reason and source`, getDenyRuleForTool(context, { name: 'ResumeCrewmate' })?.source === source && wholeToolDenyRulesCovering(context, { name: 'ResumeCrewmate' })[0]?.ruleValue.toolName === 'ResumeCrewmate')
  const stale = { ...base, alwaysDenyRules: { [source]: [RETIRED] } }
  const still = names(assembleToolPool(stale, []))
  check(`a ${source} rule that names the retired ${RETIRED} matches nothing: both tools stay in the pool and no rule covers either`, still.includes('ResumeCrewmate') && still.includes('CrewBoard') && getDenyRuleForTool(stale, { name: 'ResumeCrewmate' }) === null && getDenyRuleForTool(stale, { name: 'CrewBoard' }) === null && wholeToolDenyRulesCovering(stale, { name: 'ResumeCrewmate' }).length === 0)
}
const onlyBoard = names(assembleToolPool({ ...base, alwaysDenyRules: { cliArg: ['CrewBoard'] } }, []))
check('a CrewBoard denial removes the board and never widens to ResumeCrewmate', !onlyBoard.includes('CrewBoard') && onlyBoard.includes('ResumeCrewmate'))
check('an allow or an ask that names the retired tool covers nothing', toolAlwaysAllowedRule({ ...base, alwaysAllowRules: { cliArg: [RETIRED] } }, { name: 'ResumeCrewmate' }) === null && getAskRuleForTool({ ...base, alwaysAskRules: { cliArg: [RETIRED] } }, { name: 'ResumeCrewmate' }) === null)
check('an allow and an ask that name ResumeCrewmate cover it', toolAlwaysAllowedRule({ ...base, alwaysAllowRules: { cliArg: ['ResumeCrewmate'] } }, { name: 'ResumeCrewmate' }) !== null && getAskRuleForTool({ ...base, alwaysAskRules: { cliArg: ['ResumeCrewmate'] } }, { name: 'ResumeCrewmate' }) !== null)
const stale = resolveAgentTools({ source: 'projectSettings', tools: ['Read', RETIRED] } as never, pool)
check(`a saved definition that lists the retired ${RETIRED} gets Read and the board, is told the entry names no tool, and gets no ResumeCrewmate by it`, names(stale.resolvedTools).includes('Read') && names(stale.resolvedTools).includes('CrewBoard') && !names(stale.resolvedTools).includes('ResumeCrewmate') && stale.invalidTools.includes(RETIRED))
const listed = names(resolveAgentTools({ source: 'projectSettings', tools: ['Read', 'ResumeCrewmate'] } as never, pool).resolvedTools)
check('a saved definition that lists ResumeCrewmate gets it', listed.includes('ResumeCrewmate') && listed.includes('Read'))
const denied = names(resolveAgentTools({ source: 'projectSettings', disallowedTools: [RETIRED] } as never, pool).resolvedTools)
check(`a saved definition that denies the retired ${RETIRED} loses neither tool`, denied.includes('ResumeCrewmate') && denied.includes('CrewBoard'))
const narrow = names(resolveAgentTools({ source: 'projectSettings', disallowedTools: ['ResumeCrewmate'] } as never, pool).resolvedTools)
check('a definition can deny only the resume', narrow.includes('CrewBoard') && !narrow.includes('ResumeCrewmate'))
const background = names(filterToolsForCrewmate({ tools: pool }))
check('a crewmate (foreground or background, one filter) can hold both', background.includes('CrewBoard') && background.includes('ResumeCrewmate'))
const scout = names(restrictScoutTools(pool))
check('the scout holds the board and no ResumeCrewmate', scout.includes('CrewBoard') && !scout.includes('ResumeCrewmate'))
console.log(`resume-agent-rules: ${checks} checks, ${failures} failed`)
rmSync(home, { recursive: true, force: true })
process.exit(failures ? 1 : 0)
