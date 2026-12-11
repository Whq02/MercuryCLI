import type { LocalCommandResult, LocalJSXCommandContext } from '../catalogue/command.js'
import type { Message } from '../../engine/message-shapes/message.js'
import { codeModeRunsIn, sessionHasAskedItsModel } from '../../engine/system-prompt/codeMode.js'
import { permissionModeTitle } from '../../permissions/rules/permissionMode.js'
import type { PermissionMode } from '../../permissions/rules/permissions.js'
import { saveCodeModeSwitch } from '../../sessions/transcripts/sessionStorage.js'
import { codeModeOfSession } from '../../sessions/transcripts/writer.js'

const CODEMODE_USAGE = 'usage: /codemode on|off — chosen before the session\'s first request; /codemode alone flips it'

export function codeModeStandsLine(has: boolean): string {
  return `Code mode is chosen at the start of a session, before its first request; this session ${has ? 'has it' : 'does not have it'}.`
}

export function codeModeNeedsLine(mode: PermissionMode): string {
  return `Code mode runs in Flow or Sovereign mode, and this session is in ${permissionModeTitle(mode)}. Change the mode (shift+tab), then type /codemode again.`
}

function runCodeModeCommand(rawArg: string, messages: readonly Message[], mode: PermissionMode): string {
  const arg = rawArg.trim().toLowerCase()
  if (arg !== '' && arg !== 'on' && arg !== 'off') return CODEMODE_USAGE
  const has = codeModeOfSession()
  if (sessionHasAskedItsModel(messages)) return codeModeStandsLine(has)
  const on = arg === '' ? !has : arg === 'on'
  if (on && !has && !codeModeRunsIn(mode)) return codeModeNeedsLine(mode)
  if (on !== has) saveCodeModeSwitch(on)
  return `Code mode is ${on ? 'on' : 'off'} for this session.`
}

export const call = async (rawArg: string, context: LocalJSXCommandContext): Promise<LocalCommandResult> => {
  return { type: 'text', value: runCodeModeCommand(rawArg, context.messages, context.getAppState().toolPermissionContext.mode) }
}
