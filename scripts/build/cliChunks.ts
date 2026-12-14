import { createHash } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { posix, relative, resolve, sep } from 'node:path'
import ts from 'typescript'
import { BUNDLE_SPLIT_POINTS, ROLE_FILES } from './bundleEntries.ts'
import { importsLeavingRoleFiles, type RoleSources } from './roleFiles.ts'

export const ENTRY_URL_BINDING = '__mercuryEntryUrl'

export function entryUrlBanner(entryFile: string): string {
  return `const ${ENTRY_URL_BINDING} = new URL(${JSON.stringify(`./${entryFile}`)}, import.meta.url).href;`
}

type Scanned = ReturnType<InstanceType<typeof Bun.Transpiler>['scanImports']>

const IN_TREE_IMPORT = /\bimport\(\s*(['"])((?:\.{1,2}|src)\/[^'"]+)\1\s*\)/g
const IN_TREE = /^(?:\.{1,2}|src)\//

function tally(rows: Scanned, kind: string): Map<string, number> {
  const counts = new Map<string, number>()
  for (const row of rows) if (row.kind === kind) counts.set(row.path, (counts.get(row.path) ?? 0) + 1)
  return counts
}

const SIDE = 'mercury:side/'
const SIDE_NAMESPACE = 'mercury-side'

export function inFileLazyImports(root: string, src: string): { rewriter: import('bun').BunPlugin; unmetSplitPoints: () => string[]; roleSources: RoleSources } {
  const splitPoints = BUNDLE_SPLIT_POINTS
  const { leaving: leavingRoleFiles, sides, sources: roleSources } = importsLeavingRoleFiles(root, src, ROLE_FILES)
  const parsers = { ts: new Bun.Transpiler({ loader: 'ts' }), tsx: new Bun.Transpiler({ loader: 'tsx' }) }
  const met = new Set<string>()
  const where = 'inFileLazyImports in scripts/build/cliChunks.ts'

  const inline = (file: string, text: string, loader: 'ts' | 'tsx'): string => {
    const parser = parsers[loader]
    const before = parser.scanImports(text)
    const dynamic = tally(before, 'dynamic-import')
    const policy = splitPoints[file]
    const split = new Set(policy === 'all' ? dynamic.keys() : policy ?? [])
    if (policy === 'all') {
      if (dynamic.size > 0) met.add(file)
    } else {
      for (const spec of split) if (dynamic.has(spec)) met.add(`${file} → ${spec}`)
    }
    const leaving = leavingRoleFiles[file] ?? {}
    const wrote = new Map<string, number>()
    const crossed = new Map<string, number>()
    const out = text.replace(IN_TREE_IMPORT, (whole: string, quote: string, spec: string, at: number) => {
      if (!dynamic.has(spec) || split.has(spec)) return whole
      if (/typeof\s*$/.test(text.slice(Math.max(0, at - 16), at)) || /^\s*\.\s*[A-Z_$]/.test(text.slice(at + whole.length, at + whole.length + 8))) return whole
      const beyond = leaving[spec]
      if (beyond !== undefined) {
        crossed.set(SIDE + beyond.side, (crossed.get(SIDE + beyond.side) ?? 0) + 1)
        return `import(${quote}${SIDE}${beyond.side}${quote}).then(side => side.${beyond.id}())`
      }
      wrote.set(spec, (wrote.get(spec) ?? 0) + 1)
      return `Promise.resolve().then(() => require(${quote}${spec}${quote}))`
    })
    if (wrote.size === 0 && crossed.size === 0 && [...dynamic.keys()].every(spec => !IN_TREE.test(spec) || split.has(spec))) return text
    if (/\b(?:const|let|var|function)\s+require\b/.test(text)) {
      throw new Error(`${file}: the file binds a name of its own to require, so the lazy imports it holds would call that instead of the bundler's. Give the binding another name.`)
    }
    let after: Scanned
    try {
      after = parser.scanImports(out)
    } catch (error) {
      throw new Error(`${file}: an import('…') in a type was read as a call (${error instanceof Error ? error.message : String(error)}). Write the type as typeof import('…') or import('…').Name with a capital, or teach ${where} the form.`)
    }
    const left = tally(after, 'dynamic-import')
    for (const [side, count] of crossed) {
      if ((left.get(side) ?? 0) !== count) {
        throw new Error(`${file}: ${count} import('…') that leave a role's file were sent through ${side}, and the parser sees ${left.get(side) ?? 0} afterwards. The same text stands in a string, a comment or a type in that file; reword it there, or teach ${where} the form.`)
      }
    }
    const requires = tally(after, 'require-call')
    const requiredBefore = tally(before, 'require-call')
    for (const [spec, count] of dynamic) {
      if (!IN_TREE.test(spec)) continue
      const kept = split.has(spec) ? count : 0
      const made = (requires.get(spec) ?? 0) - (requiredBefore.get(spec) ?? 0)
      if ((left.get(spec) ?? 0) !== kept || made !== (wrote.get(spec) ?? 0)) {
        throw new Error(`${file}: import('${spec}') could not be placed: ${count} in the code, ${wrote.get(spec) ?? 0} rewritten, ${made} seen by the parser afterwards. The same text stands in a string, a comment or a type in that file; reword it there, or teach ${where} the form.`)
      }
    }
    return out
  }

  return {
    rewriter: {
      name: 'mercury-in-file-lazy-imports',
      setup(build) {
        build.onResolve({ filter: /^mercury:side\// }, args => ({ path: args.path.slice(SIDE.length), namespace: SIDE_NAMESPACE }))
        build.onLoad({ filter: /.*/, namespace: SIDE_NAMESPACE }, args => ({ contents: (sides.get(args.path) ?? []).map(([id, target]) => `export const ${id} = () => require(${JSON.stringify(target)})`).join('\n') + '\n', loader: 'js' }))
        const under = src.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
        build.onLoad({ filter: new RegExp(`^${under}[\\\\/].*\\.tsx?$`) }, args => {
          const loader = args.path.endsWith('x') ? ('tsx' as const) : ('ts' as const)
          const text = readFileSync(args.path, 'utf8')
          return { contents: text.includes('import(') ? inline(relative(root, args.path).split(sep).join('/'), text, loader) : text, loader }
        })
      },
    },
    roleSources,
    unmetSplitPoints: () => Object.entries(splitPoints).flatMap(([file, specs]) => specs === 'all' ? [file] : specs.map(spec => `${file} → ${spec}`)).filter(point => !met.has(point)),
  }
}

export type CliFile = { name: string; text: string }

export function nameChunksByContent(files: readonly CliFile[], entry: string): CliFile[] {
  const chunks = files.filter(file => file.name !== entry)
  if (chunks.length === 0) return [...files]
  const reference = new RegExp(chunks.map(chunk => chunk.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|'), 'g')
  const sha = (text: string): string => createHash('sha256').update(text).digest('hex')
  const refs = new Map(chunks.map(chunk => [chunk.name, chunk.text.match(reference) ?? []]))
  let digest = new Map(chunks.map(chunk => [chunk.name, sha(chunk.text.replace(reference, 'chunk.mjs'))]))
  for (let told = new Set(digest.values()).size; told < chunks.length; ) {
    digest = new Map(chunks.map(chunk => [chunk.name, sha(`${digest.get(chunk.name)}\n${refs.get(chunk.name)!.map(name => digest.get(name)).join('\n')}`)]))
    const now = new Set(digest.values()).size
    if (now === told) throw new Error(`the CLI build wrote ${chunks.length} chunks of which only ${now} differ in what they hold and load, so two would take one name; look for a module bundled twice, or lengthen the name in nameChunksByContent in scripts/build/cliChunks.ts`)
    told = now
  }
  const renamed = new Map(chunks.map(chunk => [chunk.name, `chunk-${digest.get(chunk.name)!.slice(0, 16)}.mjs`]))
  if (new Set(renamed.values()).size !== renamed.size) throw new Error('two CLI chunks hash to the same 16 hex; lengthen the name in nameChunksByContent in scripts/build/cliChunks.ts and CLI_CHUNK_NAME in src/platform/update-channel/artifactVerify.ts')
  return files.map(file => ({ name: renamed.get(file.name) ?? file.name, text: file.text.replace(reference, name => renamed.get(name)!) }))
}

export function staticallyLoadedWith(files: readonly CliFile[], entry: string): string[] {
  const byName = new Map(files.map(file => [file.name, file]))
  const parser = new Bun.Transpiler({ loader: 'js' })
  const seen = new Set<string>()
  const queue = [entry]
  while (queue.length > 0) {
    const name = queue.pop()!
    if (seen.has(name)) continue
    seen.add(name)
    for (const row of parser.scanImports(byName.get(name)!.text)) {
      if (row.kind === 'import-statement' && row.path.startsWith('./') && byName.has(row.path.slice(2))) queue.push(row.path.slice(2))
    }
  }
  return [...seen].sort()
}

export type RoleLoads = { atStart: string[]; inFile: string[] }

export function filesOfTheRoles(root: string, files: readonly CliFile[], startingAt: ReadonlyMap<string, string>, entry: string, roleSources: RoleSources): Record<string, RoleLoads> {
  const sourceOf = (from: string, spec: string): string | undefined => {
    const stem = posix.join(posix.dirname(from), spec).replace(/\.js$/, '')
    return ['.ts', '.tsx'].map(ext => stem + ext).find(path => existsSync(resolve(root, path)))
  }
  const fileStartingAt = (point: string): string => {
    const name = startingAt.get(point)
    if (name === undefined) throw new Error(`no file of the CLI build starts at ${point}, where a role's start needs one; its import() must be a split point in BUNDLE_SPLIT_POINTS (scripts/build/bundleEntries.ts)`)
    return name
  }
  const roadTo = (roleEntry: string): string[] => {
    const reachedFrom = new Map<string, string | null>([[entry, null]])
    const queue = [entry]
    for (let at = 0; at < queue.length && !reachedFrom.has(roleEntry); at++) {
      for (const spec of BUNDLE_SPLIT_POINTS[queue[at]!] ?? []) {
        const next = sourceOf(queue[at]!, spec)
        if (next === undefined || reachedFrom.has(next)) continue
        reachedFrom.set(next, queue[at]!)
        queue.push(next)
      }
    }
    if (!reachedFrom.has(roleEntry)) throw new Error(`no road of split points leads from ${entry} to ${roleEntry}; BUNDLE_SPLIT_POINTS in scripts/build/bundleEntries.ts names the import() a start takes to reach a role's entry`)
    const road: string[] = []
    for (let step: string | null = roleEntry; step !== null; step = reachedFrom.get(step) ?? null) road.push(step)
    return road
  }
  const names = new Set(files.map(file => file.name))
  const parser = new Bun.Transpiler({ loader: 'js' })
  const loads = new Map(
    files.map(file => [
      file.name,
      parser.scanImports(file.text).flatMap(row => (row.path.startsWith('./') && names.has(row.path.slice(2)) && (row.kind === 'import-statement' || row.kind === 'dynamic-import') ? [{ name: row.path.slice(2), byStatement: row.kind === 'import-statement' }] : [])),
    ]),
  )
  const packageFiles = new Set([...startingAt].filter(([point]) => /(?:^|\/)node_modules\//.test(point)).map(([, name]) => name))
  const loadedWith = (starts: readonly string[], packagesToo: boolean): string[] => {
    const seen = new Set<string>()
    const queue = [...starts]
    while (queue.length > 0) {
      const name = queue.pop()!
      if (seen.has(name)) continue
      seen.add(name)
      for (const next of loads.get(name)!) if (next.byStatement || (packagesToo && packageFiles.has(next.name))) queue.push(next.name)
    }
    return [...seen].sort()
  }
  const side = `${SIDE_NAMESPACE}:`
  return Object.fromEntries(
    Object.entries(ROLE_FILES).map(([role, { entry: roleEntry }]) => {
      const road = roadTo(roleEntry).map(fileStartingAt)
      const own = roleSources.get(role)!
      const held = [...startingAt].filter(([point]) => (point.startsWith(side) ? point.slice(side.length).replace(/-drawn$/, '').split('-').includes(role) : own.has(point))).map(([, name]) => name)
      return [role, { atStart: loadedWith(road, false), inFile: loadedWith([...road, ...held], true) }]
    }),
  )
}

type Edit = { at: number; end: number; put: string }

function edited(text: string, edits: Edit[]): string {
  const parts: string[] = []
  let from = 0
  for (const edit of edits.sort((a, b) => a.at - b.at)) {
    parts.push(text.slice(from, edit.at), edit.put)
    from = edit.end
  }
  parts.push(text.slice(from))
  return parts.join('')
}

const CELLS = 'mercuryCells'
const CELLS_A_FUNCTION = 64

type Pair = { left: string; right: string }
type ChunkImport = Edit & { from: string; pairs: Pair[] }

function pairsOf(list: string, file: string): Pair[] {
  return list
    .split(',')
    .map(part => part.trim())
    .filter(part => part !== '')
    .map(part => {
      const found = /^([\w$]+)(?:\s+as\s+([\w$]+))?$/.exec(part)
      if (found === null) throw new Error(`${file}: the binding ${part} between two chunks is in a form bindingsThroughOneExport in scripts/build/cliChunks.ts does not read; teach it the form.`)
      return { left: found[1]!, right: found[2] ?? found[1]! }
    })
}

export function bindingsThroughOneExport(files: readonly CliFile[], banner: string): CliFile[] {
  const where = 'bindingsThroughOneExport in scripts/build/cliChunks.ts'
  const names = new Set(files.map(file => file.name))
  const sibling = (path: string): string | null => (path.startsWith('./') && names.has(path.slice(2)) ? path.slice(2) : null)
  const scanner = new Bun.Transpiler({ loader: 'js' })
  const elsewhere = new RegExp(`(?:from|import)\\s*"\\./(?:${[...names].map(name => name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')})"`, 'g')
  const read = new Map(
    files.map(file => {
      const { name, text } = file
      const head: ChunkImport[] = []
      const statement = /\s*import\s*(?:\{([^}]*)\}\s*from\s*)?"([^"\\]+)";?/y
      statement.lastIndex = text.startsWith(banner) ? banner.length : 0
      let headEnd = statement.lastIndex
      for (let found = statement.exec(text); found !== null; found = statement.exec(text)) {
        headEnd = statement.lastIndex
        const from = sibling(found[2]!)
        if (from !== null) head.push({ at: found.index, end: headEnd, put: '', from, pairs: pairsOf(found[1] ?? '', name) })
      }
      elsewhere.lastIndex = headEnd
      const stray = elsewhere.exec(text)
      if (stray !== null) {
        throw new Error(`${name}: a chunk is imported below the imports the file opens with (…${text.slice(Math.max(0, stray.index - 40), stray.index + 60)}…), so ${where} cannot tell which of that chunk's exports are still read by name; teach it the form.`)
      }
      const tail = /export\s*\{([^}]*)\};?\s*$/.exec(text)
      const exported = tail === null ? [] : pairsOf(tail[1]!, name)
      const loadedLazily = scanner.scanImports(text).flatMap(row => (row.kind === 'dynamic-import' && sibling(row.path) !== null ? [sibling(row.path)!] : []))
      let stem = ''
      for (let at = 0; stem === '' || text.includes(stem); at++) stem = `$${at.toString(36)}$`
      return [name, { text, head, tail: tail === null ? null : { at: tail.index, end: text.length }, exported, loadedLazily, stem }] as const
    }),
  )

  const settledOrder = new Set<string>()
  const opened = new Set<string>()
  const visit = (name: string, road: string[]): void => {
    if (settledOrder.has(name)) return
    if (opened.has(name)) throw new Error(`the chunks ${[...road.slice(road.indexOf(name)), name].join(' → ')} import each other in a ring, so one of them runs before the chunk whose cells it reads; ${where} needs the chunks in an order.`)
    opened.add(name)
    for (const row of read.get(name)!.head) visit(row.from, [...road, name])
    settledOrder.add(name)
  }
  for (const name of names) visit(name, [])

  const keptByName = new Set([...read.values()].flatMap(chunk => chunk.loadedLazily))
  const cells = new Map<string, string[]>()
  const readByName = new Map<string, Set<string>>()
  const cellOf = (from: string, exportName: string): number => {
    const list = cells.get(from) ?? []
    cells.set(from, list)
    const at = list.indexOf(exportName)
    return at >= 0 ? at : list.push(exportName) - 1
  }
  const plans = new Map(
    [...read].map(([name, chunk]) => {
      const ownExports = new Set(chunk.exported.map(pair => pair.left))
      const define: Record<string, string> = {}
      const reads: string[] = []
      const edits: Edit[] = []
      chunk.head.forEach((row, source) => {
        const offered = new Set(read.get(row.from)!.exported.map(pair => pair.right))
        const byName: Pair[] = []
        let throughCells = false
        for (const pair of row.pairs) {
          if (!offered.has(pair.left) || ownExports.has(pair.right)) {
            byName.push(pair)
            readByName.set(row.from, (readByName.get(row.from) ?? new Set()).add(pair.left))
            continue
          }
          const cell = cellOf(row.from, pair.left)
          define[pair.right] = `${chunk.stem}m${reads.length}$`
          reads.push(`${chunk.stem}${source}[${Math.floor(cell / CELLS_A_FUNCTION)}](${cell % CELLS_A_FUNCTION})`)
          throughCells = true
        }
        if (!throughCells) return
        const kept = byName.map(pair => (pair.left === pair.right ? pair.left : `${pair.left} as ${pair.right}`))
        edits.push({ at: row.at, end: row.end, put: `import{${[`${CELLS} as ${chunk.stem}${source}`, ...kept].join(',')}}from"./${row.from}";` })
      })
      return [name, { define, reads, edits }] as const
    }),
  )

  return files.map(file => {
    const chunk = read.get(file.name)!
    const { define, reads, edits } = plans.get(file.name)!
    const own = cells.get(file.name) ?? []
    if (own.length > 0) {
      const localOf = new Map(chunk.exported.map(pair => [pair.right, pair.left]))
      const functions: string[] = []
      for (let at = 0; at < own.length; at += CELLS_A_FUNCTION) {
        functions.push(`${chunk.stem}i=>{switch(${chunk.stem}i){${own.slice(at, at + CELLS_A_FUNCTION).map((exportName, cell) => `case ${cell}:return ${localOf.get(exportName)};`).join('')}}}`)
      }
      const stillByName = chunk.exported.filter(pair => keptByName.has(file.name) || !own.includes(pair.right) || (readByName.get(file.name)?.has(pair.right) ?? false))
      if (stillByName.some(pair => pair.right === CELLS)) throw new Error(`${file.name} exports a binding named ${CELLS}, the name ${where} gives the one export; give either another name.`)
      const kept = stillByName.map(pair => (pair.left === pair.right ? pair.left : `${pair.left} as ${pair.right}`))
      edits.push({ at: chunk.tail!.at, end: chunk.tail!.end, put: `var ${chunk.stem}x=[${functions.join(',')}];export{${[`${chunk.stem}x as ${CELLS}`, ...kept].join(',')}};\n` })
    }
    if (edits.length === 0) return file
    const text = edited(chunk.text, edits)
    if (reads.length === 0) return { name: file.name, text }
    const marker = new RegExp(`(?:(?<![\\w$.])(new\\s+))?${chunk.stem.replace(/\$/g, '\\$')}m(\\d+)\\$`, 'g')
    const printed = new Bun.Transpiler({ loader: 'js', target: 'node', minify: { whitespace: true, syntax: true, identifiers: false }, define })
      .transformSync(text)
      .replace(marker, (_whole: string, constructs: string | undefined, at: string) => (constructs === undefined ? reads[Number(at)]! : `${constructs}(${reads[Number(at)]})`))
    if (printed.includes(`${chunk.stem}m`)) throw new Error(`${file.name}: a read of another chunk's binding was printed in a place ${where} does not know, so its marker is still in the text; teach it the form.`)
    return { name: file.name, text: printed }
  })
}

const BEYOND_ASCII = /[^\x00-\x7f]/

function unitEscapes(text: string): string {
  let out = ''
  for (let at = 0; at < text.length; at++) {
    const unit = text.charCodeAt(at)
    if (unit === 0x5c && at + 1 < text.length) {
      const next = text.charCodeAt(at + 1)
      if (next <= 0x7f) {
        out += text[at]! + text[at + 1]!
        at++
      } else if (next === 0x2028 || next === 0x2029) {
        at++
      }
      continue
    }
    out += unit <= 0x7f ? text[at]! : `\\u${unit.toString(16).padStart(4, '0')}`
  }
  return out
}

const pointEscapes = (name: string): string => name.replace(/[^\x00-\x7f]/gu, point => `\\u{${point.codePointAt(0)!.toString(16)}}`)

function asciiEdits(source: ts.SourceFile, text: string): Edit[] {
  const beyond = [...text.matchAll(new RegExp(BEYOND_ASCII, 'g'))].map(found => found.index)
  const holds = (from: number, to: number): boolean => {
    let low = 0
    let high = beyond.length
    while (low < high) {
      const mid = (low + high) >> 1
      if (beyond[mid]! < from) low = mid + 1
      else high = mid
    }
    return low < beyond.length && beyond[low]! < to
  }
  const edits = new Map<number, Edit>()
  const put = (at: number, end: number, escapes: (raw: string) => string): void => {
    edits.set(at, { at, end, put: escapes(text.slice(at, end)) })
  }
  const visit = (node: ts.Node, readRaw: boolean): void => {
    if (!holds(node.pos, node.end)) return
    const starts = node.getStart(source)
    if (holds(node.pos, starts)) {
      for (const comment of [...(ts.getTrailingCommentRanges(text, node.pos) ?? []), ...(ts.getLeadingCommentRanges(text, node.pos) ?? [])]) {
        if (holds(comment.pos, comment.end)) put(comment.pos, comment.end, unitEscapes)
      }
    }
    switch (node.kind) {
      case ts.SyntaxKind.StringLiteral:
      case ts.SyntaxKind.RegularExpressionLiteral:
        return put(starts, node.end, unitEscapes)
      case ts.SyntaxKind.NoSubstitutionTemplateLiteral:
      case ts.SyntaxKind.TemplateHead:
      case ts.SyntaxKind.TemplateMiddle:
      case ts.SyntaxKind.TemplateTail:
        return readRaw ? undefined : put(starts, node.end, unitEscapes)
      case ts.SyntaxKind.Identifier:
      case ts.SyntaxKind.PrivateIdentifier:
        return put(starts, node.end, pointEscapes)
    }
    if (ts.isTaggedTemplateExpression(node)) {
      visit(node.tag, false)
      visit(node.template, true)
    } else if (ts.isTemplateExpression(node)) {
      visit(node.head, readRaw)
      for (const span of node.templateSpans) {
        visit(span.expression, false)
        visit(span.literal, readRaw)
      }
    } else {
      for (const child of node.getChildren(source)) visit(child, false)
    }
  }
  visit(source, false)
  return [...edits.values()]
}

export function settledCliSource(name: string, text: string): string {
  if (!BEYOND_ASCII.test(text)) return text
  const source = ts.createSourceFile(name, text, ts.ScriptTarget.Latest, false, ts.ScriptKind.JS)
  return edited(text, asciiEdits(source, text))
}

export function beyondAscii(text: string): string | null {
  const found = BEYOND_ASCII.exec(text)
  if (found === null) return null
  return `U+${found[0].codePointAt(0)!.toString(16).toUpperCase().padStart(4, '0')} in …${text.slice(Math.max(0, found.index - 60), found.index + 40).replace(/\n/g, '\\n')}…`
}
