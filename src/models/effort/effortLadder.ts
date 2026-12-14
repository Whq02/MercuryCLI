const EFFORT_LADDER = ['low', 'medium', 'high', 'xhigh', 'max'] as const
export type EffortLevel = (typeof EFFORT_LADDER)[number]
export const EFFORT_LEVELS: readonly EffortLevel[] = EFFORT_LADDER

const ALIASES: Record<string, EffortLevel> = {
  med: 'medium',
  maximum: 'max',
  extrahigh: 'xhigh',
}

export function isEffortLevel(v: string): v is EffortLevel {
  return EFFORT_LEVELS.some(level => level === v)
}

export function normalizeEffortLevelString(input: string): EffortLevel | undefined {
  const worded = input.trim().toLowerCase().replace(/[\s_-]+/g, ' ')
  const collapsed = worded.replace(/\beffort\b/g, '').replace(/\s+/g, '')
  const level = ALIASES[collapsed] ?? collapsed
  return isEffortLevel(level) ? level : undefined
}

export function parseCliEffort(input: string): { level: EffortLevel; refusal?: undefined } | { level: undefined; refusal: string } {
  const level = normalizeEffortLevelString(input)
  if (level) return { level }
  return {
    level: undefined,
    refusal: `Unrecognised effort level "${input}". Valid values: ${EFFORT_LEVELS.join(', ')}.`,
  }
}
