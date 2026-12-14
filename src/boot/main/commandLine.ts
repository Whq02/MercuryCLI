import { Command as CommanderCommand } from 'commander'
import { binaryName } from '../../platform/product/product.js'
import { addRootOptions } from './rootOptions.js'
import { registerSessionDoors } from './sessionDoors.js'
import { exitForCommanderError, type RootOptions } from './cli.js'
import { releaseLauncherAltHoldNow } from '../../screen/renderer/launcherAltHold.js'

export function commandLine() {
  const cliName = binaryName()
  const program = new CommanderCommand()
  const sessionOptions = (command: CommanderCommand): RootOptions => {
    const values: RootOptions = { ...program.opts() }
    for (const [key, value] of Object.entries(command.opts())) {
      if (command.getOptionValueSource(key) !== 'default' || !(key in values)) values[key] = value
    }
    if (command !== program && program.getOptionValueSource('extension') === 'cli' && command.getOptionValueSource('extension') === 'cli') {
      values.extension = [...program.opts().extension, ...command.opts().extension]
    }
    return values
  }
  program
    .name(cliName)
    .description(
      `${cliName} — an interactive session starts by default; run answers a prompt without a terminal UI.`,
    )
    .enablePositionalOptions()
    .configureHelp({ sortSubcommands: true, sortOptions: true })
    .configureOutput({
      writeOut: text => {
        releaseLauncherAltHoldNow()
        process.stdout.write(text)
      },
      writeErr: text => {
        releaseLauncherAltHoldNow()
        process.stderr.write(text)
      },
    })
    .exitOverride(exitForCommanderError)
    .helpOption('-h, --help', 'Show help')
  addRootOptions(program)
  const runCommand = registerSessionDoors(program, sessionOptions)
  return { program, runCommand, sessionOptions }
}
