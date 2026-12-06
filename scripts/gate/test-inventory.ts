#!/usr/bin/env bun
import { execFileSync } from 'node:child_process'
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'
import ts from 'typescript'
import { estateOf as docEstateOf, factsOf as docFactsOf } from '../lib/docTextReads.ts'
import { estateOf as srcEstateOf, factsOf as srcFactsOf } from '../lib/sourceTextReads.ts'
import { ModuleCache, calleeName, slash, stringText, visit } from './sourceCensus.ts'

const ROOT = resolve(import.meta.dir, '..', '..')
const SELF = 'scripts/gate/test-inventory.ts'
const SEED = 'scripts/gate/duration-seed.tsv'
const CODE = /\.(?:ts|tsx|mts|cts|js|jsx|mjs|cjs)$/
const STORED = /(?:^|\/)(?:fixtures|baselines|goldens?|stills|snapshots)(?:\/|$)|(?:^|\/)[^/]*(?:golden|still|baseline)[^/]*\.[a-z]+$|\.snap$/i
const NOT_STORED = /(?:^|\/)(?:members\.txt|run-all\.sh)$|\.(?:ts|tsx|mts|cts|js|jsx|mjs|cjs|sh|py)$/
const CLOCK_CODE = /\bDate\.now\s*\(|\bperformance\.now\s*\(|\bprocess\.hrtime\b|\bBun\.nanoseconds\s*\(|\bnew Date\(\s*\)/g
const SLEEP_CODE = /\bBun\.sleep(?:Sync)?\s*\(|(?<![.\w$])sleep(?:Sync)?\s*\(|\bAtomics\.wait\s*\(|\bsetTimeout\s*\(\s*(?:r|res|resolve|done|wake|next)\s*,/g
const CLOCK_SHELL = /\$\{?SECONDS\b|\bdate\s+\+%s|\btime\.(?:time|monotonic|perf_counter)\s*\(/g
const SLEEP_SHELL = /(?:^|[\s;&|(])sleep\s+[0-9.$]|\btime\.sleep\s*\(/g
const MARK_SIZE = 1200
const MARK_LINE = /^\s*(?:\[PASS\]|PASS\b|[✓✔]\s|ok\s)/
const MARK_CODE = /\b(?:PASS|FAIL)\b|[✓✔✗]|['"`]\s*ok\s/
const MARK_TEXT = /\[PASS\]|[✓✔] /g
const COLUMNS = ['suite', 'class', 'member', 'file', 'seconds', 'from', 'passes', 'marks', 'check_calls', 'rc', 'src_reads', 'src_searches', 'doc_reads', 'doc_searches', 'root_reads', 'root_searches', 'stills', 'clock', 'sleep', 'src_imports', 'peers', 'sole', 'last_change']

type Member = { suite: string; cls: string; row: string; file: string }
type Suite = { suite: string; cls: string; members: Member[] }
type Reading = { seconds: number; rc: number; passes: number; marks: number }
type Pool = { walls: Map<string, number>; readings: Map<string, Map<string, Reading>> }
type Reads = { reads: number; searches: number }

const fail = (why: string): never => {
  console.error(`${SELF}: ${why}`)
  process.exit(1)
}

const args = process.argv.slice(2)
if (args.length < 1 || args.length > 2) fail(`usage: bun ${SELF} <pool-out-dir> [<out.tsv>] — the pool directory holds shard-*/<suite>.out and <suite>.secs`)
const poolDir = resolve(args[0]!)
const outPath = args[1] === undefined ? null : resolve(args[1])

function suitesOf(): { suites: Suite[]; stale: string[] } {
  const suites: Suite[] = []
  const stale: string[] = []
  for (const dir of readdirSync(join(ROOT, 'scripts')).sort()) {
    const runner = join(ROOT, 'scripts', dir, 'run-all.sh')
    if (!existsSync(runner)) continue
    const text = readFileSync(runner, 'utf8')
    const cls = /^# gate-class:\s*(\S+)/m.exec(text)?.[1]
    if (cls === undefined) continue
    const base = /'scripts\/([\w-]+)\/\$name'/.exec(text)?.[1] ?? dir
    const list = join(ROOT, 'scripts', dir, 'members.txt')
    const members: Member[] = []
    if (!existsSync(list)) members.push({ suite: dir, cls, row: 'run-all.sh', file: `scripts/${dir}/run-all.sh` })
    else
      for (const line of readFileSync(list, 'utf8').split(/\r?\n/)) {
        const trimmed = line.trim()
        if (trimmed === '' || trimmed.startsWith('#')) continue
        const [name, ...rest] = trimmed.split(/\s+/)
        const file = name!.startsWith('scripts/') ? name! : `scripts/${base}/${name}`
        const row = rest.length === 0 ? name! : `${name} ${trimmed.slice(name!.length).trim()}`
        if (!existsSync(join(ROOT, file))) stale.push(`scripts/${dir}/members.txt: the row "${row}" names ${file}, which does not exist — take the row out in the commit that removes the file, or restore the file`)
        members.push({ suite: dir, cls, row, file })
      }
    suites.push({ suite: dir, cls, members })
  }
  return { suites, stale }
}

function poolOf(dir: string, suites: Suite[]): Pool {
  const walls = new Map<string, number>()
  const readings = new Map<string, Map<string, Reading>>()
  const bySuite = new Map(suites.map(s => [s.suite, s]))
  let shards: string[]
  try {
    shards = readdirSync(dir).filter(d => d.startsWith('shard-') && statSync(join(dir, d)).isDirectory())
  } catch {
    return fail(`${dir} is not a readable pool output directory`)
  }
  if (shards.length === 0) fail(`${dir} holds no shard-* directory: name the output directory of a pool run`)
  for (const shard of shards) {
    for (const entry of readdirSync(join(dir, shard))) {
      if (!entry.endsWith('.out')) continue
      const suite = bySuite.get(entry.slice(0, -'.out'.length))
      if (suite === undefined) continue
      const secs = join(dir, shard, `${suite.suite}.secs`)
      if (existsSync(secs)) walls.set(suite.suite, Number(readFileSync(secs, 'utf8').trim()))
      const fileOf = new Map(suite.members.map(m => [m.row, m.file]))
      const got = new Map<string, Reading>()
      const text = readFileSync(join(dir, shard, entry), 'utf8')
      if (suite.members.length === 1 && suite.members[0]!.row === 'run-all.sh') {
        const rc = join(dir, shard, `${suite.suite}.rc`)
        const all = text.split('\n')
        got.set('run-all.sh', { seconds: walls.get(suite.suite) ?? 0, rc: existsSync(rc) ? Number(readFileSync(rc, 'utf8').trim()) : 0, passes: all.filter(l => l.includes('[PASS]')).length, marks: all.filter(l => MARK_LINE.test(l)).length })
      }
      let open: { row: string; file: string; passes: number; marks: number } | null = null
      for (const line of text.split('\n')) {
        const opened = /^── (\S+): (.+)$/.exec(line)
        if (opened && opened[1] === suite.suite && fileOf.has(opened[2]!)) {
          open = { row: opened[2]!, file: fileOf.get(opened[2]!)!, passes: 0, marks: 0 }
          continue
        }
        const closed = /── (\S+)(?: \([^)]*\))?  (\d+)s rc=(\d+)$/.exec(line)
        if (closed && open && closed[1] === open.file) {
          const before = line.slice(0, closed.index)
          got.set(open.row, { seconds: Number(closed[2]), rc: Number(closed[3]), passes: open.passes + (before.includes('[PASS]') ? 1 : 0), marks: open.marks + (MARK_LINE.test(before) ? 1 : 0) })
          open = null
          continue
        }
        if (open && line.includes('[PASS]')) open.passes++
        if (open && MARK_LINE.test(line)) open.marks++
      }
      readings.set(suite.suite, got)
    }
  }
  return { walls, readings }
}

function seedOf(): Map<string, number> {
  const seed = new Map<string, number>()
  for (const line of readFileSync(join(ROOT, SEED), 'utf8').split('\n')) {
    const m = /^([\w-]+)\t(\d+)$/.exec(line)
    if (m) seed.set(m[1]!, Number(m[2]))
  }
  return seed
}

function listed(): string[] {
  return execFileSync('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard'], { cwd: ROOT, encoding: 'utf8', maxBuffer: 1 << 28 })
    .split('\0')
    .filter(Boolean)
}

function textReads(files: string[]): { src: Map<string, Reads>; doc: Map<string, Reads>; root: Map<string, Reads> } {
  const src = new Map<string, Reads>()
  const doc = new Map<string, Reads>()
  const root = new Map<string, Reads>()
  const srcEstate = srcEstateOf(ROOT)
  for (const [script, f] of srcFactsOf(ROOT, { ...srcEstate, scripts: files }).facts) src.set(script, { reads: f.pins.size, searches: f.searches.length })
  const docEstate = docEstateOf(ROOT)
  for (const file of listed()) {
    if (file.includes('/')) continue
    const key = file.toLowerCase()
    docEstate.docs.files.set(key, file)
    docEstate.docs.names.add(key)
  }
  const atRoot = (file: string): boolean => !file.includes('/')
  for (const [script, f] of docFactsOf(ROOT, { ...docEstate, scripts: files }).facts) {
    const pinned = [...f.pins.keys()]
    doc.set(script, { reads: pinned.filter(p => !atRoot(p)).length, searches: f.searches.filter(h => !atRoot(h.file)).length })
    root.set(script, { reads: pinned.filter(atRoot).length, searches: f.searches.filter(h => atRoot(h.file)).length })
  }
  return { src, doc, root }
}

function resolveImport(from: string, spec: string): string | null {
  if (!spec.startsWith('.')) return null
  const base = resolve(dirname(from), spec)
  const tries = [base, base.replace(/\.js$/, '.ts'), base.replace(/\.js$/, '.tsx'), base.replace(/\.mjs$/, '.mts'), `${base}.ts`, `${base}.tsx`, `${base}.mjs`, `${base}.js`, join(base, 'index.ts'), join(base, 'index.tsx')]
  for (const t of tries) if (existsSync(t) && statSync(t).isFile()) return t
  return null
}

function importsOf(sf: ts.SourceFile): string[] {
  const specs: string[] = []
  for (const s of sf.statements) {
    if (ts.isImportDeclaration(s)) {
      const clause = s.importClause
      if (clause?.isTypeOnly) continue
      if (s.attributes && /\b(?:text|file)\b/.test(s.attributes.getText(sf))) continue
      const named = clause?.namedBindings
      if (clause && !clause.name && named && ts.isNamedImports(named) && named.elements.length > 0 && named.elements.every(e => e.isTypeOnly)) continue
      const spec = stringText(s.moduleSpecifier)
      if (spec !== undefined) specs.push(spec)
    } else if (ts.isExportDeclaration(s) && s.moduleSpecifier && !s.isTypeOnly) {
      const spec = stringText(s.moduleSpecifier)
      if (spec !== undefined) specs.push(spec)
    }
  }
  visit(sf, n => {
    if (!ts.isCallExpression(n) || n.arguments.length === 0) return
    const dynamic = n.expression.kind === ts.SyntaxKind.ImportKeyword || (ts.isIdentifier(n.expression) && n.expression.text === 'require')
    const spec = dynamic ? stringText(n.arguments[0]!) : undefined
    if (spec !== undefined) specs.push(spec)
  })
  return specs
}

function markNames(sf: ts.SourceFile): Set<string> {
  const found: Array<{ name: string; body: ts.Node }> = []
  visit(sf, n => {
    let name: string | undefined
    let body: ts.Node | undefined
    if ((ts.isFunctionDeclaration(n) || ts.isMethodDeclaration(n)) && n.name && ts.isIdentifier(n.name)) [name, body] = [n.name.text, n]
    else if ((ts.isVariableDeclaration(n) || ts.isPropertyAssignment(n)) && ts.isIdentifier(n.name) && n.initializer && (ts.isArrowFunction(n.initializer) || ts.isFunctionExpression(n.initializer))) [name, body] = [n.name.text, n.initializer]
    if (name === undefined || body === undefined) return
    const text = body.getText(sf)
    if (text.length <= MARK_SIZE && MARK_CODE.test(text)) found.push({ name, body })
  })
  const holds = (outer: ts.Node, inner: ts.Node): boolean => outer !== inner && outer.pos <= inner.pos && inner.end <= outer.end
  return new Set(found.filter(f => !found.some(g => holds(f.body, g.body))).map(f => f.name))
}

const isAssert = (callee: ts.Expression): boolean => (ts.isIdentifier(callee) && callee.text === 'assert') || (ts.isPropertyAccessExpression(callee) && ts.isIdentifier(callee.expression) && callee.expression.text === 'assert')

function main(): void {
  const { suites, stale } = suitesOf()
  if (stale.length > 0) {
    for (const s of stale) console.error(s)
    fail(`${stale.length} member row(s) name no file; nothing written`)
  }
  const members = suites.flatMap(s => s.members)
  const files = [...new Set(members.map(m => m.file))].sort()
  const pool = poolOf(poolDir, suites)
  const seed = seedOf()
  const tracked = listed()
  const stored = tracked.filter(f => f.startsWith('scripts/') && STORED.test(f) && !NOT_STORED.test(f))
  const storedDirs = new Set<string>()
  for (const f of stored) {
    const parts = f.split('/')
    for (let i = 2; i < parts.length; i++) {
      const dir = parts.slice(0, i).join('/')
      if (STORED.test(`${dir}/`)) storedDirs.add(dir)
    }
  }
  const reads = textReads(files)
  const modules = new ModuleCache(ROOT)
  const marksOf = new Map<string, Set<string>>()
  const helperMarks = (path: string): Set<string> => {
    const known = marksOf.get(path)
    if (known !== undefined) return known
    const parsed = modules.get(path)
    const names = parsed === null ? new Set<string>() : markNames(parsed.sf)
    marksOf.set(path, names)
    return names
  }

  type Facts = { checkCalls: number; stills: number; clock: number; sleep: number; srcImports: Set<string> }
  const factsOf = new Map<string, Facts>()
  for (const file of files) {
    const full = join(ROOT, file)
    const text = readFileSync(full, 'utf8')
    const facts: Facts = { checkCalls: 0, stills: 0, clock: 0, sleep: 0, srcImports: new Set() }
    const literals = new Set<string>()
    if (CODE.test(file)) {
      const parsed = modules.get(full)
      if (parsed !== null) {
        const sf = parsed.sf
        const marks = new Set(markNames(sf))
        for (const spec of importsOf(sf)) {
          const target = resolveImport(full, spec)
          if (target === null) continue
          const rel = slash(relative(ROOT, target))
          if (rel.startsWith('src/')) facts.srcImports.add(rel)
          else if (rel.startsWith('scripts/') && CODE.test(rel)) for (const name of helperMarks(target)) marks.add(name)
        }
        visit(sf, n => {
          if (ts.isCallExpression(n) && (marks.has(calleeName(n) ?? '') || isAssert(n.expression))) facts.checkCalls++
          const s = stringText(n)
          if (s !== undefined) literals.add(slash(s).replace(/^\.\//, ''))
          if (ts.isTemplateExpression(n)) literals.add(n.head.text)
        })
        if (facts.checkCalls === 0) facts.checkCalls = (text.match(MARK_TEXT) ?? []).length
      }
      facts.clock = (text.match(CLOCK_CODE) ?? []).length
      facts.sleep = (text.match(SLEEP_CODE) ?? []).length
    } else {
      facts.checkCalls = (text.match(/\bPASS\b|[✓✔] /g) ?? []).length
      facts.clock = (text.match(CLOCK_SHELL) ?? []).length
      facts.sleep = (text.match(SLEEP_SHELL) ?? []).length
      for (const m of text.matchAll(/['"]([^'"\n]+)['"]|(?:^|\s)([\w./-]+)/g)) literals.add((m[1] ?? m[2])!.replace(/^\.\//, ''))
    }
    const here = dirname(file)
    const named = new Set<string>()
    for (const f of stored) {
      const name = f.slice(f.lastIndexOf('/') + 1)
      if (literals.has(f) || literals.has(slash(relative(here, f))) || (`${dirname(f)}/`.startsWith(`${here}/`) && literals.has(name))) named.add(f)
    }
    for (const d of storedDirs) {
      if ([...named].some(f => f.startsWith(`${d}/`))) continue
      if (literals.has(d) || literals.has(`${d}/`) || literals.has(slash(relative(here, d))) || literals.has(`${slash(relative(here, d))}/`)) named.add(`${d}/`)
    }
    facts.stills = named.size
    factsOf.set(file, facts)
  }

  const rowsOfFile = new Map<string, number>()
  for (const m of members) rowsOfFile.set(m.file, (rowsOfFile.get(m.file) ?? 0) + 1)
  const importers = new Map<string, Set<string>>()
  for (const [file, f] of factsOf) for (const mod of f.srcImports) importers.set(mod, (importers.get(mod) ?? new Set()).add(file))
  const peersOf = (file: string): { peers: number; sole: number } => {
    const mods = [...factsOf.get(file)!.srcImports]
    const sole = mods.filter(m => importers.get(m)!.size === 1).length
    const rarest = mods.reduce((a, b) => (importers.get(a)!.size <= importers.get(b)!.size ? a : b))
    let peers = 0
    for (const other of importers.get(rarest)!) {
      if (other === file) continue
      const theirs = factsOf.get(other)!.srcImports
      if (mods.every(m => theirs.has(m))) peers += rowsOfFile.get(other)!
    }
    return { peers, sole }
  }

  const lastChange = new Map<string, string>()
  const wanted = new Set(files)
  let date = ''
  for (const line of execFileSync('git', ['log', '--format=%x01%cs', '--name-only', '--diff-merges=dense-combined', '--', 'scripts'], { cwd: ROOT, encoding: 'utf8', maxBuffer: 1 << 30 }).split('\n')) {
    if (line.startsWith('\x01')) date = line.slice(1)
    else if (wanted.has(line) && !lastChange.has(line)) lastChange.set(line, date)
  }

  const lines = [COLUMNS.join('\t')]
  let memberSeconds = 0
  let unread = 0
  const suiteSeconds = { pool: 0, seed: 0, poolSuites: 0, seedSuites: 0 }
  const byClass = new Map<string, number>()
  for (const suite of suites) {
    byClass.set(suite.cls, (byClass.get(suite.cls) ?? 0) + 1)
    const got = pool.readings.get(suite.suite)
    const wall = pool.walls.get(suite.suite)
    const seeded = seed.get(suite.suite) ?? 0
    if (got !== undefined && wall !== undefined) {
      suiteSeconds.pool += wall
      suiteSeconds.poolSuites++
    } else {
      suiteSeconds.seed += seeded
      suiteSeconds.seedSuites++
    }
    const share = Math.floor(seeded / suite.members.length)
    suite.members.forEach((m, i) => {
      const reading = got?.get(m.row)
      const seconds = got !== undefined ? reading?.seconds : share + (i === 0 ? seeded - share * suite.members.length : 0)
      if (seconds === undefined) unread++
      else memberSeconds += seconds
      const f = factsOf.get(m.file)!
      const src = reads.src.get(m.file)
      const doc = reads.doc.get(m.file)
      const root = reads.root.get(m.file)
      const linked = f.srcImports.size === 0 ? null : peersOf(m.file)
      const cells = [m.suite, m.cls, m.row, m.file, seconds ?? '-', got !== undefined ? 'pool' : 'seed', reading?.passes ?? '-', reading?.marks ?? '-', f.checkCalls, reading?.rc ?? '-', src?.reads ?? 0, src?.searches ?? 0, doc?.reads ?? 0, doc?.searches ?? 0, root?.reads ?? 0, root?.searches ?? 0, f.stills, f.clock, f.sleep, f.srcImports.size, linked?.peers ?? '-', linked?.sole ?? '-', lastChange.get(m.file) ?? '-']
      lines.push(cells.join('\t'))
    })
  }
  const tsv = `${lines.join('\n')}\n`
  if (outPath === null) process.stdout.write(tsv)
  else writeFileSync(outPath, tsv)
  const classes = ['pure', 'cpu', 'exclusive', 'pty', ...[...byClass.keys()].filter(c => !['pure', 'cpu', 'exclusive', 'pty'].includes(c))].filter(c => byClass.has(c)).map(c => `${byClass.get(c)} ${c}`)
  const report = outPath === null ? console.error : console.log
  report(
    `test-inventory: ${suites.length} suites (${classes.join(' · ')}) · ${members.length} members · ${suiteSeconds.pool + suiteSeconds.seed} s by suite (${suiteSeconds.poolSuites} suites ${suiteSeconds.pool} s from the reading, ${suiteSeconds.seedSuites} suites ${suiteSeconds.seed} s from ${SEED}) · ${memberSeconds} s by member${unread > 0 ? ` · ${unread} members have no line in the reading` : ''}${outPath === null ? '' : ` · wrote ${outPath}`}`,
  )
}

main()
