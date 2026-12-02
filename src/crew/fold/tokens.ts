const WORD = /[A-Za-z_$][A-Za-z0-9_$]*|\d+(?:\.\d+)?/g
const NAMED_AT_MOST = 6

function counted(text: string): Map<string, number> {
  const counts = new Map<string, number>()
  for (const word of text.match(WORD) ?? []) counts.set(word, (counts.get(word) ?? 0) + 1)
  return counts
}

export type TokenFaults = { dropped: string[]; returned: string[] }

export function tokenFaults(sides: { base: string; ours: string; theirs: string; merged: string }): TokenFaults {
  const [base, ours, theirs, merged] = [counted(sides.base), counted(sides.ours), counted(sides.theirs), counted(sides.merged)]
  const dropped: string[] = []
  const returned: string[] = []
  for (const [word, inBase] of base) {
    const kept = Math.min(inBase, ours.get(word) ?? 0, theirs.get(word) ?? 0)
    const now = merged.get(word) ?? 0
    if (now < kept) dropped.push(word)
    if (kept === 0 && !ours.has(word) && !theirs.has(word) && now > 0) returned.push(word)
  }
  return { dropped: dropped.slice(0, NAMED_AT_MOST), returned: returned.slice(0, NAMED_AT_MOST) }
}
