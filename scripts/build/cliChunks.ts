import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { relative, sep } from 'node:path'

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

export function inFileLazyImports(root: string, src: string, splitPoints: Readonly<Record<string, readonly string[]>>): { rewriter: import('bun').BunPlugin; unmetSplitPoints: () => string[] } {
  const parsers = { ts: new Bun.Transpiler({ loader: 'ts' }), tsx: new Bun.Transpiler({ loader: 'tsx' }) }
  const met = new Set<string>()
  const where = 'inFileLazyImports in scripts/build/cliChunks.ts'

  const inline = (file: string, text: string, loader: 'ts' | 'tsx'): string => {
    const parser = parsers[loader]
    const before = parser.scanImports(text)
    const dynamic = tally(before, 'dynamic-import')
    const split = new Set(splitPoints[file] ?? [])
    for (const spec of split) if (dynamic.has(spec)) met.add(`${file} → ${spec}`)
    const wrote = new Map<string, number>()
    const out = text.replace(IN_TREE_IMPORT, (whole: string, quote: string, spec: string, at: number) => {
      if (!dynamic.has(spec) || split.has(spec)) return whole
      if (/typeof\s*$/.test(text.slice(Math.max(0, at - 16), at)) || /^\s*\.\s*[A-Z_$]/.test(text.slice(at + whole.length, at + whole.length + 8))) return whole
      wrote.set(spec, (wrote.get(spec) ?? 0) + 1)
      return `Promise.resolve().then(() => require(${quote}${spec}${quote}))`
    })
    if (wrote.size === 0 && [...dynamic.keys()].every(spec => !IN_TREE.test(spec) || split.has(spec))) return text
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
        const under = src.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
        build.onLoad({ filter: new RegExp(`^${under}[\\\\/].*\\.tsx?$`) }, args => {
          const loader = args.path.endsWith('x') ? ('tsx' as const) : ('ts' as const)
          const text = readFileSync(args.path, 'utf8')
          return { contents: text.includes('import(') ? inline(relative(root, args.path).split(sep).join('/'), text, loader) : text, loader }
        })
      },
    },
    unmetSplitPoints: () => Object.entries(splitPoints).flatMap(([file, specs]) => specs.map(spec => `${file} → ${spec}`)).filter(point => !met.has(point)),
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
