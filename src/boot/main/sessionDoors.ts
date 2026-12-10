import { Command as CommanderCommand, Option } from 'commander'
import { INTERACTIVE_BOOT_OPTIONS, RUN_OUTPUT_OPTIONS, type RootOptions } from './cli.js'
import { registerMcpServerVerb } from '../../commands/verbs/subcommands.js'

async function defaultAction(prompt: string | undefined, opts: RootOptions): Promise<void> {
  const { defaultAction: act } = await import('./defaultAction.js')
  await act(prompt, opts)
}

export function registerSessionDoors(program: CommanderCommand, sessionOptions: (command: CommanderCommand) => RootOptions): CommanderCommand {
  program.action(async (prompt: string | undefined) => {
    await defaultAction(prompt, program.opts())
  })
  const runCommand = program.command('run')
    .description('Run a prompt without a terminal UI; use only in directories you trust')
    .argument('[prompt]', 'The prompt; - or no prompt reads it from stdin to the end; with a prompt, anything piped in is added as context — the pipe is read until it closes or has been silent for 1 s')
    .configureHelp({ sortOptions: true })
    .action(async (prompt: string | undefined) => {
      await defaultAction(prompt, { ...sessionOptions(runCommand), runMode: true })
    })
  const headlessResumeOption = new Option('-r, --resume <value>', 'Resume a session by its id (a UUID) or its .jsonl transcript path')
  for (const option of program.options) {
    if (INTERACTIVE_BOOT_OPTIONS.has(option.long ?? '')) continue
    runCommand.addOption(option.long === '--resume' ? headlessResumeOption : option)
  }
  const runnerCommand = program.command('runner')
    .description('Serve a session to a host over stdio (JSON-RPC 2.0, one message per line): the host sends the prompts and answers the permission asks')
    .configureHelp({ sortOptions: true })
    .action(async () => {
      await defaultAction(undefined, { ...sessionOptions(runnerCommand), runMode: true, runner: true })
    })
  for (const option of program.options) {
    if (RUN_OUTPUT_OPTIONS.has(option.long ?? '') || INTERACTIVE_BOOT_OPTIONS.has(option.long ?? '')) continue
    runnerCommand.addOption(option.long === '--resume' ? headlessResumeOption : option)
  }

  registerMcpServerVerb(program, sessionOptions)
  return runCommand
}
