import { languageByName, loadGrammarEngine, parsePolyglot, type TSNode } from '../../../platform/grammars/grammarFacility.js'
import { applyEditsToText, type LspRangeLike, type NormalizedFileEdits } from '../../../integrations/lsp/workspaceEditApply.js'

export async function withSyntax<T>(language: string, source: string, read: (root: TSNode) => T): Promise<T> {
  const grammar = languageByName(language)
  if (!grammar) throw new Error(`no ${language} grammar is available`)
  const engine = await loadGrammarEngine()
  if (engine.state === 'unavailable') throw new Error(engine.note)
  const parsed = await parsePolyglot(engine, grammar, source)
  if ('state' in parsed) throw new Error(parsed.note)
  try {
    if (parsed.parseErrors.length) throw new Error(`cannot confirm the ${language} syntax: ${parsed.parseErrors.join('; ')}`)
    return read(parsed.tree.rootNode)
  } finally {
    parsed.tree.delete()
  }
}

export function rangeOf(node: TSNode): LspRangeLike {
  return { start: { line: node.startPosition.row, character: node.startPosition.column }, end: { line: node.endPosition.row, character: node.endPosition.column } }
}

function identifiers(root: TSNode): Map<string, number[]> {
  const found = new Map<string, number[]>()
  const nodes = [root]
  while (nodes.length) {
    const node = nodes.pop()!
    if (node.type === 'identifier' || node.type === 'field_identifier' || node.type === 'type_identifier') {
      const offsets = found.get(node.text) ?? []
      offsets.push(node.startIndex)
      found.set(node.text, offsets)
    } else {
      for (const child of node.namedChildren) nodes.push(child)
    }
  }
  return found
}

function offset(source: string, position: LspRangeLike['start']): number {
  let start = 0
  for (let line = 0; line < position.line; line++) {
    start = source.indexOf('\n', start) + 1
    if (!start) throw new Error('the extraction range ends beyond the document')
  }
  return start + position.character
}

export async function nameExtraction(language: string, source: string, file: NormalizedFileEdits, name: string): Promise<void> {
  const after = applyEditsToText(source, file.edits)
  if (!after.ok) throw new Error(after.reason)
  const beforeNames = await withSyntax(language, source, identifiers)
  const names = await withSyntax(language, after.text, identifiers)
  const generated = [...names].filter(([word, uses]) => !beforeNames.has(word) && uses.length >= 2)
  if (generated.length !== 1) throw new Error('cannot distinguish a single new declaration and its use; omit newName to preview the native extraction')
  const [word, uses] = generated[0]!
  if (word === name) return
  if (names.has(name)) throw new Error(`${name} is already used in this file; choose a fresh name`)
  const edits = file.edits.map(edit => ({ edit, start: offset(source, edit.range.start), end: offset(source, edit.range.end) }))
  edits.sort((a, b) => a.start - b.start || a.end - b.end)
  let delta = 0
  let renamed = 0
  for (const { edit, start, end } of edits) {
    const original = edit.newText
    const from = start + delta
    delta += original.length - (end - start)
    for (const index of uses) {
      const at = index - from
      if (at < 0 || at + word.length > original.length) continue
      if (original.slice(at, at + word.length) !== word) throw new Error('extracted name does not match the generated edits')
      edit.newText = edit.newText.slice(0, at) + name + edit.newText.slice(at + word.length)
      renamed++
    }
  }
  if (renamed !== uses.length) throw new Error('the generated name spans existing code; omit newName to preview the native extraction')
  const result = applyEditsToText(source, file.edits)
  if (!result.ok) throw new Error(result.reason)
  const finalNames = await withSyntax(language, result.text, identifiers)
  if (finalNames.get(name)?.length !== renamed) throw new Error(`choose a valid ${language} identifier instead of ${name}`)
}
