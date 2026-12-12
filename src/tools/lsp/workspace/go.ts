export function goEntries(text: string, directive: string): string[][] {
  const entries: string[][] = []
  let block = false
  for (const line of text.split(/\r?\n/)) {
    const parts = line.match(/"(?:\\.|[^"\\])*"|`[^`]*`|[^\s]+/g) ?? []
    if (!block && parts[0] !== directive) continue
    const comment = parts.findIndex(part => part.startsWith('//'))
    const words = parts.slice(0, comment < 0 ? undefined : comment).map(word => {
      if (word.startsWith('"')) return JSON.parse(word) as string
      return word.startsWith('`') ? word.slice(1, -1) : word
    })
    if (!words.length) continue
    if (!block) {
      if (words.shift() !== directive) continue
      if (words[0] === '(') {
        block = true
        words.shift()
      }
    }
    if (block && words.at(-1) === ')') {
      block = false
      words.pop()
    }
    if (words.length) entries.push(words)
  }
  return entries
}
