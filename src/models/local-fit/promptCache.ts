const MIB = 1024 ** 2

export const PROMPT_CACHE_STEP_MIB = 256
export const PROMPT_CACHE_MAX_MIB = 1024

export function sizedPromptCacheMib(headroomBytes: number, maxMib: number = PROMPT_CACHE_MAX_MIB): number {
  if (!Number.isFinite(headroomBytes) || headroomBytes <= 0 || maxMib <= 0) return 0
  const steps = Math.floor(headroomBytes / (PROMPT_CACHE_STEP_MIB * MIB))
  return Math.min(maxMib, Math.max(0, steps * PROMPT_CACHE_STEP_MIB))
}

export function sizedPromptCacheBytes(headroomBytes: number, maxMib: number = PROMPT_CACHE_MAX_MIB): number {
  return sizedPromptCacheMib(headroomBytes, maxMib) * MIB
}
