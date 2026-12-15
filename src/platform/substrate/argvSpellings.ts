
const BANKED_FLAG_SPELLINGS: Readonly<Record<string, string>> = Object.freeze({
  '-chat': '--chat',
  '-concourse-off': '--concourse-off',
  '-concourse-on': '--concourse-on',
})

function normalizeBankedFlagSpellings(argv: readonly string[]): string[] {
  const out: string[] = []
  let optionsEnded = false
  for (const token of argv) {
    if (optionsEnded) {
      out.push(token)
      continue
    }
    if (token === '--') {
      optionsEnded = true
      out.push(token)
      continue
    }
    out.push(Object.hasOwn(BANKED_FLAG_SPELLINGS, token) ? BANKED_FLAG_SPELLINGS[token]! : token)
  }
  return out
}

export function applyBankedFlagSpellings(argv: string[]): void {
  const head = argv.slice(0, 2)
  const rest = normalizeBankedFlagSpellings(argv.slice(2))
  argv.splice(0, argv.length, ...head, ...rest)
}
