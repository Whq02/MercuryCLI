const LINK = /\bhttps?:\/\/[^\s<>"')\]]+|\bwww\.[^\s<>"')\]]+|\b[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g
const NUMBER = /(?<![\p{L}\p{N}.,:/-]|\p{L}[-.])\d+(?:[.,:/-]\d+)*(?:\s?%)?(?![\p{L}\p{N}]|[-.,:/]\p{N}|[-.]\p{L})/gu
const WORD = /[\p{L}\p{N}][\p{L}\p{N}'’._/-]*/gu
const OPENERS = new Set(['a', 'an', 'the', 'this', 'that', 'these', 'those', 'it', 'its', 'we', 'you', 'they', 'he', 'she', 'i', 'my', 'our', 'your', 'their', 'his', 'her', 'in', 'on', 'at', 'by', 'for', 'from', 'with', 'without', 'to', 'of', 'as', 'and', 'but', 'or', 'so', 'if', 'when', 'while', 'whether', 'because', 'every', 'each', 'all', 'no', 'not', 'there', 'here', 'what', 'why', 'how', 'who', 'where', 'which', 'then', 'now', 'yes', 'please', 'thanks', 'hi', 'hello', 'dear'])
const HONORIFICS = new Set(['dr', 'mr', 'mrs', 'ms', 'prof'])
const SUBJECT_VERBS = new Set(['is', 'are', 'was', 'were', 'has', 'have', 'had', 'does', 'did', 'can', 'will', 'would', 'lets', 'helps', 'makes', 'gives', 'keeps', 'runs', 'ships', 'works', 'turns', 'takes', 'ensures', 'offers', 'brings'])

type Token = { word: string; start: boolean; broken: boolean; capital: boolean; marked: boolean }

const strip = (text: string): string => text.replace(/[.,;:!?…'’_/-]+$/u, '')
const fold = (text: string): string => text.toLowerCase().replace(/’/g, "'")
const linksOf = (text: string): string[] => [...text.matchAll(LINK)].map(match => strip(match[0]))
const numbersOf = (text: string): string[] => [...text.replace(LINK, ' ').matchAll(NUMBER)].map(match => match[0].replace(/\s/g, '').replace(/,(?=\d{3}(?!\d))/g, ''))

function tokensOf(text: string): Token[] {
  const prose = text.replace(LINK, ' ')
  const tokens: Token[] = []
  for (const match of prose.matchAll(WORD)) {
    const word = strip(match[0])
    if (word === '') continue
    const before = prose.slice(0, match.index).trimEnd()
    tokens.push({
      word,
      start: before === '' || /[.!?…:\n]["'”’)\]]*$/u.test(before) || /\n\s*$/u.test(prose.slice(0, match.index)),
      broken: /[,;()—–"“”]$/u.test(before),
      capital: /^\p{Lu}/u.test(word),
      marked: /\p{Ll}\p{Lu}|\p{L}\d|\d\p{L}/u.test(word) || /^\p{Lu}[\p{Lu}\d-]+$/u.test(word),
    })
  }
  return tokens
}

function namesOf(text: string): string[] {
  const tokens = tokensOf(text)
  const elsewhere = new Set(tokens.filter(token => token.capital && !token.start).map(token => token.word))
  const names: string[] = []
  let at = 0
  while (at < tokens.length) {
    const first = tokens[at]!
    if (!first.capital && !first.marked) {
      at++
      continue
    }
    let end = at + 1
    while (end < tokens.length && tokens[end]!.capital && !tokens[end]!.start && !tokens[end]!.broken) end++
    let run = tokens.slice(at, end)
    const next = tokens[end]
    at = end
    if (run[0]!.start && OPENERS.has(fold(run[0]!.word))) run = run.slice(1)
    run = run.filter(token => !HONORIFICS.has(fold(token.word)))
    if (run.length === 0) continue
    const lone = run.length === 1 ? run[0]! : undefined
    if (lone !== undefined && !lone.marked) {
      if (fold(lone.word) === 'i' || fold(lone.word).startsWith("i'")) continue
      const subject = next !== undefined && !next.start && SUBJECT_VERBS.has(fold(next.word)) && !/[^s]s$/u.test(lone.word)
      if (lone.start && !elsewhere.has(lone.word) && !subject) continue
    }
    names.push(run.map(token => token.word).join(' '))
  }
  return names
}

export function copyeditChecks(draft: string, result: string): string[] {
  const checks: string[] = []
  const plain = result.replace(/’/g, "'").replace(/\s+/g, ' ')
  const resultNumbers = new Set(numbersOf(result))
  const once = (line: string): void => {
    if (!checks.includes(line)) checks.push(line)
  }
  for (const link of linksOf(draft)) if (!result.includes(link)) once(`the link ${link}`)
  for (const number of numbersOf(draft)) if (!resultNumbers.has(number)) once(`the number ${number}`)
  for (const name of namesOf(draft)) if (!plain.includes(name.replace(/’/g, "'"))) once(`the name ${name}`)
  return checks
}

export function copyeditFactSlips(draft: string, result: string): number {
  return copyeditChecks(draft, result).filter(line => !line.startsWith('the name ')).length
}
