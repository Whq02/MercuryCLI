const LINK = /\bhttps?:\/\/[^\s<>"')\]]+|\bwww\.[^\s<>"')\]]+|\b[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g
const BARE_LINK = /(?<![\p{L}\p{N}@/._-])(?=[\p{L}\p{N}_./-]*\p{L})[\p{L}\p{N}_-]{2,}(?:[./][\p{L}\p{N}_-]{2,})+(?![\p{L}\p{N}_-])/gu
const NUMBER = /(?<![\p{L}\p{N}.,:/-]|\p{L}[-.])\d+(?:[.,:/-]\d+)*(?:\s?%)?(?![\p{L}\p{N}]|[-.,:/]\p{N}|[-.]\p{L})/gu
const WORD = /[\p{L}\p{N}][\p{L}\p{N}'’._/-]*/gu
const MARKDOWN_LINK = /\[[^\]\n]+\]\([^)\s]+\)/g
const CODE_SPAN = /`[^`\n]+`/g
const HELD = /\{(\d+)\}/g
const EXACT: ReadonlyArray<readonly [RegExp, boolean]> = [
  [CODE_SPAN, false],
  [MARKDOWN_LINK, false],
  [LINK, true],
  [/(?<![\w/.:])\/[a-z][\w-]+/g, false],
  [/(?<![\w.])@[A-Za-z_]\w+/g, false],
  [/\S*\d\S*/g, true],
  [/\b(?:[A-Z][a-z]+[A-Z]\w*|[A-Z]{2,}\w*|[a-z]+[A-Z]\w*)\b/g, false],
]
const SENTENCES = /(?<=[.!?…])\s+|\n+/u
const LEADING = /^(?:[\s"“‘'(\[*_>]|[-•–—]\s)+/u
const DASH = /[^\s|] (?:-{1,2}|–|—) [^\s|-]|—|–/gu
const PRAISE = new Set('powerful great amazing awesome incredible seamless seamlessly robust cutting-edge innovative revolutionary game-changing world-class best-in-class stunning effortless effortlessly superb excellent fantastic remarkable impressive elegant beautiful beautifully state-of-the-art blazing lightning-fast ultimate brilliant exceptional outstanding unparalleled unmatched supercharged delightful magical wonderful'.split(' '))
const FIRST_PERSON = /\b(?:we|us|our|ours|ourselves)\b|\bwe['’](?:re|ve|ll|d)\b/iu
const OTHER_SCRIPT = /(?!\p{Script=Latin})\p{L}/gu
const LENGTH_FLOOR = 0.6
const LENGTH_CEILING = 1.4
const SHARED_RUN = 5
const BORROWED_WORDS = 2
const BORROWED_SHARE = 1 / 3
const UNCHANGED = 0.9
const OPENERS = new Set('a an the this that these those it its we you they he she i my our your their his her in on at by for from with without to of as and but or so if when while whether because every each all no not there here what why how who where which then now yes please thanks hi hello dear'.split(' '))
const HONORIFICS = new Set('dr mr mrs ms prof'.split(' '))
const SUBJECT_VERBS = new Set('is are was were has have had does did can will would lets helps makes gives keeps runs ships works turns takes ensures offers brings'.split(' '))
const FUNCTION_WORDS = new Set('a about above after again against all also am an and any are as at be because been before being below between both but by can could did do does doing done down during each either else even ever every few for from further get gets got had has have having he her here hers him his how however if in into is it its itself just let like may me might more most much must my no nor not now of off on once one only or other our out over own per quite rather really same she should since so some still such than that the their them then there these they this those though through thus to too under until up upon us very via was we were what when where whether which while who whom whose why will with within without would yet you your yours doesn didn isn wasn aren won couldn wouldn shouldn hasn haven hadn weren don etc'.split(' '))

type Token = { word: string; start: boolean; broken: boolean; capital: boolean; marked: boolean }
type Name = { words: string; opener: boolean }

const strip = (text: string): string => text.replace(/[.,;:!?…'’_/-]+$/u, '')
const fold = (text: string): string => text.toLowerCase().replace(/’/g, "'")
const functionWord = (word: string): boolean => OPENERS.has(fold(word).split("'")[0]!)
const unlinked = (text: string): string => text.replace(LINK, ' ').replace(BARE_LINK, ' ')
const linksOf = (text: string): string[] => [...text.matchAll(LINK), ...text.replace(LINK, ' ').matchAll(BARE_LINK)].map(match => strip(match[0]))
const numbersOf = (text: string): string[] => [...unlinked(text).matchAll(NUMBER)].map(match => match[0].replace(/\s/g, '').replace(/,(?=\d{3}(?!\d))/g, ''))

function tokensOf(text: string): Token[] {
  const prose = unlinked(text)
  const tokens: Token[] = []
  let after = 0
  for (const match of prose.matchAll(WORD)) {
    const word = strip(match[0])
    const between = prose.slice(after, match.index)
    after = match.index + word.length
    if (word === '') continue
    const before = prose.slice(0, match.index).trimEnd()
    tokens.push({
      word,
      start: before === '' || /[.!?…:\n]["'”’)\]]*$/u.test(before) || /\n\s*$/u.test(prose.slice(0, match.index)),
      broken: /\S/u.test(between),
      capital: /^\p{Lu}/u.test(word),
      marked: /\p{Ll}\p{Lu}|\p{L}\d|\d\p{L}/u.test(word) || /^\p{Lu}[\p{Lu}\d-]+$/u.test(word),
    })
  }
  return tokens
}

function namesOf(text: string): Name[] {
  const tokens = tokensOf(text)
  const elsewhere = new Set(tokens.filter(token => token.capital && !token.start).map(token => token.word))
  const names: Name[] = []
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
    if (run[0]!.start && functionWord(run[0]!.word)) run = run.slice(1)
    run = run.filter(token => !HONORIFICS.has(fold(token.word)))
    if (run.length === 0) continue
    const lone = run.length === 1 ? run[0]! : undefined
    if (lone !== undefined && !lone.marked && functionWord(lone.word)) continue
    const subject = lone !== undefined && next !== undefined && !next.start && SUBJECT_VERBS.has(fold(next.word)) && !/[^s]s$/u.test(lone.word)
    names.push({ words: run.map(token => token.word).join(' '), opener: lone !== undefined && !lone.marked && lone.start && !elsewhere.has(lone.word) && !subject })
  }
  return names
}

export function copyeditKeepNames(draft: string): { text: string; kept: string[]; share: number } {
  if (/\{\d+\}/.test(draft)) return { text: draft, kept: [], share: 0 }
  const kept: string[] = []
  let held = 0
  const hold = (span: string): string => {
    held += span.length
    const at = kept.indexOf(span)
    if (at >= 0) return `{${at + 1}}`
    kept.push(span)
    return `{${kept.length}}`
  }
  let text = draft.replace(MARKDOWN_LINK, hold).replace(CODE_SPAN, hold).replace(LINK, hold).replace(BARE_LINK, hold)
  const names = [...new Set(namesOf(text).filter(name => !name.opener).map(name => name.words.replace(/['’]s$/u, '')))].sort((a, b) => b.length - a.length)
  for (const name of names) {
    const words = name.split(' ').map(word => word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('\\s+')
    text = text.replace(new RegExp(`(?<![\\p{L}\\p{N}])${words}(?![\\p{L}\\p{N}])`, 'gu'), hold)
  }
  return { text, kept, share: held / Math.max(1, draft.length) }
}

export function copyeditPutBack(text: string, kept: readonly string[]): string {
  return kept.length === 0 ? text : text.replace(HELD, (whole, at: string) => kept[Number(at) - 1] ?? whole)
}

export type CopyeditFault = 'missing' | 'lowered' | 'small start' | 'dash' | 'length' | 'praise' | 'we' | 'script' | 'unchanged' | 'echo' | 'placeholder' | 'brace'

const trimToken = (token: string): string => token.replace(/^[("'\[]+/, '').replace(/[)"'\].,;:!?]+$/, '')
const wordsIn = (text: string): string[] => text.split(/\s+/).filter(Boolean)
const plainWords = (text: string): string[] => text.toLowerCase().match(/[\p{L}\p{N}']+/gu) ?? []
const runsOf = (text: string): Set<string> => {
  const words = plainWords(text)
  const runs = new Set<string>()
  for (let at = 0; at + SHARED_RUN <= words.length; at++) runs.add(words.slice(at, at + SHARED_RUN).join(' '))
  return runs
}
const contentWords = (text: string): Set<string> =>
  new Set(
    plainWords(text)
      .map(word => word.split("'")[0]!)
      .filter(word => word.length > 2 && !FUNCTION_WORDS.has(word))
      .map(word => word.replace(/(?<=\p{L}{2})ies$/u, 'y').replace(/(?<=\p{L}{2}[^s])s$/u, '').replace(/(?<=\p{L}{2})e$/u, '')),
  )
const otherScriptCount = (text: string): number => text.match(OTHER_SCRIPT)?.length ?? 0
const sentenceStarts = (text: string): string[] => text.split(SENTENCES).map(sentence => sentence.replace(LEADING, '')).filter(Boolean).map(sentence => sentence.split(/\s/)[0]!)

function runsKept(from: string, into: string): number {
  const runs = runsOf(from)
  if (runs.size === 0) return plainWords(from).join(' ') === plainWords(into).join(' ') ? 1 : 0
  const other = runsOf(into)
  return [...runs].filter(run => other.has(run)).length / runs.size
}

function echoed(draft: string, answer: string, asked: readonly string[]): boolean {
  const own = runsOf(draft)
  const shown = new Set(asked.flatMap(text => [...runsOf(text)]))
  return [...runsOf(answer)].some(run => shown.has(run) && !own.has(run))
}

function borrowed(draft: string, answer: string, examples: readonly string[]): boolean {
  const said = contentWords(draft)
  const lent = new Set(examples.flatMap(text => [...contentWords(text)]))
  return answer.split(SENTENCES).some(sentence => {
    const words = contentWords(sentence)
    const taken = [...words].filter(word => lent.has(word) && !said.has(word)).length
    return taken >= BORROWED_WORDS && taken >= words.size * BORROWED_SHARE
  })
}

function exactTokens(draft: string): string[] {
  const tokens = new Set<string>()
  for (const [pattern, trimmed] of EXACT) for (const match of draft.matchAll(pattern)) {
    const token = trimmed ? trimToken(match[0]) : match[0]
    if (token.length > 1) tokens.add(token)
  }
  return [...tokens]
}

const placeholdersIn = (text: string): string => [...text.matchAll(HELD)].map(match => match[0]).sort().join(' ')
const bracesIn = (text: string, brace: string): number => text.split(brace).length - 1

export function copyeditFaults(draft: string, answer: string, more: { examples?: readonly string[]; instruction?: string; capped?: boolean; placeholders?: { sent: string; answer: string } } = {}): CopyeditFault[] {
  const faults = new Set<CopyeditFault>()
  const folded = fold(answer)
  const lost = (token: string): void => {
    faults.add(folded.includes(fold(token)) ? 'lowered' : 'missing')
  }
  for (const line of copyeditChecks(draft, answer)) {
    if (line.startsWith('the opening word ')) continue
    if (line.startsWith('the name ')) lost(line.slice('the name '.length))
    else faults.add('missing')
  }
  for (const token of exactTokens(draft)) if (!answer.includes(token)) lost(token)
  const allowed = new Set(sentenceStarts(draft).filter(word => /^\p{Ll}/u.test(word)))
  if (sentenceStarts(answer).some(word => /^\p{Ll}/u.test(word) && !allowed.has(word) && !/[./\\_\-\d@]/.test(word.replace(/[.,;:!?…]+$/u, '')))) faults.add('small start')
  if ((draft.match(DASH)?.length ?? 0) === 0 && (answer.match(DASH)?.length ?? 0) > 0) faults.add('dash')
  const ratio = wordsIn(answer).length / Math.max(1, wordsIn(draft).length)
  if (more.capped === true || ratio < LENGTH_FLOOR || ratio > LENGTH_CEILING) faults.add('length')
  const draftWords = new Set(draft.toLowerCase().match(/[\p{L}-]+/gu) ?? [])
  if ((answer.toLowerCase().match(/[\p{L}-]+/gu) ?? []).some(word => PRAISE.has(word) && !draftWords.has(word))) faults.add('praise')
  if (!FIRST_PERSON.test(draft) && FIRST_PERSON.test(answer)) faults.add('we')
  if (otherScriptCount(draft) <= 3 && otherScriptCount(answer) > 3) faults.add('script')
  if (runsKept(answer, draft) >= UNCHANGED && runsKept(draft, answer) >= UNCHANGED) faults.add('unchanged')
  const asked = [...(more.instruction !== undefined ? [more.instruction] : []), ...(more.examples ?? [])]
  if (echoed(draft, answer, asked) || borrowed(draft, answer, more.examples ?? [])) faults.add('echo')
  if (more.placeholders !== undefined && placeholdersIn(more.placeholders.sent) !== placeholdersIn(more.placeholders.answer)) faults.add('placeholder')
  if (['{', '}'].some(brace => bracesIn(answer, brace) > bracesIn(draft, brace))) faults.add('brace')
  return [...faults]
}

function tally(items: readonly string[]): Map<string, number> {
  const counts = new Map<string, number>()
  for (const item of items) counts.set(item, (counts.get(item) ?? 0) + 1)
  return counts
}

export function copyeditChecks(draft: string, result: string): string[] {
  const checks: string[] = []
  const plain = result.replace(/’/g, "'").replace(/\s+/g, ' ')
  const kept = tally(numbersOf(result))
  const once = (line: string): void => {
    if (!checks.includes(line)) checks.push(line)
  }
  for (const link of linksOf(draft)) if (!result.includes(link)) once(`the link ${link}`)
  for (const [number, times] of tally(numbersOf(draft))) if ((kept.get(number) ?? 0) < times) once(`the number ${number}`)
  for (const name of namesOf(draft)) {
    if (name.opener ? !fold(plain).includes(fold(name.words)) : !plain.includes(name.words.replace(/’/g, "'"))) once(`${name.opener ? 'the opening word' : 'the name'} ${name.words}`)
  }
  return checks
}

export function copyeditCompared(draft: string): { names: number; numbers: number; links: number } {
  return { names: new Set(namesOf(draft).map(name => name.words)).size, numbers: numbersOf(draft).length, links: new Set(linksOf(draft)).size }
}
