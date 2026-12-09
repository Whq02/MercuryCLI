import { deriveLiveModelName } from '../liveModelName.js'

export const MINIMAX_OBSERVED_AT = '2026-10-17'
const MINIMAX_EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'] as const

export type MinimaxThinkingDial = 'tunable' | 'toggle'

interface MinimaxDisplayPin {
  id: string
  wireId: string
  displayName: string
  observedAt: string
  source?: string
  contextWindow: number
  outputMax?: number
  costInPerMtok?: number
  costOutPerMtok?: number
  cachedInPerMtok?: number
  longContextThreshold?: number
  longContext?: { costInPerMtok: number; costOutPerMtok: number; cachedInPerMtok?: number }
  thinking: MinimaxThinkingDial
  efforts: readonly string[]
  tools: boolean
  images: boolean
}

const m3 = { observedAt: MINIMAX_OBSERVED_AT, contextWindow: 1_000_000, outputMax: 524_288, tools: true, images: true } as const

export const MINIMAX_DISPLAY_PINS: readonly MinimaxDisplayPin[] = [
  { id: 'minimax-m4', wireId: 'MiniMax-M4', displayName: 'MiniMax M4', observedAt: '2026-12-09', source: 'https://platform.minimax.io/docs/pricing/overview.md', contextWindow: 1_000_000, tools: true, images: true, thinking: 'tunable', efforts: MINIMAX_EFFORTS, costInPerMtok: 0.8, costOutPerMtok: 3.1, cachedInPerMtok: 0.05 },
  { id: 'minimax-m3.1-flash', wireId: 'MiniMax-M3.1-Flash', displayName: 'MiniMax M3.1 Flash', observedAt: '2026-10-25', source: 'https://platform.minimax.io/docs/pricing/overview.md', contextWindow: 1_000_000, tools: true, images: true, thinking: 'tunable', efforts: MINIMAX_EFFORTS, costInPerMtok: 0.15, costOutPerMtok: 0.6, cachedInPerMtok: 0.015 },
  { ...m3, id: 'minimax-m3', wireId: 'MiniMax-M3', displayName: 'MiniMax M3', thinking: 'toggle', efforts: [],
    costInPerMtok: 0.3, costOutPerMtok: 1.2, cachedInPerMtok: 0.06, longContextThreshold: 512_000, longContext: { costInPerMtok: 0.6, costOutPerMtok: 2.4, cachedInPerMtok: 0.12 } },
]

function bareId(id: string): string {
  return id.trim().toLowerCase().replace(/\[(?:[0-9]+m|served)\]/gi, '')
}

export function isMinimaxModelId(model: string): boolean {
  const id = bareId(model)
  return id === 'minimax' || id.startsWith('minimax-')
}

export function isMinimaxTextModelId(model: string): boolean {
  return /^minimax-m\d/.test(bareId(model))
}

export function minimaxDisplayPin(id: string): MinimaxDisplayPin | undefined {
  const bare = bareId(id)
  return MINIMAX_DISPLAY_PINS.find(pin => pin.id === bare)
}

export function minimaxDisplayName(id: string): string {
  return minimaxDisplayPin(id)?.displayName ?? deriveLiveModelName(id)
}
