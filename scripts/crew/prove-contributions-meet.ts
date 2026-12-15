#!/usr/bin/env bun
import fc from 'fast-check'
import { mkdirSync, mkdtempSync, realpathSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { relativeKey } from '../../src/platform/host-os/paths.ts'
import { combinedPlan, meetings, sharedFiles } from '../../src/crew/fold/combined.ts'
import type { Reached } from '../../src/crew/fold/contracts.ts'
import type { TxContribution } from '../../src/integrations/ide/ideTransaction.ts'
import { affectedByFiles } from '../../src/tools/lsp/workspace/affected.ts'
import { contributedReach } from '../../src/tools/lsp/workspace/foldDiscovery.ts'
import { removeScratch } from '../lib/removeScratch.ts'

const WHERE = 'meetings and combinedPlan in src/crew/fold/combined.ts decide where contributions meet from the rows contributedReach in src/tools/lsp/workspace/foldDiscovery.ts reads'
let failures = 0
function check(label: string, ok: boolean, detail = ''): void {
  if (!ok) failures++
  console.log(`[${ok ? 'PASS' : 'FAIL'}] ${label}${ok ? '' : ` — ${detail.slice(0, 900)} — ${WHERE}`}`)
}

type World = { members: TxContribution[]; rows: Reached[]; edges: Array<[string, string]> }

function rowsOf(files: readonly string[], edges: ReadonlyArray<readonly [string, string]>, members: readonly TxContribution[]): Reached[] {
  const importers = new Map<string, string[]>()
  for (const [from, to] of edges) importers.set(to, [...(importers.get(to) ?? []), from])
  const chains = new Map<string, (file: string) => string[] | undefined>()
  for (const seed of new Set(members.flatMap(member => member.paths))) {
    const next = new Map<string, string | undefined>([[seed, undefined]])
    const order = [seed]
    for (const file of order) for (const caller of [...(importers.get(file) ?? [])].sort()) {
      if (next.has(caller)) continue
      next.set(caller, file)
      order.push(caller)
    }
    chains.set(seed, file => {
      if (!next.has(file)) return undefined
      const chain = [file]
      for (let hop = next.get(file); hop !== undefined; hop = next.get(hop)) chain.push(hop)
      return chain
    })
  }
  return files.map(file => ({ file, links: members.map(member => member.paths.flatMap(seed => chains.get(seed)!(file) ?? []).length ? member.paths.flatMap(seed => {
    const chain = chains.get(seed)!(file)
    return chain ? [{ chain }] : []
  }) : []) })).filter(row => row.links.some(links => links.length))
}

const world: fc.Arbitrary<World> = fc.integer({ min: 3, max: 10 }).chain(count => {
  const files = Array.from({ length: count }, (_, at) => `f${at}.ts`)
  return fc.record({
    edges: fc.uniqueArray(fc.tuple(fc.constantFrom(...files), fc.constantFrom(...files)).filter(([from, to]) => from !== to), { maxLength: 16, selector: ([from, to]) => `${from}>${to}` }),
    paths: fc.array(fc.uniqueArray(fc.constantFrom(...files), { maxLength: 2 }), { minLength: 2, maxLength: 4 }),
  }).map(({ edges, paths }) => {
    const members = paths.map((set, at) => ({ lane: `lane${at}`, paths: set, checks: [] }))
    return { members, edges, rows: rowsOf(files, edges, members) }
  })
})

function holds(found: ReturnType<typeof meetings>, { members, rows }: World): string | null {
  const byFile = new Map(rows.map(row => [row.file, row]))
  const met = new Map(found.map(meeting => [meeting.file, meeting]))
  if (met.size !== found.length) return 'a file is listed twice'
  for (const [at, meeting] of found.entries()) {
    const row = byFile.get(meeting.file)
    if (!row || meeting.sides.length < 2) return `${meeting.file} has fewer than two contributors`
    for (const side of meeting.sides) if (!row.links[members.findIndex(member => member.lane === side.lane)]!.some(link => link.chain === side.chain)) return `${meeting.file} carries a chain its row does not hold`
    if (meeting.ends.some(end => !members.some(member => member.paths.includes(end)))) return `${meeting.file} names a file nobody changed as changed`
    const before = found[at - 1]
    if (before && (before.distance > meeting.distance || (before.distance === meeting.distance && before.file >= meeting.file))) return 'not ordered by distance, then path'
  }
  for (const file of sharedFiles(members)) if (byFile.has(file) && met.get(file)?.distance !== 0) return `${file} was changed by two contributors and is not a meeting at distance 0`
  const chain = (file: string | undefined, member: number, seed: string): readonly string[] | undefined => file === undefined ? undefined : byFile.get(file)?.links[member]?.find(link => link.chain.at(-1) === seed)?.chain
  const steps = (file: string | undefined, member: number, seed: string): number => chain(file, member, seed)?.length ?? Infinity
  for (const row of rows) {
    const lanes = new Set<string>()
    const ends = new Set<string>()
    let distance = Infinity
    members.forEach((first, i) => members.forEach((second, j) => {
      if (j > i) for (const left of first.paths) for (const right of second.paths) {
        const apart = steps(row.file, i, left) + steps(row.file, j, right)
        if (apart === Infinity || (left === right ? row.file !== left : [chain(row.file, i, left)![1], chain(row.file, j, right)![1]].some(next => steps(next, i, left) + steps(next, j, right) < apart))) continue
        lanes.add(first.lane).add(second.lane)
        ends.add(left).add(right)
        distance = Math.min(distance, apart - 2)
      }
    }))
    const said = met.get(row.file)
    const same = said ? said.distance === distance && [...lanes].sort().join() === said.sides.map(side => side.lane).sort().join() && [...ends].sort().join() === [...said.ends].sort().join() : lanes.size === 0
    if (!same) return `${row.file}: an independent walk finds ${JSON.stringify({ lanes: [...lanes], ends: [...ends], distance })} and the answer is ${JSON.stringify(said ?? null)}`
  }
  for (let i = 0; i < members.length; i++) for (let j = i + 1; j < members.length; j++) {
    const lanes = [members[i]!.lane, members[j]!.lane]
    const listed = (file: string): boolean => lanes.every(lane => met.get(file)?.sides.some(side => side.lane === lane))
    for (const left of members[i]!.paths) for (const right of members[j]!.paths) {
      if (left === right) continue
      const sum = (file: string | undefined): number => steps(file, i, left) + steps(file, j, right)
      const both = rows.filter(row => sum(row.file) !== Infinity)
      const nearest = Math.min(...both.map(row => sum(row.file)))
      for (const row of both) {
        if (sum(row.file) === nearest && !listed(row.file)) return `${row.file} is nearest to ${left} of ${lanes[0]} and ${right} of ${lanes[1]} and is not a meeting`
        let at = row.file
        for (let walked = 0; !listed(at); walked++) {
          const below = [left, right].map((seed, side) => byFile.get(at)!.links[side ? j : i]!.find(link => link.chain.at(-1) === seed)!.chain[1]).find(next => sum(next) < sum(at))
          if (below === undefined || walked > rows.length) return `${row.file} reaches ${left} and ${right} and leads down to no meeting`
          at = below
        }
      }
    }
  }
  return null
}

const key = (found: ReturnType<typeof meetings>): string => JSON.stringify(found.map(meeting => [meeting.file, meeting.distance, meeting.sides.map(side => side.lane).sort(), [...meeting.ends].sort()]))

function modelled(): void {
  const seen = { worlds: 0, meetings: 0, third: 0, linked: 0, shared: 0 }
  const run = fc.check(fc.property(world, fc.infiniteStream(fc.nat()), (given, shuffle) => {
    const found = meetings(given.members, given.rows)
    const broken = holds(found, given)
    if (broken) throw new Error(broken)
    seen.worlds++
    seen.meetings += found.length
    for (const meeting of found) {
      if (meeting.distance === 0) seen.shared++
      else if (meeting.sides.some(side => side.chain.length === 1)) seen.linked++
      else seen.third++
    }
    const order = given.members.map((_, at) => at).sort((a, b) => (shuffle.next().value % 7) - 3 || a - b)
    const moved = meetings(order.map(at => given.members[at]!), [...given.rows].reverse().map(row => ({ file: row.file, links: order.map(at => [...row.links[at]!].reverse()) })))
    if (key(moved) !== key(found)) throw new Error(`another member, row and link order gives ${key(moved)} for ${key(found)}`)
    const alone = meetings([...given.members, { lane: 'idle', paths: [], checks: [] }], given.rows.map(row => ({ file: row.file, links: [...row.links, []] })))
    if (key(alone) !== key(found)) throw new Error('a contributor that changed nothing changed the answer')
    if (meetings(given.members.slice(0, 1), given.rows.map(row => ({ file: row.file, links: row.links.slice(0, 1) }))).length) throw new Error('one contributor met itself')
  }), { numRuns: 1500, seed: 148 })
  check(`${seen.worlds} import graphs of up to 10 files and 4 contributors: the meetings are those of an independent walk, the file nearest to each pair of their changed files is one, every other file that reaches both leads down to one, and member, row and link order change nothing`, !run.failed, run.failed ? `${String(run.errorInstance)} ${JSON.stringify(run.counterexample?.[0])}` : '')
  check('the graphs held all three kinds of meeting', seen.shared > 50 && seen.linked > 50 && seen.third > 50, JSON.stringify(seen))
  console.log(`  ${seen.meetings} meetings: ${seen.shared} same file, ${seen.linked} a changed file importing another contributor's, ${seen.third} a third file`)
}

function named(): void {
  const members = [{ lane: 'left', paths: ['api/price.ts'], checks: [] }, { lane: 'right', paths: ['cart/basket.ts'], checks: [] }]
  const rows: Reached[] = [
    { file: 'cart/basket.ts', links: [[{ chain: ['cart/basket.ts'], named: 'api' }], [{ chain: ['cart/basket.ts'] }]] },
    { file: 'cart/page.ts', links: [[{ chain: ['cart/page.ts', 'cart/basket.ts'], named: 'api' }], [{ chain: ['cart/page.ts', 'cart/basket.ts'] }]] },
  ]
  const found = meetings(members, rows)
  check('a changed file that imports the other package by name is the meeting, and a file above it is not', found.length === 1 && found[0]!.file === 'cart/basket.ts' && found[0]!.distance === 1 && found[0]!.sides[0]!.named === 'api' && found[0]!.ends.join() === 'cart/basket.ts', JSON.stringify(found))
  const pair = [{ lane: 'left', paths: ['price.ts', 'tax.ts'], checks: [] }, { lane: 'right', paths: ['tax.ts'], checks: [] }]
  const joined = meetings(pair, [
    { file: 'tax.ts', links: [[{ chain: ['tax.ts'] }], [{ chain: ['tax.ts'] }]] },
    { file: 'total.ts', links: [[{ chain: ['total.ts', 'price.ts'] }, { chain: ['total.ts', 'tax.ts'] }], [{ chain: ['total.ts', 'tax.ts'] }]] },
    { file: 'above.ts', links: [[{ chain: ['above.ts', 'tax.ts'] }], [{ chain: ['above.ts', 'tax.ts'] }]] },
  ])
  check('beside a path both changed, a file that joins one contributor\'s other file to it is a meeting too; a file only above the shared path is not', joined.map(meeting => `${meeting.file}@${meeting.distance}`).join() === 'tax.ts@0,total.ts@2' && joined[1]!.ends.sort().join() === 'price.ts,tax.ts', JSON.stringify(joined))
}

async function planned(): Promise<void> {
  const price = { tool: 'Bash', dir: '', command: 'node --test price.test.cjs' }
  const tax = { tool: 'Bash', dir: '', command: 'node --test tax.test.cjs' }
  const left = { lane: 'left', paths: ['price.cjs'], checks: [price] }
  const right = { lane: 'right', paths: ['tax.cjs', 'total.test.cjs'], checks: [tax, price] }
  const third: Reached[] = [{ file: 'total.cjs', links: [[{ chain: ['total.cjs', 'price.cjs'] }], [{ chain: ['total.cjs', 'tax.cjs'] }]] }]
  const asked: string[] = []
  const world = (rows: Reached[], tests: Array<{ dir: string; path: string; framework?: string; between?: number }>, limits: string[] = []) => ({
    root: '/w',
    reach: async (_root: string, sets: readonly (readonly string[])[]) => {
      asked.push(`reach ${JSON.stringify(sets)}`)
      return { files: rows, limits }
    },
    tests: async (_root: string, related: readonly string[], paired: readonly string[]) => {
      asked.push(`tests ${JSON.stringify([related, paired])}`)
      return tests
    },
  })
  const apart = await combinedPlan([left, right], undefined, world([], []))
  check('contributions that meet nowhere ask for the reach once and never for tests; the plan is their recorded checks, each once, in order', asked.join() === 'reach [["price.cjs"],["tax.cjs","total.test.cjs"]]' && JSON.stringify(apart) === JSON.stringify({ checks: [price, tax], files: [], notes: [] }), JSON.stringify({ asked, apart }))
  asked.length = 0
  const met = await combinedPlan([left, right], undefined, world(third, [{ dir: '', path: 'total.test.cjs', framework: 'node-test' }]))
  check('a third file that imports both is handed to the existing selection with the test a contributor changed beside it', asked[1] === 'tests [["total.cjs"],["total.test.cjs"]]' && met.checks.length === 3 && met.checks[2]!.command === 'Test {"op":"run","framework":"node-test","path":"total.test.cjs"}', JSON.stringify({ asked, met }))
  check('the plan names the meeting and the files to take', met.notes.join() === 'Contributions meet in total.cjs, which imports price.cjs (left) and tax.cjs (right).' && met.files.join() === 'total.cjs,price.cjs,tax.cjs', JSON.stringify(met))
  const bare = await combinedPlan([left, right], undefined, world(third, [], ['2 source files could not be read']))
  check('a meeting no test imports and an unread file are said in words and add no check', bare.checks.length === 2 && bare.notes.length === 3 && bare.notes[1] === 'No test was found that imports total.cjs, directly or through other files.' && bare.notes[2] === 'Imports were not read in full: 2 source files could not be read.', JSON.stringify(bare))
  const capped = await combinedPlan([left, right], undefined, world([], [], ['one', 'two', 'three', 'four', 'five']))
  check('of five limits three are listed and the other two are counted', capped.checks.length === 2 && capped.notes.join('|') === 'Imports were not read in full: one.|Imports were not read in full: two.|Imports were not read in full: three.|2 more limits of that read are not listed.', JSON.stringify(capped))
  asked.length = 0
  const fixed = await combinedPlan([left, right], 'node --test', world(third, []))
  const single = await combinedPlan([left, { ...right, paths: [] }], undefined, world(third, []))
  check('a configured command and a lone contributor ask for nothing', !asked.length && fixed.checks.length === 1 && fixed.checks[0]!.command === 'node --test' && !fixed.notes.length && single.checks.length === 2 && !single.files.length, JSON.stringify({ asked, fixed, single }))
  const both = { lane: 'right', paths: ['price.cjs', 'tax.cjs'], checks: [tax] }
  asked.length = 0
  const same = await combinedPlan([left, both], undefined, world([{ file: 'price.cjs', links: [[{ chain: ['price.cjs'] }], [{ chain: ['price.cjs'] }]] }, { file: 'above.cjs', links: [[{ chain: ['above.cjs', 'price.cjs'] }], [{ chain: ['above.cjs', 'price.cjs'] }]] }], []))
  check('a path two contributors changed stays first and is not worded as a meeting, nor is a file above it', asked[1] === 'tests [["price.cjs"],[]]' && !same.notes.length && same.files.join() === 'price.cjs', JSON.stringify({ asked, same }))
  const nested = join('src', 'cart.cjs')
  const nestedTest = join('src', 'cart.test.cjs')
  asked.length = 0
  const shared = await combinedPlan([{ ...left, paths: [nested] }, { ...right, paths: ['src/cart.cjs', nestedTest] }], undefined, world([{ file: 'src/cart.cjs', links: [[{ chain: ['src/cart.cjs'] }], [{ chain: ['src/cart.cjs'] }]] }], []))
  check('native and slash paths share one key with the import chain and find the paired test once', asked[1] === 'tests [["src/cart.cjs"],["src/cart.test.cjs"]]' && shared.files.join() === 'src/cart.cjs' && !shared.notes.length, JSON.stringify({ asked, shared }))
  check('repeating a path in one contribution does not make it shared', !sharedFiles([{ ...left, paths: [nested, 'src/cart.cjs'] }]).length, nested)
  const many: Reached[] = Array.from({ length: 11 }, (_, at) => ({ file: `use${String(at).padStart(2, '0')}.cjs`, links: [[{ chain: [`use${String(at).padStart(2, '0')}.cjs`, 'price.cjs'] }], [{ chain: [`use${String(at).padStart(2, '0')}.cjs`, ...(at < 2 ? ['mid.cjs'] : []), 'tax.cjs'] }]] }))
  asked.length = 0
  const wide = await combinedPlan([left, right], undefined, world(many, [{ dir: '', path: 'use02.test.cjs' }]))
  const fed = (JSON.parse(asked[1]!.slice(6)) as [string[], string[]])[0]
  const spread = [{ dir: '', path: 'near.test.cjs' }, ...Array.from({ length: 10 }, (_, at) => ({ dir: '', path: `far${at}.test.cjs`, between: 10 - at }))]
  const nearest = await combinedPlan([left, right], undefined, world(third, spread))
  check('tests that reach only through other files are added nearest first up to eight, and the plan says how many were left', nearest.checks.slice(2).map(row => /"path":"([^"]+)"/.exec(row.command)?.[1]).join() === 'near.test.cjs,far2.test.cjs,far3.test.cjs,far4.test.cjs,far5.test.cjs,far6.test.cjs,far7.test.cjs,far8.test.cjs,far9.test.cjs' && nearest.notes.at(-1) === '2 more tests reach these files through other files; the 8 nearest were added.', JSON.stringify(nearest))
  const one = await combinedPlan([left, right], undefined, world(third, spread.slice(0, 10)))
  check('one test left out is said in the singular, and eight or fewer say nothing', one.notes.at(-1) === '1 more test reaches these files through other files; the 8 nearest were added.' && (await combinedPlan([left, right], undefined, world(third, spread.slice(0, 9)))).notes.length === 1, JSON.stringify(one.notes))
  check('of eleven third files the eight nearest select tests and the other three are counted', fed.length === 8 && fed.join() === many.slice(2, 10).map(row => row.file).join() && wide.notes.at(-1) === '3 more files import files of two contributors; the 8 nearest selected tests.', JSON.stringify({ fed, notes: wide.notes.slice(-2) }))
  const turned = await combinedPlan([right, left], undefined, world(third.map(row => ({ file: row.file, links: [...row.links].reverse() })), [{ dir: '', path: 'total.test.cjs', framework: 'node-test' }]))
  check('the lane that lands second sees the same meeting and the same checks whichever it is', [...turned.files].sort().join() === [...met.files].sort().join() && turned.checks.map(row => row.command).sort().join() === met.checks.map(row => row.command).sort().join(), JSON.stringify(turned))
}

function workspace(files: Record<string, string>): string {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'meet-')))
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, name)), { recursive: true })
    writeFileSync(join(root, name), text)
  }
  return root
}

async function read(root: string, sets: string[][], refuse: readonly string[] = []): Promise<{ met: ReturnType<typeof meetings>; limits: string[]; sources: string[] }> {
  const seen = new Set<string>()
  const scope = {
    allow: (file: string): boolean => {
      if (/\.(?:cjs|mjs|ts|py)$/.test(file) && statSync(file, { throwIfNoEntry: false })?.isFile()) seen.add(relativeKey(root, file))
      return !refuse.includes(relativeKey(root, file))
    },
    signal: new AbortController().signal,
  }
  const reach = await contributedReach(root, sets, scope)
  const members = sets.map((paths, at) => ({ lane: ['left', 'right', 'third'][at]!, paths, checks: [] }))
  return { met: meetings(members, reach.files), limits: reach.limits, sources: [...seen].sort() }
}

const told = (met: ReturnType<typeof meetings>): string => met.map(meeting => `${meeting.file}@${meeting.distance}:${meeting.sides.map(side => `${side.lane}=${side.chain.join('>')}${side.named ? `~${side.named}` : ''}`).join('|')}`).join(' ')

async function reached(): Promise<void> {
  const roots: string[] = []
  const make = (files: Record<string, string>): string => {
    roots.push(workspace(files))
    return roots.at(-1)!
  }
  try {
    const shop = make({
      'package.json': '{"name":"shop","scripts":{"test":"node --test"}}',
      'price.cjs': 'exports.price = 500\n',
      'tax.cjs': 'exports.tax = amount => amount\n',
      'total.cjs': "const { price } = require('./price.cjs')\nconst { tax } = require('./tax.cjs')\nexports.total = () => tax(price)\n",
      'total.test.cjs': "require('./total.cjs')\n",
      'app.cjs': "require('./total.cjs')\n",
      'words.cjs': "exports.said = 'see ./price.cjs and ./tax.cjs'\n",
      'basket.cjs': "exports.price = require('./price.cjs').price\n",
    })
    const third = await read(shop, [['price.cjs'], ['tax.cjs']])
    check('two files nobody shares meet in the one file that imports both, not in the file above it nor in one that only names them', told(third.met) === 'total.cjs@2:left=total.cjs>price.cjs|right=total.cjs>tax.cjs' && !third.limits.length, `${told(third.met)} ${third.limits}`)
    const linked = await read(shop, [['price.cjs'], ['basket.cjs']])
    check('a changed file that imports the other contributor\'s file is the meeting', told(linked.met) === 'basket.cjs@1:left=basket.cjs>price.cjs|right=basket.cjs', told(linked.met))
    const loop = make({ 'package.json': '{"name":"loop"}', 'a.mjs': "import './b.mjs'\n", 'b.mjs': "import './a.mjs'\n" })
    check('two changed files that import each other both meet', told((await read(loop, [['a.mjs'], ['b.mjs']])).met) === 'a.mjs@1:left=a.mjs|right=a.mjs>b.mjs b.mjs@1:left=b.mjs>a.mjs|right=b.mjs', told((await read(loop, [['a.mjs'], ['b.mjs']])).met))
    const barrel = make({
      'package.json': '{"name":"shop"}',
      'tsconfig.json': '{}',
      'src/pricing/price.ts': 'export const price = 5\n',
      'src/pricing/index.ts': "export { price } from './price.js'\n",
      'src/tax.ts': 'export const tax = 1\n',
      'src/checkout.ts': "import { price } from './pricing/index.js'\nimport { tax } from './tax.js'\nexport const total = price * tax\n",
      'src/app.ts': "import { total } from './checkout.js'\nexport default total\n",
      'src/kinds.ts': "import type { price } from './pricing/price.js'\nimport { tax } from './tax.js'\nexport type Kind = typeof price | typeof tax\n",
    })
    check('a chain through one re-exporting file is followed, and a type-only import is not an import', told((await read(barrel, [['src/pricing/price.ts'], ['src/tax.ts']])).met) === 'src/checkout.ts@3:left=src/checkout.ts>src/pricing/index.ts>src/pricing/price.ts|right=src/checkout.ts>src/tax.ts', told((await read(barrel, [['src/pricing/price.ts'], ['src/tax.ts']])).met))
    const filler = Object.fromEntries(Array.from({ length: 120 }, (_, at) => [`packages/${at % 2 ? 'web' : 'api'}/filler/part${at}.cjs`, `exports.part = ${at}\n`]))
    const mono = make({
      'package.json': '{"name":"root","private":true,"workspaces":["packages/*"]}',
      'packages/api/package.json': '{"name":"@shop/api","main":"index.cjs"}',
      'packages/api/index.cjs': "module.exports = require('./price.cjs')\n",
      'packages/api/price.cjs': 'exports.price = 5\n',
      'packages/built/package.json': '{"name":"@shop/built","main":"dist/main.js"}',
      'packages/built/rate.cjs': 'exports.rate = 2\n',
      'packages/cart/package.json': '{"name":"cart","dependencies":{"@shop/api":"workspace:*","@shop/built":"workspace:*"}}',
      'packages/cart/basket.cjs': "const { price } = require('@shop/api')\nexports.total = count => count * price\n",
      'packages/cart/rated.cjs': "exports.rate = require('@shop/built').rate\n",
      'packages/web/package.json': '{"name":"web"}',
      'packages/web/logo.cjs': 'exports.logo = 1\n',
      'packages/web/page.cjs': "require('./logo.cjs')\n",
      ...filler,
    })
    const consumer = await read(mono, [['packages/api/price.cjs'], ['packages/cart/basket.cjs']])
    check('a consumer package that imports the producer by its package name meets it through the entry file', told(consumer.met) === 'packages/cart/basket.cjs@2:left=packages/cart/basket.cjs>packages/api/index.cjs>packages/api/price.cjs|right=packages/cart/basket.cjs', told(consumer.met))
    const entry = await read(mono, [['packages/built/rate.cjs'], ['packages/cart/rated.cjs']])
    check('a package whose entry file is not in the tree is met by name, and the words say so', told(entry.met) === 'packages/cart/rated.cjs@1:left=packages/cart/rated.cjs~@shop/built|right=packages/cart/rated.cjs', told(entry.met))
    const strangers = await read(mono, [['packages/api/price.cjs'], ['packages/web/logo.cjs']])
    check('two contributors in packages nothing depends on together: no meeting, and of 127 source files only the two changed ones are read', !strangers.met.length && !strangers.limits.length && strangers.sources.join() === 'packages/api/price.cjs,packages/web/logo.cjs', JSON.stringify(strangers))
    const cousins = await read(mono, [['packages/api/price.cjs'], ['packages/api/filler/part0.cjs']])
    check('two contributors in one package with nothing importing both: no meeting, after one read of its 62 files and the 2 of its consumer, and none of the other 63', !cousins.met.length && cousins.sources.length === 64 && cousins.sources.every(file => /^packages\/(?:api|cart)\//.test(file)), `${cousins.sources.length} ${told(cousins.met)}`)
    const python = make({
      'pyproject.toml': '[project]\nname = "shop"\n',
      'shop/__init__.py': '',
      'shop/price.py': 'PRICE = 5\n',
      'shop/tax.py': 'RATE = 1\n',
      'shop/total.py': 'from shop.price import PRICE\nfrom . import tax\n',
      'shop/other.py': 'import shop.price\n',
    })
    check('Python modules meet in the module that imports both', told((await read(python, [['shop/price.py'], ['shop/tax.py']])).met) === 'shop/total.py@2:left=shop/total.py>shop/price.py|right=shop/total.py>shop/tax.py', told((await read(python, [['shop/price.py'], ['shop/tax.py']])).met))
    const hidden = await read(shop, [['price.cjs'], ['tax.cjs']], ['total.cjs'])
    check('a file that may not be read is counted in the limits and nothing is claimed about it', !hidden.met.length && hidden.limits.join() === '1 source file could not be read', JSON.stringify(hidden))
    const texts = await read(shop, [['price.cjs', 'notes.md'], ['notes.md', 'tax.cjs']])
    check('a path that is not source is left to the same-file rule', told(texts.met) === told(third.met), told(texts.met))
    const beside = await read(shop, [['rate/rate.go'], ['price.cjs']])
    check('a changed Go file beside a changed script: nothing is read, and the limits say what was not looked for', !beside.met.length && !beside.sources.length && beside.limits.join() === 'only JavaScript, TypeScript and Python imports are followed; what imports rate/rate.go was not looked for', JSON.stringify(beside))
    const mixed = await read(shop, [['price.cjs', 'rate/rate.go'], ['tax.cjs', 'core/lib.rs']])
    check('beside files in other languages the scripts still meet, and each such file is named', told(mixed.met) === told(third.met) && mixed.limits.join() === 'only JavaScript, TypeScript and Python imports are followed; what imports core/lib.rs, rate/rate.go was not looked for', JSON.stringify(mixed))
    const quiet = await read(shop, [['rate/rate.go', 'go.mod', 'notes.md'], ['rate/rate.go', 'Cargo.toml', 'package.json']])
    check('the same Go file, manifests and a text file between two contributors read nothing and say nothing', !quiet.met.length && !quiet.limits.length && !quiet.sources.length, JSON.stringify(quiet))
    const gone = await read(shop, [['price.cjs', 'removed.cjs'], ['tax.cjs']])
    check('a contributed path that is no longer there changes nothing and is not called unread', told(gone.met) === told(third.met) && !gone.limits.length, JSON.stringify(gone))
    const twice = await read(shop, [['price.cjs'], ['price.cjs']])
    check('two contributors with only the same file between them read nothing: that is the same-file rule', !twice.met.length && !twice.sources.length, JSON.stringify(twice))
    const three = await read(shop, [['price.cjs'], ['tax.cjs'], ['basket.cjs']])
    check('three contributors: each meeting names only the lanes present at it', told(three.met) === 'basket.cjs@1:left=basket.cjs>price.cjs|third=basket.cjs total.cjs@2:left=total.cjs>price.cjs|right=total.cjs>tax.cjs', told(three.met))
  } finally {
    for (const root of roots) removeScratch(root)
  }
}

async function selected(): Promise<void> {
  const root = workspace({
    'package.json': '{"name":"shop","scripts":{"test":"node --test"}}',
    'price.cjs': 'exports.price = 500\n',
    'tax.cjs': 'exports.tax = amount => amount\n',
    'total.cjs': "const { price } = require('./price.cjs')\nconst { tax } = require('./tax.cjs')\nexports.total = () => tax(price)\n",
    'checkout.cjs': "exports.pay = () => require('./total.cjs').total()\n",
    'till.cjs': "exports.ring = () => require('./checkout.cjs').pay()\n",
    'till.test.cjs': "require('./till.cjs')\n",
    'logo.cjs': "exports.logo = 'round'\n",
    'logo.test.cjs': "require('./logo.cjs')\n",
    'words.test.cjs': 'const text = "require(\'./total.cjs\')"\n',
    'named.test.cjs': "require('shop')\n",
    'total.test.cjs': 'exports.nothing = 1\n',
    'orphan.cjs': "exports.lost = require('./total.cjs').total\n",
  })
  try {
    const seen: string[] = []
    const scope = (refuse: readonly string[] = []) => ({
      allow: (file: string): boolean => {
        seen.push(relativeKey(root, file))
        return !refuse.includes(relativeKey(root, file))
      },
      signal: new AbortController().signal,
    })
    const fold = await affectedByFiles(root, ['total.cjs'], scope(), [])
    check('a fold selects the test three files away from the shared file, and none of: an unrelated test, a test that holds the import in a string, a test that names only the package, a same-name test that imports nothing', JSON.stringify(fold.selections) === JSON.stringify([{ dir: '', path: 'till.test.cjs', framework: 'node-test', between: 2 }]), JSON.stringify(fold.selections))
    check('to find it the fold reads what the tests import and never the file no test reaches', ['till.cjs', 'checkout.cjs', 'total.cjs'].every(file => seen.includes(file)) && !seen.includes('orphan.cjs'), seen.join())
    const members = [{ lane: 'left', paths: ['price.cjs'], checks: [] }, { lane: 'right', paths: ['tax.cjs'], checks: [] }]
    const plan = await combinedPlan(members, undefined, { root, reach: (dir, sets) => contributedReach(dir, sets, scope()), tests: async (dir, related, paired) => (await affectedByFiles(dir, related, scope(), paired)).selections })
    check('two contributions that meet in total.cjs get that far test as their one added check, with the meeting named', plan.checks.map(row => row.command).join() === 'Test {"op":"run","framework":"node-test","path":"till.test.cjs"}' && plan.notes.join() === 'Contributions meet in total.cjs, which imports price.cjs (left) and tax.cjs (right).' && plan.files.join() === 'total.cjs,price.cjs,tax.cjs', JSON.stringify(plan))
    const cut = await combinedPlan(members, undefined, { root, reach: (dir, sets) => contributedReach(dir, sets, scope()), tests: async (dir, related, paired) => (await affectedByFiles(dir, related, scope(['checkout.cjs']), paired)).selections })
    check('a chain through a file that may not be read selects nothing, and the plan says no test was found', !cut.checks.length && cut.notes.at(-1) === 'No test was found that imports total.cjs, directly or through other files.', JSON.stringify(cut))
  } finally {
    removeScratch(root)
  }
  const hub = workspace({
    'package.json': '{"name":"hub","scripts":{"test":"node --test"}}',
    'hub.cjs': 'exports.value = 1\n',
    'm1.cjs': "module.exports = require('./hub.cjs')\n",
    'm2.cjs': "module.exports = require('./m1.cjs')\n",
    'm3.cjs': "module.exports = require('./m2.cjs')\n",
    'd1.test.cjs': "require('./hub.cjs')\n",
    'd2.test.cjs': "require('./hub.cjs')\n",
    ...Object.fromEntries([1, 2, 3, 4].map(at => [`c0${at}.test.cjs`, "require('./m1.cjs')\n"])),
    ...Object.fromEntries([1, 2, 3, 4].map(at => [`b0${at}.test.cjs`, "require('./m2.cjs')\n"])),
    ...Object.fromEntries([1, 2, 3].map(at => [`a0${at}.test.cjs`, "require('./m3.cjs')\n"])),
  })
  try {
    const both = [{ lane: 'left', paths: ['hub.cjs'], checks: [] }, { lane: 'right', paths: ['hub.cjs'], checks: [] }]
    const plan = await combinedPlan(both, undefined, { root: hub, reach: async () => ({ files: [], limits: [] }), tests: async (dir, related, paired) => (await affectedByFiles(dir, related, {}, paired)).selections })
    const ran = plan.checks.map(row => /"path":"([^"]+)"/.exec(row.command)?.[1]).join()
    check('of eleven tests that reach a file only through other files the eight nearest are added beside the two that import it, and the three farthest are counted', ran === 'b01.test.cjs,b02.test.cjs,b03.test.cjs,b04.test.cjs,c01.test.cjs,c02.test.cjs,c03.test.cjs,c04.test.cjs,d1.test.cjs,d2.test.cjs' && plan.notes.join() === '3 more tests reach these files through other files; the 8 nearest were added.', JSON.stringify({ ran, notes: plan.notes }))
  } finally {
    removeScratch(hub)
  }
}
modelled()
named()
await planned()
await reached()
await selected()
console.log(`contributions meet: ${failures} failed`)
process.exit(failures ? 1 : 0)
