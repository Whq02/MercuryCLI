import { basename, dirname, extname, isAbsolute, join, resolve } from 'node:path'
import type { CombinedDiscovery, ImportLink, Reached } from '../../../crew/fold/contracts.js'
import { relativeKey } from '../../../platform/host-os/paths.js'
import { errorMessage } from '../../../platform/errors/errors.js'
import { controlCharacterPathRefusal } from '../../../platform/files/path.js'
import type { ToolUseContext } from '../../kit/tool.js'
import type { Ecosystem, Unit } from './manifests.js'

const SCAN_LIMIT = 8_000
const PARSE_LIMIT = 600
const WIDE = 48
const WORD = /[\w$-]+/g
const SEGMENT = /(?<=['"`/])[\w$-]+(?=['"`./?#])/g
const SOURCE = /\.(?:[cm]?[jt]sx?|pyi?)$/
const FOLLOWED = new Set<Ecosystem | undefined>(['node', 'python', undefined])

type Scope = { allow(file: string): boolean; signal: AbortSignal }
type Imports = { files: Set<string>; units: Set<Unit> }

function spoken(file: string): { word: string; plain: boolean } {
  const base = basename(file).replace(/\.[^.]+$/, '')
  const name = /^(?:index|__init__)(?:\.|$)/.test(base) ? basename(dirname(file)) : base
  const word = name.match(WORD)?.[0] ?? ''
  return { word, plain: name.startsWith(word) }
}

function packageWord(unit: Unit): string {
  return unit.name.match(WORD)?.at(-1) ?? ''
}

export async function contributedReach(root: string, sets: readonly (readonly string[])[], scope: Scope): Promise<{ files: Reached[]; limits: string[] }> {
  const [{ inside, readWorkspaceText }, { dependants, family, readGraph }, { importResolver, importsOf }] = await Promise.all([import('./files.js'), import('./graph.js'), import('./imports.js')])
  const dir = resolve(root)
  const local = (file: string): string => relativeKey(dir, file)
  const some = (names: Iterable<string>): string => {
    const all = [...names].sort()
    return `${all.slice(0, 3).join(', ')}${all.length > 3 ? ` and ${all.length - 3} more` : ''}`
  }
  const unfollowed = (file: string): boolean => !FOLLOWED.has(family(`x${extname(file)}`))
  const code = sets.map(files => [...new Set(files.filter(file => (SOURCE.test(file) || unfollowed(file)) && !isAbsolute(file) && !controlCharacterPathRefusal(file)).map(file => resolve(dir, file)))].filter(file => inside(dir, file)).sort())
  const asked = code.map(files => files.filter(file => SOURCE.test(file)))
  const apart = (lists: string[][], pair: (file: string, next: string) => boolean): boolean => lists.some((files, at) => lists.some((others, other) => other > at && files.some(file => others.some(next => next !== file && pair(file, next)))))
  const left = apart(code, (file, next) => unfollowed(file) || unfollowed(next)) ? [`only JavaScript, TypeScript and Python imports are followed; what imports ${some(new Set(code.flat().filter(unfollowed).map(local)))} was not looked for`] : []
  if (!apart(asked, () => true)) return { files: [], limits: left }
  try {
    const graph = await readGraph(dir, asked.flat(), scope)
    const present = new Set(graph.files)
    const seeds = asked.map(files => files.filter(file => present.has(file)))
    const owners = seeds.map(files => new Set(files.flatMap(file => graph.owners(file))))
    const above = owners.map(units => dependants(graph, units))
    const loose = seeds.filter(files => files.some(file => !graph.owners(file).length)).length > 1
    const common = new Set<Unit>()
    for (const [at, units] of above.entries()) for (const unit of units) if (above.some((other, index) => index > at && other.has(unit))) common.add(unit)
    const between = new Set<Unit>()
    for (const units of above) for (const unit of units) if ([...dependants(graph, [unit])].some(consumer => common.has(consumer))) between.add(unit)
    const listed = [...new Set([...seeds.flat(), ...graph.files.filter(file => {
      if (!SOURCE.test(file)) return false
      const [owner] = graph.owners(file)
      return owner ? between.has(owner) : loose
    })])]
    const scanned = listed.slice(0, SCAN_LIMIT)
    const mentions = new Map<string, string[]>()
    const anywhere = new Set<string>()
    for (const file of scanned) {
      const { word, plain } = spoken(file)
      mentions.set(word, [])
      if (!plain) anywhere.add(word)
    }
    for (const unit of graph.units) if (unit.kind === 'node') mentions.set(packageWord(unit), [])
    let unread = 0
    for (let at = 0; at < scanned.length; at += 64) {
      await Promise.all(scanned.slice(at, at + 64).map(async file => {
        try {
          const text = await readWorkspaceText(file, scope)
          const script = !/\.pyi?$/.test(file)
          const note = (word: string): void => {
            const named = mentions.get(word)
            if (named && named.at(-1) !== file) named.push(file)
          }
          for (const [word] of text.matchAll(script ? SEGMENT : WORD)) note(word)
          if (script && anywhere.size) for (const [word] of text.matchAll(WORD)) if (anywhere.has(word)) note(word)
        } catch {
          scope.signal.throwIfAborted()
          unread++
        }
      }))
    }
    const resolveImport = importResolver(graph, scope)
    const entries = new Map<Unit, Promise<Set<string>>>()
    const entriesOf = (unit: Unit): Promise<Set<string>> => {
      const known = entries.get(unit) ?? resolveImport(join(dir, 'index.js'), unit.name).then(found => new Set(found.files))
      entries.set(unit, known)
      return known
    }
    const outside = (unit: Unit): string[] => (mentions.get(packageWord(unit)) ?? []).filter(file => graph.owners(file)[0] !== unit).sort()
    const namersOf = async (target: string): Promise<string[]> => {
      const [owner] = graph.owners(target)
      const byPackage = owner?.kind === 'node' && (await entriesOf(owner)).has(target) ? outside(owner) : []
      return [...new Set([...mentions.get(spoken(target).word) ?? [], ...byPackage])].filter(file => file !== target).sort()
    }
    const unresolved = async (units: Iterable<Unit>): Promise<Unit[]> => {
      const found: Unit[] = []
      for (const unit of units) if (unit.kind === 'node' && !(await entriesOf(unit)).size) found.push(unit)
      return found
    }
    const namers = async (targets: Iterable<string>, units: Iterable<Unit> = []): Promise<Set<string>> => {
      const found = new Set<string>()
      for (const target of targets) for (const file of await namersOf(target)) found.add(file)
      for (const unit of await unresolved(units)) for (const file of outside(unit)) found.add(file)
      return found
    }
    const facts = new Map<string, Promise<Imports | undefined>>()
    const unparsed = new Set<string>()
    const narrowed = new Set<string>()
    let cut = false
    const importsIn = (file: string): Promise<Imports | undefined> => {
      const known = facts.get(file)
      if (known) return known
      if (facts.size >= PARSE_LIMIT) {
        cut = true
        return Promise.resolve(undefined)
      }
      const read = (async () => {
        try {
          const specifiers = await importsOf(file, await readWorkspaceText(file, scope))
          if (!specifiers) {
            unparsed.add(file)
            return undefined
          }
          const found = await Promise.all(specifiers.map(specifier => resolveImport(file, specifier)))
          return { files: new Set(found.flatMap(row => row.files)), units: new Set(found.flatMap(row => row.unit && !row.files.length ? [row.unit] : [])) }
        } catch {
          scope.signal.throwIfAborted()
          unparsed.add(file)
          return undefined
        }
      })()
      facts.set(file, read)
      return read
    }
    const naming = await Promise.all(seeds.map((files, member) => namers(files, owners[member])))
    const reach = seeds.map(files => new Map(files.map(file => [file, new Map<string, ImportLink>([[file, { chain: [file] }]])])))
    const link = (member: number, file: string, to: string, made: ImportLink): void => {
      const known = reach[member]!.get(file) ?? new Map<string, ImportLink>()
      if (to !== file && !known.has(to)) known.set(to, made)
      reach[member]!.set(file, known)
    }
    const direct: Array<Map<string, ImportLink[]>> = []
    for (const member of seeds.keys()) {
      const beside = new Set(seeds.flatMap((files, other) => other === member ? [] : [...files, ...naming[other]!]))
      const worth = (label: string, callers: readonly string[]): readonly string[] => {
        if (callers.length <= WIDE) return callers
        narrowed.add(label)
        return callers.filter(file => beside.has(file))
      }
      const found = new Map<string, ImportLink[]>()
      const take = (caller: string, to: string, made: ImportLink): void => {
        link(member, caller, to, made)
        found.set(caller, [...found.get(caller) ?? [], made])
      }
      for (const target of seeds[member]!) for (const caller of worth(local(target), await namersOf(target))) {
        if ((await importsIn(caller))?.files.has(target)) take(caller, target, { chain: [caller, target] })
      }
      for (const unit of await unresolved(owners[member]!)) for (const caller of worth(`the package ${unit.name}`, outside(unit))) {
        if ((await importsIn(caller))?.units.has(unit)) take(caller, `\0${unit.name}`, { chain: [caller], named: unit.name })
      }
      direct.push(found)
    }
    const beyond = await Promise.all(direct.map(found => namers(found.keys())))
    for (const member of seeds.keys()) {
      const meeting = new Set(seeds.flatMap((files, other) => other === member ? [] : [...files, ...direct[other]!.keys(), ...beyond[other]!]))
      for (const [via, rest] of [...direct[member]!].sort(([a], [b]) => (a < b ? -1 : 1))) for (const caller of await namersOf(via)) {
        if (!meeting.has(caller) || !(await importsIn(caller))?.files.has(via)) continue
        for (const made of rest) link(member, caller, made.named === undefined ? made.chain.at(-1)! : `\0${made.named}`, { ...made, chain: [caller, ...made.chain] })
      }
    }
    const files: Reached[] = []
    for (const file of [...new Set(reach.flatMap(reached => [...reached.keys()]))].sort()) {
      const found = reach.map(reached => [...reached.get(file)?.values() ?? []])
      if (found.filter(links => links.length).length < 2) continue
      files.push({ file: local(file), links: found.map(links => links.map(made => ({ ...made, chain: made.chain.map(local) }))) })
    }
    const limits = [...left]
    if (listed.length > scanned.length) limits.push(`${listed.length - scanned.length} source files beyond the first ${SCAN_LIMIT} were not read`)
    if (unread) limits.push(`${unread} source ${unread === 1 ? 'file' : 'files'} could not be read`)
    if (unparsed.size) limits.push(`imports could not be parsed in ${some([...unparsed].map(local))}`)
    if (narrowed.size) limits.push(`more than ${WIDE} files name ${some(narrowed)}; only those that also name another contribution were checked`)
    if (cut) limits.push(`imports were parsed in ${PARSE_LIMIT} files; the rest that name a contribution were not checked`)
    return { files, limits: [...limits, ...graph.gaps] }
  } catch (error) {
    scope.signal.throwIfAborted()
    return { files: [], limits: [...left, errorMessage(error)] }
  }
}

export function foldDiscovery(context: ToolUseContext): CombinedDiscovery {
  return {
    reach: async (root, sets) => contributedReach(root, sets, (await import('./scope.js')).scopeFor(context, [])),
    tests: async (root, related, paired) => (await import('./affected.js')).foldTests(context, root, related, paired),
  }
}
