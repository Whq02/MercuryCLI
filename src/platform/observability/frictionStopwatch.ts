import { keysOf } from '../primitives/entriesOf.js'

export type FrictionTransition = 'screen-switch' | 'picker-open'

const FRICTION_BUDGETS_MS: Record<FrictionTransition, number> = {
  'screen-switch': 250,
  'picker-open': 250,
}

const MAX_SAMPLES = 50

interface TransitionSlot {
  samples: number[]
  pendingStartMs: number | null
}

function freshSlot(): TransitionSlot {
  return { samples: [], pendingStartMs: null }
}

const slots: Record<FrictionTransition, TransitionSlot> = {
  'screen-switch': freshSlot(),
  'picker-open': freshSlot(),
}

function pushSample(slot: TransitionSlot, ms: number): void {
  if (!Number.isFinite(ms) || ms < 0) return
  slot.samples.push(ms)
  if (slot.samples.length > MAX_SAMPLES) {
    slot.samples.splice(0, slot.samples.length - MAX_SAMPLES)
  }
}

export function markTransitionStart(name: FrictionTransition): void {
  slots[name].pendingStartMs = Date.now()
}

export function markTransitionEnd(name: FrictionTransition): void {
  const slot = slots[name]
  if (slot.pendingStartMs === null) return
  pushSample(slot, Date.now() - slot.pendingStartMs)
  slot.pendingStartMs = null
}

interface FrictionRow {
  transition: FrictionTransition
  budgetMs: number
  lastMs: number | null
  worstMs: number | null
  samples: number
  over: boolean
}

export function frictionSnapshot(): FrictionRow[] {
  return keysOf(slots).map(transition => {
    const slot = slots[transition]
    const last = slot.samples.length > 0 ? slot.samples[slot.samples.length - 1]! : null
    const worst = slot.samples.length > 0 ? Math.max(...slot.samples) : null
    const budgetMs = FRICTION_BUDGETS_MS[transition]
    return {
      transition,
      budgetMs,
      lastMs: last,
      worstMs: worst,
      samples: slot.samples.length,
      over: last !== null && last > budgetMs,
    }
  })
}
