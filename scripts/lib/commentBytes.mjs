import ts from 'typescript'

const directives = [
  /^\/\/\/\s*<(reference|amd-)/,
  /^\/\/[#@]\s*source(MappingURL|URL)=/,
  /@ts-(expect-error|ignore|nocheck|check)\b/,
  /\beslint-(disable|enable|env)\b|^\/\*\s*global\b/,
  /@jsx(ImportSource|Frag|Runtime)?\b/,
  /[#@]__(PURE|NO_SIDE_EFFECTS)__/,
]
const JS_JSDOC = /@(type|param|returns?|typedef|template|property|callback|satisfies|import|this)\b/

function directive(text, isJs) {
  return directives.some(rx => rx.test(text)) || isJs && text.startsWith('/**') && JS_JSDOC.test(text)
}
export function commentRanges(path, text) {
  const isJs = /\.(m|c)?js$/.test(path)
  const kind = /\.(tsx|jsx)$/.test(path) ? ts.ScriptKind.TSX : isJs ? ts.ScriptKind.JS : ts.ScriptKind.TS
  const source = ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true, kind)
  const leaves = []
  const collect = node => {
    const kids = node.getChildren(source)
    if (kids.length === 0) {
      leaves.push(node)
      return
    }
    for (const k of kids) collect(k)
  }
  collect(source)
  const isJsxText = n => n.kind === ts.SyntaxKind.JsxText || n.kind === ts.SyntaxKind.JsxTextAllWhiteSpaces
  const ranges = new Map()
  const add = list => {
    if (list) for (const r of list) ranges.set(r.pos, r)
  }
  for (let i = 0; i < leaves.length; i++) {
    const tok = leaves[i]
    if (isJsxText(tok)) continue
    add(ts.getLeadingCommentRanges(text, tok.getFullStart()))
    const next = leaves[i + 1]
    if (!(next && isJsxText(next))) add(ts.getTrailingCommentRanges(text, tok.getEnd()))
  }
  return [...ranges.values()].filter(r => !directive(text.slice(r.pos, r.end), isJs))
}
