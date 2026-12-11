import type { LocalCommandResult, LocalJSXCommandContext } from '../catalogue/command.js'
import type { Message } from '../../engine/message-shapes/message.js'
import { sessionHasAskedItsModel } from '../../engine/system-prompt/codeMode.js'
import { saveCodeModeSwitch } from '../../sessions/transcripts/sessionStorage.js'
import { codeModeOfSession } from '../../sessions/transcripts/writer.js'

const CODEMODE_USAGE = 'usage: /codemode on|off — chosen before the session\'s first request; /codemode alone flips it'

export function codeModeStandsLine(has: boolean): string {
  return `Code mode is chosen at the start of a session, before its first request; this session ${has ? 'has it' : 'does not have it'}.`
}

function runCodeModeCommand(rawArg: string, messages: readonly Message[]): string {
  const arg = rawArg.trim().toLowerCase()
  if (arg !== '' && arg !== 'on' && arg !== 'off') return CODEMODE_USAGE
  const has = codeModeOfSession()
  if (sessionHasAskedItsModel(messages)) return codeModeStandsLine(has)
  const on = arg === '' ? !has : arg === 'on'
  if (on !== has) saveCodeModeSwitch(on)
  return `Code mode is ${on ? 'on' : 'off'} for this session.`
}

export const call = async (rawArg: string, context: LocalJSXCommandContext): Promise<LocalCommandResult> => {
  return { type: 'text', value: runCodeModeCommand(rawArg, context.messages) }
}
