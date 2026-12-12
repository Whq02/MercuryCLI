const scriptEntrypoints = new Map<string, boolean>([
  ['invoke-command', true],
  ['invoke-expression', false],
  ['start-job', true],
  ['start-threadjob', true],
  ['register-scheduledjob', true],
  ['register-engineevent', false],
  ['register-objectevent', false],
  ['register-wmievent', false],
  ['new-pssession', false],
  ['enter-pssession', false],
])

export const DANGEROUS_SCRIPT_BLOCK_CMDLETS: Set<string> = new Set(scriptEntrypoints.keys())
export const FILEPATH_EXECUTION_CMDLETS: Set<string> = new Set(
  [...scriptEntrypoints].flatMap(([name, takesFile]) => takesFile ? [name] : []),
)
export const MODULE_LOADING_CMDLETS: Set<string> = new Set(
  'import-module ipmo install-module save-module update-module install-script save-script'.split(' '),
)
