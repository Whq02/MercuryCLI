import { saveSessionBrief, saveAdvisorSwitch, saveCodeModeSwitch } from '../../../sessions/transcripts/sessionStorage.js'
import { codeModeIsChosen, codeModeOfSession } from '../../../sessions/transcripts/writer.js'
import { getMainThreadAgentType } from '../../../boot/process-state/processState.js'
import { isBuiltInAgent } from '../../../crew/agents/agentDefinition.js'
import { sessionHasAskedItsModel } from '../../../engine/system-prompt/codeMode.js'
import { noticeRow } from '../../../engine/rows/project.js'
import { GLYPH } from '../../../screen/theme/glyphs.js'
import type { Message } from '../../../engine/message-shapes/message.js'
import type { BootMade, BootStep, RunnerPorts } from '../runnerPorts.js'

const CODE_MODE_FLAG_LATE = '--code-mode changes nothing here: code mode is chosen at the start of a session, and this session was started without it'

function run(ports: RunnerPorts): BootMade<'settleSessionBriefs'> {
  const { agents, enqueueRow, live, liveScope, loaded, options } = ports
  const givenBrief = options.systemPrompt
  const givenBriefAdd = options.appendSystemPrompt
  const hostBriefAdd = options.hostAppendSystemPrompt
  const settleSessionBriefs = (kept: { brief?: string; briefAdd?: string; messages?: readonly Message[] }, record: boolean): void => {
    if (record && givenBrief !== undefined && givenBrief !== kept.brief) saveSessionBrief('brief', givenBrief)
    if (record && options.defaultBrief === true && kept.brief !== undefined) saveSessionBrief('brief', null)
    if (record && givenBriefAdd !== undefined && givenBriefAdd !== kept.briefAdd) saveSessionBrief('briefAdd', givenBriefAdd)
    if (record && options.codeMode === true && !codeModeOfSession()) {
      if (!sessionHasAskedItsModel(kept.messages ?? [])) {
        if (!codeModeIsChosen()) saveCodeModeSwitch(true)
      } else if (options.door !== 'wire' && options.outputFormat !== 'rows') process.stderr.write(`${GLYPH.warn} ${CODE_MODE_FLAG_LATE}\n`)
      else enqueueRow(noticeRow(liveScope(), 'warning', CODE_MODE_FLAG_LATE))
    }
    options.systemPrompt = givenBrief ?? (options.defaultBrief === true ? undefined : kept.brief)
    options.appendSystemPrompt = [hostBriefAdd, givenBriefAdd ?? kept.briefAdd].filter(Boolean).join('\n\n') || undefined
    const mainAgent = agents.find(agent => agent.agentType === getMainThreadAgentType())
    if (mainAgent !== undefined && !isBuiltInAgent(mainAgent) && options.systemPrompt === undefined) {
      const agentPrompt = mainAgent.getSystemPrompt()
      if (agentPrompt) options.systemPrompt = agentPrompt
    }
  }
  settleSessionBriefs(loaded, !live.awaitingSessionClaim)
  if (options.advise === true) saveAdvisorSwitch(true)
  return { settleSessionBriefs }
}

export const settleBriefs: BootStep<'settleSessionBriefs'> = { name: 'settleBriefs', makes: ['settleSessionBriefs'], run }
