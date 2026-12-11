import { INPUT_ROW_TYPES, type ErrorClass, type OutcomeRow } from './rows.js'
import type { RowReadFailure } from './parse.js'
import { quoted, type Issue } from './validate.js'

export type RunExit = { code: number | null; signal: NodeJS.Signals | null; stderr: string }
export type Door = 'run' | 'runner'

const stderrLines = (exit: RunExit): string[] => exit.stderr.split('\n').map(line => line.trim()).filter(line => line !== '')

export class MercuryError extends Error {
  override readonly name: string = 'MercuryError'
  code?: number
  data?: unknown
  exit: RunExit | null
  constructor(message: string, exit: RunExit | null, options?: ErrorOptions) {
    super(message, options)
    this.exit = exit
  }
}

export class MercuryTimeoutError extends MercuryError {
  override readonly name = 'MercuryTimeoutError'
  constructor(readonly method: string, readonly timeoutMs: number) {
    super(`${method}: no answer within ${timeoutMs} ms; check the runner before retrying or increase the timeout`, null)
  }
}

export class MercuryConnectionError extends MercuryError {
  override readonly name = 'MercuryConnectionError'
}
export class MercuryOutcomeError extends MercuryError {
  override readonly name = 'MercuryOutcomeError'
  readonly errorClass: ErrorClass | undefined
  readonly detail: readonly string[]
  constructor(readonly outcome: OutcomeRow) {
    const detail = outcome.error?.detail ?? []
    super([outcome.error?.message ?? `turn ended with status ${outcome.status}`, ...detail, ...wayOut(outcome)].join('\n'), null)
    this.errorClass = outcome.error?.class
    this.detail = detail
  }
}

function wayOut(outcome: OutcomeRow): string[] {
  if (outcome.error?.class === 'auth') return ['from this package: sign in once in a terminal with `mercury auth login`; `mercury auth status` shows what Mercury holds, and `mercury models` lists the ids the model option takes']
  if (outcome.error?.class !== 'blocked') return []
  const said = (outcome.error.detail ?? []).join('\n')
  const denied = new Set((outcome.denials ?? []).map(denial => denial.tool))
  const tools = (/--allowed-tools (\S+)/.exec(said)?.[1] ?? '').split(',').filter(tool => denied.has(tool))
  const lines = said.includes('the question is answered') ? ['from this package: answer the question yourself with connect({ onPermissionRequest }), allowing the ask of AskUserQuestion with input.answers, or put the answer in the prompt'] : []
  if (tools.length > 0) lines.push(`from this package: pre-approve with allowedTools: [${tools.map(tool => `'${tool}'`).join(', ')}], choose a mode that does not stop there, or answer each ask yourself with connect({ onPermissionRequest })`)
  return lines.length > 0 ? lines : ['from this package: choose a mode that does not stop there, or answer each ask yourself with connect({ onPermissionRequest })']
}

export class MercuryRefusal extends MercuryError {
  override readonly name = 'MercuryRefusal'
  readonly outcome: OutcomeRow | null
  readonly errorClass: ErrorClass
  readonly detail: readonly string[]
  constructor(outcome: OutcomeRow | null, exit: RunExit | null, rpc?: { message: string; code: number; data?: unknown }) {
    super(rpc?.message ?? outcome?.error?.message ?? 'The request was refused', exit)
    this.code = rpc?.code
    this.data = rpc?.data
    this.outcome = outcome
    this.errorClass = outcome?.error?.class ?? 'option'
    this.detail = outcome?.error?.detail ?? []
  }
}

export class MercuryUsageError extends MercuryError {
  override readonly name = 'MercuryUsageError'
  readonly door: Door
  constructor(exit: RunExit, door: Door = 'run') {
    super(stderrLines(exit)[0] ?? `mercury ${door} refused the command line (exit 2) and wrote no reason`, exit)
    this.door = door
  }
}

export class MercuryExitError extends MercuryError {
  override readonly name = 'MercuryExitError'
  readonly door: Door
  constructor(exit: RunExit, door: Door = 'run', fallback?: string) {
    const why = exit.signal !== null ? `ended by ${exit.signal}` : `exited ${exit.code ?? 'without a code'}`
    const reason = stderrLines(exit).at(-1) ?? fallback
    const library = /error while loading shared libraries: libatomic\.so\.1\b/.test(reason ?? '') ? ' (Mercury needs the libatomic library: install the package libatomic1 on Debian and Ubuntu with `apt-get install libatomic1`, libatomic on Fedora and RHEL)' : ''
    super(`mercury ${door} ${why} before ${door === 'run' ? 'an outcome row' : 'the session was closed'}${reason !== undefined ? `: ${reason}` : ''}${library}`, exit)
    this.door = door
  }
}

const searchedOnNoPath = (command: string, env: NodeJS.ProcessEnv | undefined): boolean => env !== undefined && !/[\\/]/.test(command) && !Object.keys(env).some(key => (process.platform === 'win32' ? key.toUpperCase() : key) === 'PATH' && env[key])

export class MercurySpawnError extends MercuryError {
  override readonly name = 'MercurySpawnError'
  readonly command: string
  constructor(command: string, cause: unknown, env?: NodeJS.ProcessEnv) {
    const detail = cause instanceof Error ? cause.message : String(cause)
    const hint = !/ENOENT|not found/i.test(detail) ? '' : searchedOnNoPath(command, env) ? ` (the env option replaces the child's environment and the one given has no PATH to find ${command} on: spread the host's, env: { ...process.env, MY_VAR: '1' })` : ' (install Mercury CLI from https://mercury-cli.ai or pass the executable path in the mercury option)'
    super(`could not start ${JSON.stringify(command)}: ${detail}${hint}`, null, { cause })
    this.command = command
  }
}

export class MercuryWireError extends MercuryError {
  override readonly name = 'MercuryWireError'
  readonly line: string
  readonly reason: RowReadFailure
  readonly rowType: string | undefined
  readonly issues: readonly Issue[]
  readonly sent: boolean
  constructor(line: string, reason: RowReadFailure, rowType: string | undefined, issues: readonly Issue[], exit: RunExit | null, words?: string, sent = false) {
    const detail = issues.length > 0 ? `: ${issues.slice(0, 3).map(issue => (issue.path !== '' ? `${issue.path}: ${issue.message}` : words === undefined ? `row: ${issue.message}` : issue.message)).join('; ')}` : ''
    super(`${words ?? `a stdout line is not a row or message the package knows (${reason}${rowType !== undefined ? ` ${rowType}` : ''})`}${detail}`, exit)
    this.line = line
    this.reason = reason
    this.rowType = rowType
    this.issues = issues
    this.sent = sent
  }
}

export const textOf = (value: unknown): string => {
  try { return JSON.stringify(value) ?? String(value) } catch { return String(value) }
}

export function paramsError(method: string, params: unknown, issues: readonly Issue[]): MercuryWireError {
  return new MercuryWireError(textOf(params), 'invalid', method, issues, null, `${method}: the params are not what the method takes`, true)
}

export function inputRowError(row: unknown, read: { reason: RowReadFailure; type?: string; issues: readonly Issue[] }): MercuryWireError {
  const types = INPUT_ROW_TYPES.join(', ')
  const words = read.reason === 'invalid' ? `the ${read.type} row is not what Mercury takes` : read.reason === 'unknown_type' ? `${quoted(read.type)} is not a type of input row (${types})` : `an input row is an object with a type (${types})`
  return new MercuryWireError(textOf(row), read.reason, read.type, read.issues, null, words, true)
}
