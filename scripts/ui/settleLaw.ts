import { SESSIONS_STOP } from '../lib/bootFace.ts'

export const SETTLE_LAW = { tickMs: 200, stillTicks: 8, ceilingTicks: 300 } as const

const COMPOSER_NEEDLE = 'Type a prompt'
const RAIL_SCAN_NEEDLES = ['recent', '○ '] as const
const NARROW_COUNT_NEEDLE = `← ${SESSIONS_STOP}`

export function cockpitReadyText(cols: number, wideMinCols: number): string[] {
  return cols < wideMinCols ? [COMPOSER_NEEDLE, NARROW_COUNT_NEEDLE] : [COMPOSER_NEEDLE, ...RAIL_SCAN_NEEDLES]
}

type SettleSend = Record<string, unknown> & {
  atTick?: number
  data?: string
  awaitText?: string
  awaitRaw?: string
  afterPrevTicks?: number
  awaitRedraws?: number
  awaitStableTicks?: number
  requireAwait?: boolean
}

interface SettleCaptureInput {
  sends?: SettleSend[]
  readyText?: string | string[]
  stableTicks?: number
  total?: number
  requireStable?: boolean
  [key: string]: unknown
}

function gateSends(sends: readonly SettleSend[], stillTicks: number, bootNeedles: readonly string[] = [COMPOSER_NEEDLE]): SettleSend[] {
  const boot = bootNeedles.length > 0 ? bootNeedles : [COMPOSER_NEEDLE]
  let prevAt: number | null = null
  return sends.flatMap(send => {
    const bare =
      send.awaitText === undefined && send.awaitRaw === undefined && send.afterPrevTicks === undefined && send.awaitRedraws === undefined
    if (!bare) {
      prevAt = null
      return [send]
    }
    const { atTick, ...rest } = send
    const at = Number(atTick ?? 1)
    if (prevAt === null) {
      prevAt = at
      return [...readyChain(boot.slice(0, -1)), { ...rest, awaitText: boot[boot.length - 1], awaitStableTicks: stillTicks, requireAwait: true }]
    }
    const gap = Math.max(1, at - prevAt)
    prevAt = at
    return [{ ...rest, afterPrevTicks: gap }]
  })
}

function readyChain(needles: readonly string[]): SettleSend[] {
  return needles.map(needle => ({ awaitText: needle, requireAwait: true, data: '' }))
}

export function settleNeedles(cfg: SettleCaptureInput, cockpit: readonly string[], extra: readonly string[] = []): string[] {
  const own = cfg.readyText === undefined ? [] : typeof cfg.readyText === 'string' ? [cfg.readyText] : cfg.readyText
  const needles = own.length > 0 ? [...own, ...extra] : [...cockpit, ...extra]
  return [...new Set(needles)]
}

export function settleCaptureConfig<T extends SettleCaptureInput>(
  cfg: T,
  needles: readonly string[],
  bootNeedles: readonly string[] = [COMPOSER_NEEDLE],
  law = SETTLE_LAW,
): T {
  const { readyText: _own, ...rest } = cfg
  void _own
  return {
    ...rest,
    sends: [...gateSends(cfg.sends ?? [], law.stillTicks, bootNeedles), ...readyChain(needles)],
    stableTicks: law.stillTicks,
    requireStable: true,
    total: law.ceilingTicks,
  } as T
}

export function settleWallMs(law = SETTLE_LAW, scale = 1): number {
  return Math.round(law.ceilingTicks * law.tickMs * scale) + 30_000
}
