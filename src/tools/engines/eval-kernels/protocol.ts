
import { z } from 'zod/v4'
import { logForDebugging } from '../../../platform/logs/debugLog.js'


const readyFrame = z.object({ t: z.literal('ready'), token: z.string() })
const startedFrame = z.object({ t: z.literal('started'), token: z.string(), id: z.string() })
const displayFrame = z.object({
  t: z.literal('display'),
  token: z.string(),
  id: z.string(),
  mime: z.string(),
  data: z.string(),
  b64: z.boolean().optional(),
})
const resultFrame = z.object({
  t: z.literal('result'),
  token: z.string(),
  id: z.string(),
  repr: z.string(),
})
const errorFrame = z.object({
  t: z.literal('error'),
  token: z.string(),
  id: z.string(),
  name: z.string(),
  value: z.string(),
  traceback: z.string(),
  survived: z.array(z.string()).optional(),
  declared: z.array(z.string()).optional(),
})
const doneFrame = z.object({
  t: z.literal('done'),
  token: z.string(),
  id: z.string(),
  status: z.enum(['ok', 'error', 'cancelled']),
  cancelled: z.boolean().optional(),
})
const bridgeFrame = z.object({
  t: z.literal('bridge'),
  token: z.string(),
  bridgeId: z.string(),
  id: z.string(),
  kind: z.enum(['tool', 'read_file', 'agent', 'completion', 'width', 'sample']),
  payload: z.unknown(),
})

const runnerFrameSchema = z.discriminatedUnion('t', [
  readyFrame,
  startedFrame,
  displayFrame,
  resultFrame,
  errorFrame,
  doneFrame,
  bridgeFrame,
])

export type RunnerFrame = z.infer<typeof runnerFrameSchema>
export type BridgeRequestFrame = z.infer<typeof bridgeFrame>


type HostFrame =
  | { t: 'hello'; token: string; cwd: string }
  | { t: 'exec'; id: string; code: string; seq: number }
  | { t: 'interrupt'; id: string; token: string }
  | { t: 'bridge_result'; bridgeId: string; ok: boolean; value?: unknown; error?: string; errorKind?: 'permission' | 'cancelled' | 'error' }
  | { t: 'bye' }

export function encodeHostFrame(frame: HostFrame): string {
  return `${JSON.stringify(frame)}\n`
}

const MAX_RUNNER_FRAME_CHARS = 64 * 1024 * 1024

export class RunnerFrameDecoder {
  private pending: string[] = []
  private pendingChars = 0
  private overflowed = false
  constructor(private readonly token: string) {}

  push(chunk: string): RunnerFrame[] {
    const frames: RunnerFrame[] = []
    let from = 0
    for (;;) {
      const nl = chunk.indexOf('\n', from)
      if (nl < 0) break
      const piece = chunk.slice(from, nl)
      from = nl + 1
      const chars = this.pendingChars + piece.length
      const overflowed = this.overflowed || chars > MAX_RUNNER_FRAME_CHARS
      const line = overflowed || this.pending.length === 0 ? piece : this.pending.join('') + piece
      this.pending = []
      this.pendingChars = 0
      this.overflowed = false
      if (overflowed) {
        logForDebugging(`eval protocol: dropped a ${chars}-char frame, over the ${MAX_RUNNER_FRAME_CHARS}-char frame cap`)
        continue
      }
      const frame = this.frameOf(line)
      if (frame !== null) frames.push(frame)
    }
    this.hold(chunk.slice(from))
    return frames
  }

  private hold(rest: string): void {
    if (rest === '') return
    this.pendingChars += rest.length
    if (this.overflowed) return
    if (this.pendingChars > MAX_RUNNER_FRAME_CHARS) {
      this.pending = []
      this.overflowed = true
      return
    }
    this.pending.push(rest)
  }

  private frameOf(line: string): RunnerFrame | null {
    if (!line.trim()) return null
    let raw: unknown
    try {
      raw = JSON.parse(line)
    } catch {
      logForDebugging(`eval protocol: dropped non-JSON line (${line.length} chars)`)
      return null
    }
    const parsed = runnerFrameSchema.safeParse(raw)
    if (!parsed.success) {
      logForDebugging('eval protocol: dropped malformed frame')
      return null
    }
    if (parsed.data.token !== this.token) {
      logForDebugging('eval protocol: dropped frame with wrong token')
      return null
    }
    return parsed.data
  }
}
