import { passedOver } from '../errors/passedOver.js'

const STREAM_GONE_CODES = new Set(['EPIPE', 'EIO', 'ENXIO', 'EBADF'])

const PEER_GONE_WRITE_CODES = new Set([
  ...STREAM_GONE_CODES,
  'ECONNRESET',
  'ERR_STREAM_DESTROYED',
  'ERR_STREAM_WRITE_AFTER_END',
])

export function isPeerGoneWriteError(error: unknown): boolean {
  const code = (error as NodeJS.ErrnoException | null)?.code
  return typeof code === 'string' && PEER_GONE_WRITE_CODES.has(code)
}

function handleStreamGoneErrors(stream: NodeJS.WriteStream | NodeJS.ReadStream, onGone?: (code: string) => void, onHandoverFault?: (code: string, syscall: string) => void): void {
  stream.on('error', (error: NodeJS.ErrnoException) => {
    if (onHandoverFault && consoleLentOrJustReturned()) {
      const code = error.code ?? 'EUNKNOWN'
      const syscall = error.syscall ?? 'read'
      onHandoverFault(code, syscall)
      stdinRecovery?.(code, syscall)
      return
    }
    if (error.code === undefined || !STREAM_GONE_CODES.has(error.code)) throw error
    try {
      stream.destroy()
    } catch (failure) {
      passedOver(failure)
    }
    onGone?.(error.code)
  })
}

export function registerProcessOutputErrorHandlers(): void {
  handleStreamGoneErrors(process.stdout)
  handleStreamGoneErrors(process.stderr)
}

const CONSOLE_HANDBACK_GRACE_MS = 5000
let consoleLentDepth = 0
let consoleReturnedAt = 0

export function markConsoleLent(): void {
  consoleLentDepth += 1
}

export function markConsoleReturned(): void {
  consoleLentDepth = Math.max(0, consoleLentDepth - 1)
  consoleReturnedAt = Date.now()
}

export function isConsoleLent(): boolean {
  return consoleLentDepth > 0
}

function consoleLentOrJustReturned(): boolean {
  const now: number = Date.now()
  return consoleLentDepth > 0 || (consoleReturnedAt > 0 && now - consoleReturnedAt < CONSOLE_HANDBACK_GRACE_MS)
}

type StdinRecovery = (code: string, syscall: string) => void
let stdinRecovery: StdinRecovery | null = null

export function setStdinRecovery(recovery: StdinRecovery | null): void {
  stdinRecovery = recovery
}

type InputErrorHandlers = { onGone: (code: string) => void; onHandoverFault: (code: string, syscall: string) => void }
let inputErrorHandlers: InputErrorHandlers | null = null
let movedTerminalInput: NodeJS.ReadStream | null = null

export function registerProcessInputErrorHandler(onGone: (code: string) => void, onHandoverFault: (code: string, syscall: string) => void): void {
  inputErrorHandlers = { onGone, onHandoverFault }
  handleStreamGoneErrors(process.stdin, onGone, onHandoverFault)
}

export function terminalInput(): NodeJS.ReadStream {
  return movedTerminalInput ?? process.stdin
}

export function moveTerminalInput(stream: NodeJS.ReadStream): void {
  movedTerminalInput = stream
  if (inputErrorHandlers !== null) handleStreamGoneErrors(stream, inputErrorHandlers.onGone, inputErrorHandlers.onHandoverFault)
}

export function writeToStderr(data: string): void {
  if (process.stderr.destroyed) return
  process.stderr.write(data)
}
