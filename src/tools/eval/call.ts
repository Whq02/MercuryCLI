import type { ToolCall, ToolChecks } from '../kit/tool.js'
import { getCwd } from '../../platform/files/cwd.js'
import { assertLeasesAllowProgram, leaseDenialForProgram } from '../../permissions/rules/filesystem.js'
import { evalCodePermission, inlineScriptWriteTargets } from '../../permissions/rules/shellProtectedPaths.js'
import { ownerFromToolUseContext } from '../../engine/run-owner/resolveOwner.js'
import { evalKernelManager } from '../engines/eval-kernels/kernelManager.js'
import { makeEvalBridgeServer, type BridgeScreenshot } from '../engines/eval-kernels/evalBridge.js'
import type { EvalToolProgress } from '../kit/toolProgress.js'
import { startInterval, startTimeout, stopInterval, stopTimeout } from '../../platform/async/timers.js'
import type { EvalToolInput, EvalToolOutput } from './EvalTool.js'

const PROGRESS_THROTTLE_MS = 300
const RUNNING_TICK_MS = 1000

export const evalCall: ToolCall<EvalToolInput, EvalToolOutput, EvalToolProgress> = async (input, context, canUseTool, _parent, onProgress) => {
  assertLeasesAllowProgram(input.code, inlineScriptWriteTargets(input.code))
  const toolUseId = context.toolUseId ?? 'eval'
  const owner = String(ownerFromToolUseContext(context))
  const cwd = getCwd()

  const cellAbort = new AbortController()
  const onSessionAbort = (): void => cellAbort.abort()
  context.abortController.signal.addEventListener('abort', onSessionAbort, { once: true })

  const emit = (data: EvalToolProgress): void => {
    onProgress?.({ toolUseID: toolUseId, data })
  }
  let screenshot: BridgeScreenshot | undefined
  const bridgeCalls = new Map<string, { started: number; elapsed?: number }>()
  const serveBridge = makeEvalBridgeServer({
    owner: ownerFromToolUseContext(context),
    context,
    canUseTool,
    cellAbort,
    onNested: message => {
      const now = performance.now()
      const blocks = message.message.content
      if (Array.isArray(blocks)) for (const block of blocks) {
        if (block.type === 'tool_use' && !bridgeCalls.has(block.id)) bridgeCalls.set(block.id, { started: now })
        if (block.type === 'tool_result') {
          const call = bridgeCalls.get(block.tool_use_id)
          if (call && call.elapsed === undefined) call.elapsed = now - call.started
        }
      }
      emit({ type: 'eval_progress', kind: 'nested', message })
    },
    onScreenshot: captured => {
      screenshot = captured
    },
  })

  let pendingTail = ''
  let pendingStream: 'stdout' | 'stderr' = 'stdout'
  let lastEmit = 0
  let flushTimer: ReturnType<typeof setTimeout> | null = null
  let lastOutputLine = ''
  const flushTail = (): void => {
    if (!pendingTail) return
    const tail = pendingTail.slice(-2_000)
    lastOutputLine = tail.trimEnd().split('\n').at(-1) ?? ''
    emit({
      type: 'eval_progress',
      kind: 'output',
      stream: pendingStream,
      tail,
      language: input.language,
      ...(input.title ? { title: input.title } : {}),
    })
    lastEmit = Date.now()
    pendingTail = ''
  }
  let runningTimer: ReturnType<typeof setInterval> | null = null
  const onCellStarted = ({ budgetMs }: { budgetMs: number | null }): void => {
    const startedAt = Date.now()
    const tick = (): void =>
      emit({
        type: 'eval_progress',
        kind: 'running',
        elapsedSeconds: Math.floor((Date.now() - startedAt) / 1000),
        ...(budgetMs !== null ? { budgetMs } : {}),
        ...(lastOutputLine !== '' ? { tail: lastOutputLine } : {}),
        language: input.language,
        ...(input.title ? { title: input.title } : {}),
      })
    tick()
    runningTimer = startInterval(tick, RUNNING_TICK_MS)
    runningTimer.unref?.()
  }

  try {
    const outcome = await evalKernelManager.runCell({
      owner,
      cwd,
      input: {
        language: input.language,
        code: input.code,
        ...(input.title !== undefined ? { title: input.title } : {}),
        ...(input.timeoutSeconds !== undefined ? { timeoutSeconds: input.timeoutSeconds } : {}),
        ...(input.reset !== undefined ? { reset: input.reset } : {}),
      },
      abortSignal: context.abortController.signal,
      serveBridge,
      onCellStarted,
      onLiveOutput: (stream, chunk) => {
        pendingStream = stream
        pendingTail += chunk
        const now = Date.now()
        if (now - lastEmit >= PROGRESS_THROTTLE_MS) flushTail()
        else if (!flushTimer) {
          flushTimer = startTimeout(() => {
            flushTimer = null
            flushTail()
          }, PROGRESS_THROTTLE_MS)
          flushTimer.unref?.()
        }
      },
    })
    flushTail()
    const data: EvalToolOutput = {
      ...outcome,
      bridgeTools: { calls: bridgeCalls.size, elapsedMs: Math.round([...bridgeCalls.values()].reduce((sum, call) => sum + (call.elapsed ?? performance.now() - call.started), 0)) },
      language: input.language,
      ...(input.title !== undefined ? { title: input.title } : {}),
      ...(screenshot !== undefined ? { screenshot } : {}),
    }
    return { data }
  } finally {
    if (flushTimer) stopTimeout(flushTimer)
    if (runningTimer) stopInterval(runningTimer)
    context.abortController.signal.removeEventListener('abort', onSessionAbort)
    cellAbort.abort()
  }
}

export const evalChecks = {
  async checkPermissions(input: EvalToolInput) {
    const floor = await evalCodePermission(input.code, getCwd())
    if (floor) return floor
    const leased = leaseDenialForProgram(input.code, inlineScriptWriteTargets(input.code))
    if (leased !== null) return leased
    const message = `Run a ${input.language} cell${input.title ? ` — ${input.title}` : ''}`
    return { behavior: 'passthrough' as const, message, decisionReason: { type: 'other' as const, reason: message } }
  },
} satisfies ToolChecks<EvalToolInput>
