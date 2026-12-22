import { registerProcessOutputErrorHandlers } from '../../platform/processes/process.js'
import { helpTarget, registerSubcommands } from '../../commands/verbs/subcommands.js'
import { commandLine } from '../main/commandLine.js'
import { OWN_DOOR_VERBS } from '../sessionArgs.js'

export async function showCommandHelp(args: string[]): Promise<boolean> {
  const spelledOut = args[0] === 'help'
  const words = spelledOut ? args.slice(1) : args.slice(0, -1)
  if (words.some(word => word.startsWith('-')) || (!spelledOut && words[0] && OWN_DOOR_VERBS.has(words[0]))) return false
  const { program } = commandLine()
  if (spelledOut || (words[0] !== 'run' && words[0] !== 'runner')) await registerSubcommands(program)
  const target = helpTarget(program, words)
  if (!target) return false
  if (target.name() === 'update') {
    const { portOverRoad, wayBack } = await import('../../platform/update-channel/portOver.js')
    if (portOverRoad() !== 'nix') target.addHelpText('after', `\nTo go back to Mercury ${MACRO.VERSION} after the move: ${wayBack()}`)
  }
  registerProcessOutputErrorHandlers()
  target.outputHelp()
  return true
}
