import { skillChangeDetector } from '../../../integrations/skill-watch/skillChangeDetector.js'
import { readActiveCommands } from '../mcpArms.js'
import type { BootMade, BootStep, RunnerPorts } from '../runnerPorts.js'

function run(ports: RunnerPorts): BootMade<never> {
  const { live } = ports
  skillChangeDetector.subscribe(() => {
    void readActiveCommands(live)
  })
  return {}
}

export const watchSkills: BootStep<never> = { name: 'watchSkills', makes: [], run }
