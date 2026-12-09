export function sectionSpan(text: string, section: string): [number, number] | null {
  const m = new RegExp(`\\[${section}\\]`).exec(text)
  if (!m) return null
  const start = m.index + m[0].length
  const rest = text.slice(start).search(/\n\[[^\]]+\]/)
  return [start, rest === -1 ? text.length : start + rest]
}
