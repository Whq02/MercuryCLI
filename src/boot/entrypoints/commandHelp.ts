import { registerProcessOutputErrorHandlers } from '../../platform/processes/process.js'
import { registerSubcommands } from '../../commands/verbs/subcommands.js'
import { commandLine } from '../main/commandLine.js'
import { OWN_DOOR_VERBS } from '../sessionArgs.js'

export async function showCommandHelp(args: string[]): Promise<boolean> {
  if (args.length === 2 && (args[0]!.startsWith('-') || OWN_DOOR_VERBS.has(args[0]!))) return false
  const { program } = commandLine()
  const name = args.length === 2 ? args[0] : undefined
  if (name !== 'run' && name !== 'runner') await registerSubcommands(program)
  const target = name === undefined ? program : program.commands.find(command => command.name() === name)
  if (!target) return false
  registerProcessOutputErrorHandlers()
  target.outputHelp()
  return true
}
