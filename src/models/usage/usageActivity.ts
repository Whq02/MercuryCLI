const MAX_PULSES = 400

interface UsagePulse {
  atMs: number
  costUSD: number
}

const pulses: UsagePulse[] = []

export function recordUsagePulse(costUSD: number): void {
  if (!(costUSD >= 0)) return
  pulses.push({ atMs: Date.now(), costUSD })
  if (pulses.length > MAX_PULSES) pulses.splice(0, pulses.length - MAX_PULSES)
}

export function usageActivityBins(
  nowMs: number,
): { perBin: number[]; pulses: number; totalUSD: number } {
  const windowMs = 3_600_000
  const bins = 12
  const perBin = new Array<number>(bins).fill(0)
  let count = 0
  let total = 0
  const binMs = windowMs / bins
  for (const p of pulses) {
    const age = nowMs - p.atMs
    if (age < 0 || age >= windowMs) continue
    const bin = bins - 1 - Math.floor(age / binMs)
    perBin[bin]! += p.costUSD
    count += 1
    total += p.costUSD
  }
  return { perBin, pulses: count, totalUSD: total }
}
