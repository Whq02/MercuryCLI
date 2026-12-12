import { languageByName, loadGrammarEngine, parsePolyglot, type TSNode } from '../../../platform/grammars/grammarFacility.js'

function unquote(value: string): string {
  if (value.startsWith('"""') || value.startsWith("'''")) return value.slice(3, -3)
  if (value.startsWith('"')) return JSON.parse(value) as string
  return value.startsWith("'") ? value.slice(1, -1) : value
}

function keys(node: TSNode): string[] {
  return node.type === 'dotted_key' ? node.namedChildren.flatMap(keys) : [unquote(node.text)]
}

type Pair = { key: string[]; values: string[] }

function tomlPairs(node: TSNode, prefix: string[], pairs: Pair[]): void {
  const children = node.namedChildren.filter(child => child.type !== 'comment')
  if (node.type === 'pair' && children.length === 2) {
    const key = [...prefix, ...keys(children[0]!)]
    const value = children[1]!
    if (value.type === 'inline_table') tomlPairs(value, key, pairs)
    else if (value.type === 'array') pairs.push({ key, values: value.namedChildren.filter(v => v.type === 'string').map(v => unquote(v.text)) })
    else if (value.type === 'string' || value.type === 'boolean') pairs.push({ key, values: [unquote(value.text)] })
    return
  }
  const group = node.type === 'table' && children[0] ? keys(children[0]) : prefix
  for (const child of children) if (child.type === 'pair' || child.type === 'table') tomlPairs(child, group, pairs)
}

export async function readToml(text: string): Promise<{ tables: string[][]; pairs: Pair[] }> {
  const engine = await loadGrammarEngine()
  const language = languageByName('toml')
  if (!language || engine.state !== 'ok') throw new Error('TOML grammar unavailable')
  const parsed = await parsePolyglot(engine, language, text)
  if ('state' in parsed) throw new Error(parsed.note)
  const pairs: Pair[] = []
  try {
    if (parsed.parseErrors.length) throw new Error(`TOML parse: ${parsed.parseErrors[0]}`)
    const root = parsed.tree.rootNode
    const tables = root.namedChildren.flatMap(node => node.type === 'table' && node.namedChildren[0] ? [keys(node.namedChildren[0])] : [])
    tomlPairs(root, [], pairs)
    return { tables, pairs }
  } finally {
    parsed.tree.delete()
  }
}
