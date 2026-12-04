import type { OwnerKey } from '../run-owner/ownerKey.js'
import { registerOwnerScopedStore } from '../run-owner/ownerLifecycle.js'
import { OwnerScopedStore } from '../run-owner/ownerScopedStore.js'
import { currentOwner, ownerFromToolUseContext, rosterOwnerFromToolUseContext } from '../run-owner/resolveOwner.js'
import {
  autoFoldWindowIsInputLimit,
  blockingLimitAt,
  chosenBelowModel,
  getAutoFoldThreshold,
  getBlockingLimit,
  getModelBlockingLimit,
  getModelFoldThreshold,
  modelMaxWindow,
  resolveAutoFoldWindow,
} from '../compaction-window/autoFoldWindow.js'

type WindowHold = { window: number; heldAt: number; told: boolean }

const holds = new OwnerScopedStore<WindowHold>({
  name: 'chosen-window-hold',
  create: () => ({ window: 0, heldAt: 0, told: false }),
  retain: hold => hold.heldAt > 0 || hold.told,
})
registerOwnerScopedStore(holds)

export type WindowHolder = { owner?: OwnerKey; agentId?: string; rosterOwner?: OwnerKey }

function holdOf(owner: OwnerKey, window: number): WindowHold {
  const hold = holds.get(owner)
  if (hold.window !== window) {
    hold.window = window
    hold.heldAt = 0
    hold.told = false
  }
  return hold
}

function ownHoldOf(holder: WindowHolder, model: string): WindowHold | null {
  const owner = ownerFromToolUseContext(holder)
  return chosenBelowModel(model) && rosterOwnerFromToolUseContext(holder) === owner ? holdOf(owner, resolveAutoFoldWindow(model).window) : null
}

export function holdAt(holder: WindowHolder, model: string, tokens: number): void {
  const hold = ownHoldOf(holder, model)
  if (hold !== null) hold.heldAt = Math.max(1, Math.floor(tokens))
}

function releaseHold(holder: WindowHolder, model: string): void {
  const hold = ownHoldOf(holder, model)
  if (hold === null) return
  hold.heldAt = 0
  hold.told = false
}

export function settleHoldAfterFold(holder: WindowHolder, model: string, landedAt: number, ceiling: number): void {
  if (landedAt >= Math.min(ceiling, getBlockingLimit(model))) holdAt(holder, model, landedAt)
  else releaseHold(holder, model)
}

type WorkingWindow = { window: number; foldLine: number; blockingLimit: number; wall: number; holds: number }

export function workingWindow(holder: WindowHolder, model: string, tokens: number): WorkingWindow {
  const window = resolveAutoFoldWindow(model).window
  const foldLine = getAutoFoldThreshold(model)
  const blockingLimit = getBlockingLimit(model)
  const wall = getModelBlockingLimit(model)
  const under = (lines: Omit<WorkingWindow, 'wall' | 'holds'>): WorkingWindow => ({ ...lines, wall, holds: tokens < lines.blockingLimit ? lines.blockingLimit : wall })
  const hold = holdOf(rosterOwnerFromToolUseContext(holder), window)
  if (blockingLimit >= wall) return under({ window, foldLine, blockingLimit })
  if (tokens < foldLine && (hold.heldAt > 0 || hold.told)) releaseHold(holder, model)
  const { heldAt } = hold
  if (heldAt === 0) return under({ window, foldLine, blockingLimit })
  const lifted = Math.min(getModelFoldThreshold(model, 0), heldAt + foldLine)
  return under({ window: Math.min(modelMaxWindow(model), heldAt + window), foldLine: lifted, blockingLimit: blockingLimitAt(model, lifted) })
}

export function knownFoldLine(model: string, tokens: number | null): number | null {
  const foldLine = getAutoFoldThreshold(model)
  const hold = holds.peek(currentOwner())
  if (hold !== undefined && hold.heldAt === 0) return foldLine
  if (!chosenBelowModel(model)) return foldLine
  if (hold === undefined) return tokens !== null && tokens >= getBlockingLimit(model) ? null : foldLine
  const heldAt = hold.window === resolveAutoFoldWindow(model).window ? hold.heldAt : 0
  return heldAt > 0 && (tokens === null || tokens >= foldLine) ? Math.min(getModelFoldThreshold(model, 0), heldAt + foldLine) : foldLine
}

export type OverWindowFacts = { tokens: number; chosen: number; own: number; inputLimit: boolean }

export function overWindowFacts(holder: WindowHolder, model: string, tokens: number): OverWindowFacts | null {
  if (tokens < getBlockingLimit(model) || tokens >= getModelBlockingLimit(model)) return null
  const hold = ownHoldOf(holder, model)
  if (hold === null || hold.told) return null
  hold.told = true
  const own = modelMaxWindow(model)
  return { tokens, chosen: hold.window, own, inputLimit: autoFoldWindowIsInputLimit(model, own) }
}
