import { settingsChangeDetector } from '../../../platform/settings/changeDetector.js'
import { applySettingsChange } from '../../../platform/settings/applySettingsChange.js'
import type { BootMade, BootStep, RunnerPorts } from '../runnerPorts.js'
import { startInterval } from '../../../platform/async/timers.js'

function run(ports: RunnerPorts): BootMade<'streamingInput'> {
  const { inputPrompt, setAppState } = ports
  const streamingInput = typeof inputPrompt !== 'string'
  settingsChangeDetector.subscribe(source => {
    applySettingsChange(source, setAppState)
  })
  if (process.versions.bun) {
    const bunGc = (globalThis as { Bun?: { gc?: (full: boolean) => void } }).Bun
    startInterval(() => bunGc?.gc?.(true), 1000).unref?.()
  }
  return { streamingInput }
}

export const wireProcess: BootStep<'streamingInput'> = { name: 'wireProcess', makes: ['streamingInput'], run }
