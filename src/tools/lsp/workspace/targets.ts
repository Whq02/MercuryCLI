import { basename, dirname, join } from 'node:path'
import { languageByName, loadGrammarEngine, parsePolyglot } from '../../../platform/grammars/grammarFacility.js'
import { inside, readWorkspaceText, type ReadScope } from './files.js'
import type { Graph } from './graph.js'
import type { Unit } from './manifests.js'

const systems = new Set(['aix', 'android', 'darwin', 'dragonfly', 'freebsd', 'hurd', 'illumos', 'ios', 'js', 'linux', 'nacl', 'netbsd', 'openbsd', 'plan9', 'solaris', 'wasip1', 'windows', 'zos'])
const machines = new Set(['386', 'amd64', 'arm', 'arm64', 'loong64', 'mips', 'mips64', 'mips64le', 'mipsle', 'ppc64', 'ppc64le', 'riscv64', 's390x', 'wasm'])
const unixes = new Set(['aix', 'android', 'darwin', 'dragonfly', 'freebsd', 'hurd', 'illumos', 'ios', 'linux', 'netbsd', 'openbsd', 'solaris'])
const names: Record<string, string> = { win32: 'windows', sunos: 'solaris', x64: 'amd64', ia32: '386', mipsel: 'mipsle' }

export function goTags(file: string, text: string): string[] | undefined {
  const system = names[process.platform] ?? process.platform
  const machine = names[process.arch] ?? process.arch
  const parts = basename(file, '.go').replace(/_test$/, '').split('_').slice(1)
  const last = parts.at(-1) ?? ''
  const before = parts.at(-2) ?? ''
  if (machines.has(last) ? last !== machine || systems.has(before) && before !== system : systems.has(last) && last !== system) return undefined
  const line = /^\/\/go:build[ \t]+(.+)$/m.exec(text.slice(0, Math.max(0, text.search(/^package\s/m))))?.[1]
  const tokens = line?.match(/&&|\|\||[()!]|[\w.]+/g) ?? []
  if (!tokens.length) return []
  const given = (token: string): boolean => token === system || token === machine || token === 'unix' && unixes.has(system) || token === 'cgo' || token === 'gc' || /^go1\.\d+$/.test(token)
  const custom = [...new Set(tokens.filter(token => /^[\w.]+$/.test(token) && token !== 'ignore' && token !== 'gccgo' && token !== 'unix' && !systems.has(token) && !machines.has(token) && !given(token)))]
  const holds = (tags: readonly string[]): boolean => {
    let at = 0
    const atom = (): boolean => {
      const token = tokens[at++] ?? ''
      if (token === '!') return !atom()
      if (token !== '(') return given(token) || tags.includes(token)
      const value = either()
      at++
      return value
    }
    const both = (): boolean => {
      let value = atom()
      while (tokens[at] === '&&') {
        at++
        value = atom() && value
      }
      return value
    }
    const either = (): boolean => {
      let value = both()
      while (tokens[at] === '||') {
        at++
        value = both() || value
      }
      return value
    }
    return either()
  }
  return [[], ...custom.map(tag => [tag]), ...custom.flatMap((tag, index) => custom.slice(index + 1).map(other => [tag, other])), custom].find(holds)
}

async function declaredModules(file: string, text: string, known: ReadonlySet<string>, top: string): Promise<string[]> {
  const engine = await loadGrammarEngine()
  const language = languageByName('rust')
  const parsed = language && engine.state === 'ok' ? await parsePolyglot(engine, language, text) : undefined
  if (!parsed || 'state' in parsed) return []
  try {
    const found: string[] = []
    const here = dirname(file)
    const below = /^(?:mod|main|lib)\.rs$/.test(basename(file)) || here === top ? here : join(here, basename(file, '.rs'))
    let placed: string | undefined
    for (const node of parsed.tree.rootNode.namedChildren) {
      const path = node.type === 'attribute_item' ? /^#\[path\s*=\s*"([^"]+)"\]$/.exec(node.text)?.[1] : undefined
      const name = node.type === 'mod_item' && !node.namedChildren.some(child => child.type === 'declaration_list') ? node.namedChildren.find(child => child.type === 'identifier')?.text : undefined
      if (name) found.push(...(placed ? [join(here, placed)] : [join(below, `${name}.rs`), join(below, name, 'mod.rs')]).filter(candidate => known.has(candidate)))
      placed = path
    }
    return found
  } finally {
    parsed.tree.delete()
  }
}

export async function cargoTestTargets(graph: Graph, unit: Unit, changed: readonly string[], scope: ReadScope): Promise<Array<{ name: string; root: string }> | undefined> {
  const top = join(unit.dir, 'tests')
  const mine = changed.filter(file => graph.owners(file)[0] === unit)
  if (!mine.length || mine.some(file => !inside(top, file) || !file.endsWith('.rs'))) return undefined
  const known = new Set(graph.files)
  try {
    if (/^\s*(?:\[\[test\]\]|autotests\s*=\s*false)/m.test(await readWorkspaceText(join(unit.dir, 'Cargo.toml'), scope))) return undefined
    const targets: Array<{ name: string; root: string; files: Set<string> }> = []
    for (const root of graph.files) {
      const name = dirname(root) === top && root.endsWith('.rs') ? basename(root, '.rs') : basename(root) === 'main.rs' && dirname(dirname(root)) === top ? basename(dirname(root)) : undefined
      if (!name) continue
      const files = new Set([root])
      for (const file of files) for (const module of await declaredModules(file, await readWorkspaceText(file, scope), known, top)) files.add(module)
      targets.push({ name, root, files })
    }
    if (mine.some(file => !targets.some(target => target.files.has(file)))) return undefined
    return targets.filter(target => mine.some(file => target.files.has(file))).map(({ name, root }) => ({ name, root }))
  } catch {
    scope.signal?.throwIfAborted()
    return undefined
  }
}
