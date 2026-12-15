import { noteOpenaiSourceIdentity, openaiLimitWindow, openaiObservedWall, type OpenaiLimitSource, type OpenaiLimitWindow } from './openaiLimitState.js'
import { openaiSourceIdentity, resolveOpenaiAccount } from './openaiAccounts.js'

type OpenaiWindowFact = { source: OpenaiLimitSource; resetsAtMs: number; observedAtMs: number; state?: 'clear' }

function activeSource(): OpenaiLimitSource | undefined {
  const active = resolveOpenaiAccount()
  if (active === undefined) return undefined
  noteOpenaiSourceIdentity(active.kind, openaiSourceIdentity(active.kind))
  return active.kind
}

export function activeOpenaiWindow(): OpenaiLimitWindow {
  const source = activeSource()
  return source === undefined ? { state: 'clear' } : openaiLimitWindow(source)
}

export function openaiWindowFact(): OpenaiWindowFact | undefined {
  const source = activeSource()
  if (source === undefined) return undefined
  const window = openaiLimitWindow(source)
  if (window.state === 'limited') return { source, resetsAtMs: window.resetsAtMs, observedAtMs: window.observedAtMs }
  const observed = openaiObservedWall(source)
  return observed === null ? undefined : { source, ...observed, state: 'clear' }
}
