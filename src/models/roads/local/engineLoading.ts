import { ENGINE_LOAD_WAIT_MS, ENGINE_SERVED_BY, ENGINE_WORDS } from '../../local-engine/server/identity.js'
import { pollUntil } from '../../../platform/async/deadline.js'
import { probeAnswer } from '../localLiveness.js'
import type { RequestWaitV1 } from '../streamIdleBudget.js'
import { LOCAL_PROBE_TIMEOUT_MS, localProbeTargets } from './localDiscovery.js'

const ENGINE_LOAD_POLL_MS = 1_000

type Health = Awaited<ReturnType<typeof probeAnswer>>

export type EngineLoading = {
  wait: Extract<RequestWaitV1, { kind: 'first-byte' }>
  loaded(signal: AbortSignal): Promise<string | null>
}

function health(root: string): Promise<Health> {
  return probeAnswer(`${root}/health`, { timeoutMs: LOCAL_PROBE_TIMEOUT_MS })
}

function loadingName(answer: Health): string | undefined {
  const body = answer?.status === 503 && typeof answer.body === 'object' && answer.body !== null ? (answer.body as Record<string, unknown>) : undefined
  return body?.status === 'loading' && body.served_by === ENGINE_SERVED_BY && typeof body.model === 'string' ? body.model : undefined
}

export async function engineLoading(wire: string): Promise<EngineLoading | undefined> {
  const roots = localProbeTargets().map(target => target.root)
  const names = (await Promise.all(roots.map(health))).map(loadingName)
  const at = names.findIndex(name => name?.toLowerCase() === wire.toLowerCase())
  if (at < 0) return undefined
  const root = roots[at]!
  const name = names[at]!
  const where = `${ENGINE_WORDS} at ${new URL(root).host}`
  return {
    wait: { kind: 'first-byte', cold: false, promptTokens: 0, model: `${name} on ${where}`, budgetMs: ENGINE_LOAD_WAIT_MS, sinceMs: Date.now(), attempt: 1, phase: 'loading' },
    loaded: signal =>
      pollUntil(
        async () => {
          const answer = await health(root)
          if (answer?.status === 200) return null
          return loadingName(answer) === name ? undefined : `${where} stopped while it was loading ${name}, so the turn was not sent; its serve command says why`
        },
        ENGINE_LOAD_POLL_MS,
        ENGINE_LOAD_WAIT_MS,
        () => `${where} was still loading ${name} after ${Math.round(ENGINE_LOAD_WAIT_MS / 60_000)} min, so the turn was not sent`,
        { signal, onAbort: () => null },
      ),
  }
}
