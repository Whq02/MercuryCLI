#!/usr/bin/env bun
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const home = mkdtempSync(join(tmpdir(), 'rule-names-no-tool-'))
process.env.MERCURY_CONFIG_DIR = home
process.env.MERCURY_CREDENTIAL_STORE = 'file'
process.env.MERCURY_LOCAL_PROBE_TARGETS = 'none'
process.env.MERCURY_CHECKPOINT_REWIND = '0'
;(globalThis as Record<string, unknown>).MACRO = { VERSION: '1.0.0' }
const { enableConfigs } = await import('../../src/platform/config/globalConfig.ts')
enableConfigs()
const { updateSettingsForSource } = await import('../../src/platform/settings/settings.ts')
const { settingsChecks } = await import('../../src/platform/health/sections/settings.ts')
const { getAllBaseTools } = await import('../../src/tools/kit/toolList.ts')

const WHERE = 'ruleToolsCheck in src/platform/health/sections/settings/sources.ts names a rule whose tool is in none of the rows the tool list is built from (offeredToolNames in src/tools/kit/toolList.ts), and no other'
const RETIRED = ['Send', 'Message'].join('')
let failures = 0
let checks = 0
function check(label: string, cond: boolean, detail = ''): void {
  checks++
  if (!cond) failures++
  console.log(`  [${cond ? 'PASS' : 'FAIL'}] ${label}${!cond ? ` — ${detail ? `${detail} | ` : ''}${WHERE}` : ''}`)
}
type Verdict = { status: string; evidence: string; fix?: string; link?: string }
const ids = settingsChecks().map(spec => spec.id)
const row = settingsChecks().find(spec => spec.id === 'rule-tools')
async function read(guardrails: { allow?: string[]; deny?: string[]; ask?: string[] }): Promise<Verdict> {
  updateSettingsForSource('userSettings', { guardrails: { allow: guardrails.allow ?? [], deny: guardrails.deny ?? [], ask: guardrails.ask ?? [] } })
  return (await row!.run()) as Verdict
}

console.log('§1 the row stands in the settings section, beside Killed tools')
check('the settings checks hold rule-tools, right after kills', row !== undefined && ids.indexOf('rule-tools') === ids.indexOf('kills') + 1, ids.join(', '))
if (row !== undefined) {
  check('it is labelled Permission rules', row.label === 'Permission rules', row.label)

  console.log('\n§2 rules that name a tool read ok')
  const none = await read({})
  check('no rule at all reads ok', none.status === 'ok' && none.evidence === 'no permission rules in settings', JSON.stringify(none))
  const sound = await read({ allow: ['Bash(ls *)', 'Read', 'mcp__files', 'mcp__files__read'], deny: ['ResumeCrewmate', 'CrewBoard'], ask: ['LSP'] })
  check('a shell pattern, a file tool, an MCP server, one of its tools, the two crew tools and the LSP family all name a tool', sound.status === 'ok' && sound.evidence === '7 rule(s), each names a tool this build offers', JSON.stringify(sound))

  console.log('\n§3 a rule whose tool a switch has turned off still names a tool this build offers')
  const live = new Set(getAllBaseTools().map(tool => tool.name))
  check('the proof\'s own ground: Checkpoint is out of the live tool list with its switch off', !live.has('Checkpoint'), 'MERCURY_CHECKPOINT_REWIND=0 must take Checkpoint out of getAllBaseTools for this row to mean anything')
  const off = await read({ deny: ['Checkpoint', 'Rewind', 'Godot', 'PowerShell', 'TaskCreate', 'Computer'] })
  const dark = ['Checkpoint', 'Rewind', 'Godot', 'PowerShell', 'TaskCreate', 'Computer'].filter(name => !live.has(name))
  check(`six tools named, ${dark.length} of them off in this process (${dark.join(', ')}): the row reads ok`, off.status === 'ok' && off.evidence === '6 rule(s), each names a tool this build offers', JSON.stringify(off))

  console.log('\n§4 a rule that names no tool is named, with its verb and where it is written')
  const denied = await read({ deny: [RETIRED] })
  check(`a deny that names the retired ${RETIRED} is a warning in one sentence`, denied.status === 'warn' && denied.evidence === `deny ${RETIRED} (user settings) names no tool this build offers; the rule matches nothing`, JSON.stringify(denied))
  check('and the row says what to do next', denied.fix === 'Name a tool this build offers, or remove the rule: /capabilities lists the tools, and a rule for an MCP server is spelled mcp__<server>.' && denied.link === '/capabilities', JSON.stringify(denied))
  const allowed = await read({ allow: ['Frobnicate(make *)'] })
  check('an allow with content that names no tool is named whole', allowed.status === 'warn' && allowed.evidence === 'allow Frobnicate(make *) (user settings) names no tool this build offers; the rule matches nothing', JSON.stringify(allowed))
  const several = await read({ allow: ['Read', 'Frobnicate'], deny: [RETIRED, 'Bash(rm *)'], ask: ['Wibble'] })
  check('several are counted and listed, and the sound rules beside them are left out', several.status === 'warn' && several.evidence === `3 rules name no tool this build offers; each matches nothing: allow Frobnicate (user settings), deny ${RETIRED} (user settings), ask Wibble (user settings)`, JSON.stringify(several))
}

rmSync(home, { recursive: true, force: true })
console.log(`\nprove-rule-names-no-tool: ${checks} checks, ${failures} failed`)
process.exit(failures ? 1 : 0)
