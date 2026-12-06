import type { EngineLadderRung } from './contracts.js'
import { ENGINE_SPEAKER } from './server/identity.js'

type EngineRefusalKind = 'port' | 'memory' | 'not-pulled' | 'family' | 'exited' | 'other'

export type EngineRefusal = {
  kind: EngineRefusalKind
  line: string
  port?: number
  needGib?: number
  leftGib?: number
  window?: number
  nextWindow?: number
  cacheGibAt?: number
}

const ENGINE_PREFIX = new RegExp(`^${ENGINE_SPEAKER}:\\s*`)
const SPOKEN_ASIDE = new RegExp(`^\\[(?:${ENGINE_SPEAKER}|llama\\.cpp)\\] `)

function lastStderrLine(text: string): string {
  const lines = text
    .split(/\r?\n/)
    .map(line => line.replace(/\x1b\[[0-9;]*[A-Za-z]/g, '').trim())
    .filter(line => line !== '' && !line.startsWith('warning:') && !SPOKEN_ASIDE.test(line))
  return lines[lines.length - 1] ?? ''
}

const GIBS = /(?<!\d)(\d+(?:\.\d+)?)\s*GiB/g

function gibsOf(line: string): number[] {
  return [...line.matchAll(GIBS)].map(match => Number(match[1]))
}

export function readEngineRefusal(stderr: string, context: { window?: number; ladder?: readonly EngineLadderRung[]; exit?: { code: number | null; signal: string | null } } = {}): EngineRefusal {
  const raw = lastStderrLine(stderr)
  const line = raw.replace(ENGINE_PREFIX, '').trim()
  const port = /cannot listen on ([^\s:]+):(\d+) \(AddressInUse\)/.exec(line)
  if (port) return { kind: 'port', line, port: Number(port[2]) }
  if (/is not in the Hugging Face cache/.test(line)) return { kind: 'not-pulled', line }
  if (/no backend for/.test(line)) return { kind: 'family', line }
  if (/more than the .* left under the load limit|lower --context/.test(line)) {
    const { needGib, leftGib } = /GiB the GPU has/.test(line) ? cacheRoom(gibsOf(line), context.ladder?.find(rung => rung.window === context.window)?.fit.parts.cacheGib) : { needGib: gibsOf(line)[0], leftGib: gibsOf(line)[1] }
    const window = Number(/(?<!\d)(\d+)-token/.exec(line)?.[1]) || context.window
    const next = nextWindowUnder(context.ladder, context.window, leftGib)
    return {
      kind: 'memory',
      line,
      ...(needGib !== undefined ? { needGib } : {}),
      ...(leftGib !== undefined ? { leftGib } : {}),
      ...(window !== undefined ? { window } : {}),
      ...(next !== undefined ? { nextWindow: next.window, cacheGibAt: next.cacheGib } : {}),
    }
  }
  const spoken = ENGINE_PREFIX.test(raw) ? line : ''
  if (context.exit !== undefined && (context.exit.signal !== null || spoken === '')) {
    return { kind: 'exited', line: spoken === '' ? exitWords(context.exit) : spoken }
  }
  return { kind: 'other', line: spoken === '' ? exitWords(context.exit) : spoken }
}

function exitWords(exit: { code: number | null; signal: string | null } | undefined): string {
  if (exit === undefined) return 'the engine stopped without a word'
  if (exit.signal !== null) return `signal ${signalNumber(exit.signal)} (${signalName(exit.signal)})`
  return `exit ${exit.code ?? 'unknown'}`
}

const SIGNALS: Record<string, number> = { SIGHUP: 1, SIGINT: 2, SIGQUIT: 3, SIGILL: 4, SIGABRT: 6, SIGBUS: 10, SIGKILL: 9, SIGSEGV: 11, SIGTERM: 15 }
const SIGNAL_WORDS: Record<string, string> = { SIGKILL: 'killed', SIGTERM: 'terminated', SIGINT: 'interrupted', SIGSEGV: 'crashed', SIGABRT: 'aborted', SIGBUS: 'crashed', SIGILL: 'crashed', SIGHUP: 'hung up', SIGQUIT: 'quit' }

function signalNumber(signal: string): number | string {
  return SIGNALS[signal] ?? signal
}

function signalName(signal: string): string {
  return SIGNAL_WORDS[signal] ?? signal.toLowerCase()
}

function cacheRoom([needs, has]: number[], cacheGib: number | undefined): { needGib: number | undefined; leftGib: number | undefined } {
  if (needs === undefined || has === undefined || cacheGib === undefined) return { needGib: needs, leftGib: undefined }
  return { needGib: cacheGib, leftGib: Math.max(0, has - (needs - cacheGib)) }
}

function nextWindowUnder(ladder: readonly EngineLadderRung[] | undefined, window: number | undefined, leftGib: number | undefined): { window: number; cacheGib: number } | undefined {
  if (ladder === undefined || window === undefined || leftGib === undefined) return undefined
  const below = ladder.filter(rung => rung.window < window && rung.fit.parts.cacheGib <= leftGib)
  const pick = below[below.length - 1]
  return pick === undefined ? undefined : { window: pick.window, cacheGib: pick.fit.parts.cacheGib }
}
