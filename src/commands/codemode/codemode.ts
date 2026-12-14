import type { LocalCommandResult, LocalJSXCommandContext } from '../catalogue/command.js'
import { codeModeRunsIn } from '../../engine/system-prompt/codeMode.js'
import { permissionModeTitle } from '../../permissions/rules/permissionMode.js'
import type { PermissionMode } from '../../permissions/rules/permissions.js'
import { saveCodeModeSwitch } from '../../sessions/transcripts/sessionStorage.js'
import { codeModeIsChosen, codeModeOfSession } from '../../sessions/transcripts/writer.js'

const CODEMODE_USAGE = 'usage: /codemode on|off — turns code mode on or off for this session, from its next turn; /codemode alone flips it'

function codeModeNeedsLine(mode: PermissionMode): string {
  return `Code mode runs in Flow or Sovereign mode, and this session is in ${permissionModeTitle(mode)}. Change the mode (shift+tab), then type /codemode again.`
}

function runCodeModeCommand(rawArg: string, mode: PermissionMode): string {
  const arg = rawArg.trim().toLowerCase()
  if (arg !== '' && arg !== 'on' && arg !== 'off') return CODEMODE_USAGE
  const has = codeModeOfSession()
  const on = arg === '' ? !has : arg === 'on'
  if (on && !has && !codeModeRunsIn(mode)) return codeModeNeedsLine(mode)
  if (on !== has || !codeModeIsChosen()) saveCodeModeSwitch(on)
  return `Code mode is ${on ? 'on' : 'off'} for this session.`
}

export const call = async (rawArg: string, context: LocalJSXCommandContext): Promise<LocalCommandResult> => {
  return { type: 'text', value: runCodeModeCommand(rawArg, context.getAppState().toolPermissionContext.mode) }
}
