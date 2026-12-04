const EFFORT_LADDER: readonly string[] = ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max']

export const QWEN_TEMPLATE_EFFORTS: readonly string[] = ['low', 'medium', 'xhigh']

const QWEN4_TEMPLATE_EFFORTS: readonly string[] = ['low', 'high', 'xhigh']

export function qwenTemplateSteps(vocabulary: readonly string[]): Readonly<Record<string, string>> {
  const steps: Record<string, string> = {}
  for (const [rank, word] of EFFORT_LADDER.entries()) {
    if (vocabulary.includes(word)) continue
    const step = EFFORT_LADDER.slice(rank + 1).find(above => vocabulary.includes(above)) ?? EFFORT_LADDER.slice(0, rank).reverse().find(below => vocabulary.includes(below))
    if (step !== undefined) steps[word] = step
  }
  return steps
}

export const QWEN_TEMPLATE_EFFORT_STEPS: Readonly<Record<string, string>> = qwenTemplateSteps(QWEN_TEMPLATE_EFFORTS)

export function qwenTemplateEffort(effort: string, vocabulary: readonly string[] = QWEN_TEMPLATE_EFFORTS): string | undefined {
  const word = qwenTemplateSteps(vocabulary)[effort] ?? effort
  return vocabulary.includes(word) ? word : undefined
}

const GENERATION_RE = /(?:^|[^a-z0-9])qwen[-_ ]?([0-9])(?:[._]([0-9]+))?(?=[-:_. ]|$)/

function qwenTemplateGeneration(id: string): number | undefined {
  const generation = GENERATION_RE.exec(id.toLowerCase())
  if (generation === null) return undefined
  const major = Number(generation[1])
  return major > 3 || (major === 3 && Number(generation[2] ?? 0) >= 8) ? major : undefined
}

export function qwenTemplateEfforts(id: string): readonly string[] | undefined {
  const major = qwenTemplateGeneration(id)
  if (major === undefined) return undefined
  return major >= 4 ? QWEN4_TEMPLATE_EFFORTS : QWEN_TEMPLATE_EFFORTS
}
