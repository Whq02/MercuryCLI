const required = new Set([
  '--log-file', '--format', '--input', '--schema', '--reasoning-mode', '--max-turns', '--budget',
  '--brief', '--brief-file', '--brief-add', '--brief-add-file', '--host-brief-add',
  '--mode', '--draft', '--replay-to', '--restore-files', '--model', '--effort', '--agent', '--backup-model',
  '--meter-tag', '--project', '--config', '--session-id', '--title', '--agent-defs', '--config-layers', '--extension',
  '--seat-id', '--seat', '--crew', '--seat-color', '--parent', '--role',
])
const optional = new Set(['--debug', '-r', '--resume', '--pr', '-w', '--worktree'])
const variadic = new Set(['--allowed-tools', '--toolset', '--block-tools', '--mcp', '--provider-preview'])

function* optionIndexes(args: readonly string[]): Generator<number> {
  for (let i = 0; i < args.length; i++) {
    const token = args[i]!
    if (token === '--') return
    yield i
    const equal = token.indexOf('=')
    if (equal >= 0) continue
    if (required.has(token)) { i++; continue }
    if (optional.has(token)) {
      if (args[i + 1] !== undefined && !args[i + 1]!.startsWith('-')) i++
    } else if (variadic.has(token)) {
      while (args[i + 1] !== undefined && !args[i + 1]!.startsWith('-')) i++
    }
  }
}

export function readSessionOption(args: readonly string[], name: string): { present: boolean; value?: string } {
  let result: { present: boolean; value?: string } = { present: false }
  for (const i of optionIndexes(args)) {
    const token = args[i]!
    const equal = token.indexOf('=')
    const flag = equal < 0 ? token : token.slice(0, equal)
    if (flag === name) result = { present: true, value: equal < 0 ? args[i + 1] : token.slice(equal + 1) }
  }
  return result
}

export function readSessionOptionValues(args: readonly string[], name: string): string[] | null {
  let values: string[] | null = null
  for (const i of optionIndexes(args)) {
    const token = args[i]!
    const equal = token.indexOf('=')
    if ((equal < 0 ? token : token.slice(0, equal)) !== name) continue
    values ??= []
    if (equal >= 0) values.push(token.slice(equal + 1))
    else for (let next = i + 1; args[next] !== undefined && !args[next]!.startsWith('-'); next++) values.push(args[next]!)
  }
  return values
}

export function inspectSessionArgs(args: readonly string[]): { command?: string; commandAt?: number; format?: string; input?: string; runner: boolean; outputRequest: boolean } {
  let command: string | undefined
  let commandAt: number | undefined
  let outputRequest = false
  for (const i of optionIndexes(args)) {
    const token = args[i]!
    const flag = token.split('=', 1)[0]!
    if (['--help', '-h', '--version', '-v', '-V'].includes(flag)) outputRequest = true
    if (!token.startsWith('-') && command === undefined) {
      command = token
      commandAt = i
    }
  }
  return {
    command,
    commandAt,
    format: readSessionOption(args, '--format').value,
    input: readSessionOption(args, '--input').value,
    runner: command === 'run' || command === 'runner',
    outputRequest,
  }
}

const PROCESS_DOOR_FLAGS = ['--lsp-ts-sidecar', '--lsp-web-sidecar', '--mercury-host-job', '--mercury-tcp-bridge'] as const

export type ProcessDoorFlag = (typeof PROCESS_DOOR_FLAGS)[number]

export function processDoorFlag(first: string | undefined): ProcessDoorFlag | undefined {
  return PROCESS_DOOR_FLAGS.find(flag => flag === first)
}

export function startsASession(invocation: ReturnType<typeof inspectSessionArgs>): boolean {
  return (invocation.command === undefined || /\s/.test(invocation.command)) && !invocation.outputRequest
}

export function answersInRows(invocation: ReturnType<typeof inspectSessionArgs>): boolean {
  return (
    invocation.command === 'run' &&
    (invocation.format === 'rows' || invocation.format === 'json') &&
    invocation.input !== 'rows' &&
    !invocation.outputRequest
  )
}

export function isSessionRunArgv(): boolean {
  const argv: readonly string[] = process.argv
  return inspectSessionArgs(argv.slice(2)).runner
}

export function isInstallDryRunArgv(): boolean {
  const argv: readonly string[] = process.argv
  const args = argv.slice(2)
  return inspectSessionArgs(args).command === 'install' && readSessionOption(args, '--dry-run').present
}

export const OWN_DOOR_VERBS = new Set(['acp', 'cloud', 'daemon', 'host'])
