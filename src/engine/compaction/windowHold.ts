import type { OwnerKey } from '../run-owner/ownerKey.js'
import { registerOwnerScopedStore } from '../run-owner/ownerLifecycle.js'
import { OwnerScopedStore } from '../run-owner/ownerScopedStore.js'
import {
  autoFoldWindowIsInputLimit,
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

function holdOf(owner: OwnerKey, model: string): WindowHold {
  const hold = holds.get(owner)
  const window = resolveAutoFoldWindow(model).window
  if (hold.window !== window) {
    hold.window = window
    hold.heldAt = 0
    hold.told = false
  }
  return hold
}

export function chosenBelowModel(model: string): boolean {
  return getBlockingLimit(model) < getModelBlockingLimit(model)
}

export function holdAt(owner: OwnerKey, model: string, tokens: number): void {
  if (chosenBelowModel(model)) holdOf(owner, model).heldAt = Math.max(1, Math.floor(tokens))
}

function releaseHold(owner: OwnerKey, model: string): void {
  const hold = holdOf(owner, model)
  hold.heldAt = 0
  hold.told = false
}

export function settleHoldAfterFold(owner: OwnerKey, model: string, landedAt: number, ceiling: number): void {
  if (!chosenBelowModel(model)) return
  if (landedAt >= Math.min(ceiling, getBlockingLimit(model))) holdAt(owner, model, landedAt)
  else releaseHold(owner, model)
}

type WorkingWindow = { window: number; foldLine: number; blockingLimit: number; wall: number; holds: number }

export function workingWindow(owner: OwnerKey, model: string, tokens: number): WorkingWindow {
  const window = resolveAutoFoldWindow(model).window
  const foldLine = getAutoFoldThreshold(model)
  const blockingLimit = getBlockingLimit(model)
  const wall = getModelBlockingLimit(model)
  const under = (lines: Omit<WorkingWindow, 'wall' | 'holds'>): WorkingWindow => ({ ...lines, wall, holds: tokens < lines.blockingLimit ? lines.blockingLimit : wall })
  if (!chosenBelowModel(model)) return under({ window, foldLine, blockingLimit })
  if (tokens < foldLine) releaseHold(owner, model)
  const { heldAt } = holdOf(owner, model)
  if (heldAt === 0) return under({ window, foldLine, blockingLimit })
  return under({
    window: Math.min(modelMaxWindow(model), heldAt + window),
    foldLine: Math.min(getModelFoldThreshold(model, 0), heldAt + foldLine),
    blockingLimit: Math.min(wall, heldAt + blockingLimit),
  })
}

export type OverWindowFacts = { tokens: number; chosen: number; own: number; inputLimit: boolean }

export function overWindowFacts(owner: OwnerKey, model: string, tokens: number): OverWindowFacts | null {
  if (!chosenBelowModel(model) || tokens < getBlockingLimit(model) || tokens >= getModelBlockingLimit(model)) return null
  const hold = holdOf(owner, model)
  if (hold.told) return null
  hold.told = true
  const own = modelMaxWindow(model)
  return { tokens, chosen: hold.window, own, inputLimit: autoFoldWindowIsInputLimit(model, own) }
}
