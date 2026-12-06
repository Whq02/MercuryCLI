#!/usr/bin/env bun
import { getCommandSpec } from '../../src/platform/shell/bash/commandSpecs.ts'
import spec from '../../src/platform/shell/bash/specs/alias.ts'
import nohupSpec from '../../src/platform/shell/bash/specs/nohup.ts'
import sleepSpec from '../../src/platform/shell/bash/specs/sleep.ts'
import srunSpec from '../../src/platform/shell/bash/specs/srun.ts'
import timeSpec from '../../src/platform/shell/bash/specs/time.ts'

const WHERE = 'the default export of src/platform/shell/bash/specs/alias.ts'
const RECORD = "{\"name\":\"alias\",\"description\":\"Create or list command aliases\",\"args\":{\"name\":\"definition\",\"description\":\"Alias definition in the form name=value\",\"isOptional\":true,\"isVariadic\":true}}"
let failures = 0
const check = (label: string, cond: boolean, detail = ''): void => {
  console.log(`  [${cond ? 'PASS' : 'FAIL'}] ${label}${!cond && detail ? ` — ${detail}` : ''}`)
  if (!cond) failures++
}

console.log('§1 the record')
check('it is the record of alias, member for member and in this order, its words exact', JSON.stringify(spec) === RECORD, `got ${JSON.stringify(spec)}, expected ${RECORD}; see ${WHERE}`)
check('its one argument, the definition, may be left out and may be given several times', JSON.stringify(spec.args) === JSON.stringify(JSON.parse(RECORD).args) && JSON.stringify(spec.options) === JSON.stringify(JSON.parse(RECORD).options))

console.log('§2 how the command registry serves it')
{
  const served = await getCommandSpec('alias')
  check('asking the registry for alias answers this very record', served === spec, `got ${JSON.stringify(served)}; getCommandSpec in src/platform/shell/bash/commandSpecs.ts must find ${WHERE} by its name before it looks anywhere else`)
  check('and again on a second asking', (await getCommandSpec('alias')) === spec)
}

console.log('§3 the registry serves nohup, sleep, srun and time from their own spec modules')
for (const [name, own] of [['nohup', nohupSpec], ['sleep', sleepSpec], ['srun', srunSpec], ['time', timeSpec]] as const) {
  const served = await getCommandSpec(name)
  check(`asking the registry for ${name} answers the record of src/platform/shell/bash/specs/${name}.ts`, served === own && own.name === name, `got ${JSON.stringify(served)}; getCommandSpec in src/platform/shell/bash/commandSpecs.ts must find src/platform/shell/bash/specs/${name}.ts by its name before it looks anywhere else`)
  check(`and again on a second asking for ${name}`, (await getCommandSpec(name)) === own)
}

console.log('§4 the argument shapes the permission rule prefix reads: nohup, srun and time wrap a command, sleep takes a duration')
const PREFIX = 'specPrefix in src/permissions/rules/shell-commands/specPrefix.ts reads these flags to decide how many words a rule keeps'
for (const [name, own] of [['nohup', nohupSpec], ['srun', srunSpec], ['time', timeSpec]] as const) {
  const args = [own.args ?? []].flat()
  check(`${name}: its one argument is itself a command`, args.length === 1 && args[0]!.name === 'command' && args[0]!.isCommand === true, `got ${JSON.stringify(own.args)}; set isCommand on the argument in src/platform/shell/bash/specs/${name}.ts — ${PREFIX}`)
}
check('nohup and time take no option', nohupSpec.options === undefined && timeSpec.options === undefined, `got ${JSON.stringify([nohupSpec.options, timeSpec.options])}; see src/platform/shell/bash/specs/nohup.ts and time.ts — ${PREFIX}`)
check('srun: -n/--ntasks and -N/--nodes each take a count, never a command', JSON.stringify(srunSpec.options?.map(option => [option.name, option.args])) === JSON.stringify([[['-n', '--ntasks'], { name: 'count' }], [['-N', '--nodes'], { name: 'count' }]]), `got ${JSON.stringify(srunSpec.options)}; see src/platform/shell/bash/specs/srun.ts — ${PREFIX}`)
const sleepArgs = [sleepSpec.args ?? []].flat()
check('sleep: its one argument, the duration, is required and is not a command', sleepArgs.length === 1 && sleepArgs[0]!.name === 'duration' && sleepArgs[0]!.isOptional === false && sleepArgs[0]!.isCommand !== true && sleepSpec.options === undefined, `got ${JSON.stringify(sleepSpec.args)}; see src/platform/shell/bash/specs/sleep.ts — ${PREFIX}`)

if (failures > 0) {
  console.error(`\nprove-bash-spec-alias-behaviour: ${failures} FAILURE(S)`)
  process.exit(1)
}
console.log('\nprove-bash-spec-alias-behaviour: all green')
