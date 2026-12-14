#!/usr/bin/env bun
import { existsSync, mkdirSync, readFileSync, realpathSync, statSync, utimesSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { builtWorld, withFixtureRunner } from '../lib/builtProduct.ts'
import { handoffTurn, type ScriptedTurn } from '../lib/fixtureApi.ts'
import { toolVerdicts, type ToolVerdict } from '../lib/toolVerdicts.ts'

const distAt = process.argv.indexOf('--dist')
if (distAt !== -1) process.env.MERCURY_PROOF_DIST = resolve(process.argv[distAt + 1] ?? '')

const world = builtWorld()
const cwd = realpathSync(world.cwd)
const settings = { cwd, world, argv: ['--sovereign'] }
const file = (name: string, text: string) => {
  const path = join(cwd, name)
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, text)
  return path
}
const disk = (path: string) => readFileSync(path, 'utf8')
const load = { name: 'ToolSearch', input: { query: 'select:ChangeSet' } }
const shown = (folder: string, more: Record<string, unknown> = {}) => ({ name: 'Grep', input: { pattern: 'oldTotal', path: join(cwd, folder), output_mode: 'content', ...more } })
const rename = { old_string: 'oldTotal', new_string: 'total', replace_all: true }
const bare = (file_path: string, edits: unknown[] = [rename]) => ({ file_path, edits })
const change = (changes: unknown[], op = 'apply') => ({ name: 'ChangeSet', input: { op, changes } })
const anchorOf = (read: ToolVerdict | undefined) => /\(anchor: ([^)]*)\)/.exec(read?.said ?? '')?.[1] ?? ''
const landed = (answer: ToolVerdict | undefined) => !!answer?.said.includes('verified by reread')
const refusedAs = (answer: ToolVerdict | undefined, code: string) => !!answer?.said.startsWith(`ChangeSet refused (${code})`) && answer.said.includes('Nothing was written')
let failures = 0
function check(label: string, ok: boolean, detail = ''): void {
  if (!ok) failures++
  console.log(`[${ok ? 'PASS' : 'FAIL'}] ${label}${ok ? '' : ` — ${detail.slice(0, 900)}`}`)
}
const settingsPath = join(world.env.MERCURY_CONFIG_DIR!, 'settings.json')
async function withSearchHook<T>(run: string, drive: () => Promise<T>): Promise<T> {
  const earlier = existsSync(settingsPath) ? readFileSync(settingsPath, 'utf8') : '{}'
  writeFileSync(settingsPath, JSON.stringify({ ...JSON.parse(earlier), events: { hooks: { 'tool.after': [{ name: 'a search ended', match: 'Grep', run, timeout: 60 }] } } }))
  try {
    return await drive()
  } finally {
    writeFileSync(settingsPath, earlier)
  }
}
async function appears(path: string): Promise<void> {
  for (let waited = 0; !existsSync(path) && waited < 60_000; waited += 25) await new Promise(resolve => setTimeout(resolve, 25))
}
function saidOf(api: { messageRequests(): Array<{ body: unknown }> }): Map<string, string> {
  const said = new Map<string, string>()
  for (const request of api.messageRequests()) {
    for (const message of (request.body as { messages?: Array<{ content?: unknown }> } | null)?.messages ?? []) {
      if (!Array.isArray(message.content)) continue
      for (const block of message.content as Array<{ type?: string; tool_use_id?: string; content?: unknown }>) {
        if (block.type === 'tool_result' && block.tool_use_id !== undefined) said.set(block.tool_use_id, typeof block.content === 'string' ? block.content : JSON.stringify(block.content))
      }
    }
  }
  return said
}

{
  const declared = [
    'export function oldTotal(lines: Line[]): number {',
    '  let sum = 0',
    '  for (const line of lines) sum += line.amount',
    '  return sum',
    '}',
    '',
    'export const twice = (lines: Line[]): number => oldTotal(lines) * 2',
    '',
  ].join('\n')
  const used = "import { oldTotal } from './a'\n\nexport const delta = (before: Line[], after: Line[]): number => oldTotal(after) - oldTotal(before)\n"
  const partly = "import { oldTotal } from './a'\n\nexport const none = oldTotal([])\nexport const unit = 1\nexport const pair = 2\n"
  const a = file('one/a.ts', declared)
  const b = file('one/b.ts', used)
  const c = file('one/c.ts', partly)
  const typed = { old_string: 'Line[]): number {', new_string: 'Line[]): Cents {' }
  let afterSet = ''
  const [, [set], [again, whole]] = await toolVerdicts([
    { calls: [load, shown('one')] },
    { calls: [change([bare(a, [rename, typed]), bare(b), bare(c)])] },
    { calls: () => {
      afterSet = disk(a)
      return [
        { name: 'Edit', input: { file_path: a, old_string: 'Line[]): Cents {', new_string: 'Line[]): number {' } },
        { name: 'Write', input: { file_path: c, content: 'replaced\n' } },
      ]
    } },
  ], settings)
  const renamed = (text: string) => text.replaceAll('oldTotal', 'total')
  check('a set of exact-string edits lands on the lines a search showed, with no Read and no anchor', landed(set) && disk(b) === renamed(used) && disk(c) === renamed(partly), set?.said)
  check('several matches in a file, two on one line, and a second edit on a shown line all land', landed(set) && disk(b).includes('total(after) - total(before)') && afterSet === renamed(declared).replace(typed.old_string, typed.new_string), `${set?.said} ${afterSet}`)
  check('the lines the set wrote count as read for the next edit', !!again && !again.refused && !again.said.includes('did not count as read') && disk(a) === renamed(declared), again?.said)
  check('the rest of such a file does not: a whole-file Write is refused', !!whole?.refused && disk(c) === renamed(partly), whole?.said)
  check('a member that gave no anchor is answered with none', landed(set) && !set!.said.includes('(anchor:'), set?.said)
}

{
  const pads = Array.from({ length: 6 }, (_, i) => `export const pad${i + 1} = ${i + 1}`)
  const twoMatches = ['export const head = 0', 'export const first = oldTotal([])', ...pads, 'export const last = oldTotal([])', ''].join('\n')
  const one = 'export const only = oldTotal([])\n'
  const kept = "export const vault = oldTotal('ZETA-9431')\n"
  const wide = `export const wide = '${'x'.repeat(600)}' + oldTotal([])\nexport const tail = 1\n`
  const d = file('two/cut/d.ts', twoMatches)
  const e = file('two/shown/e.ts', one)
  const secret = file('two/hidden/secret.ts', kept)
  const long = file('two/wide/long.ts', wide)
  let afterRefusals = ''
  const [, [unseen, never, clipped, absent, hunks, move, drop], , [cured]] = await toolVerdicts([
    { calls: [load, shown('two/cut', { head_limit: 1 }), shown('two/shown'), shown('two/wide')] },
    { calls: [
      change([bare(e), bare(d)]),
      change([bare(e), bare(secret)]),
      change([bare(e), bare(long)]),
      change([bare(e, [{ old_string: 'absentName', new_string: 'x' }])]),
      change([{ file_path: d, hunks: [{ lines: '2', replace: 'export const first = total([])' }] }]),
      change([{ file_path: d, op: 'move', new_path: `${d}.moved`, edits: [rename] }]),
      change([{ file_path: d, op: 'delete' }]),
    ] },
    { calls: () => {
      afterRefusals = disk(e) + disk(d)
      return [{ name: 'Read', input: { file_path: d, offset: 9, limit: 1 } }]
    } },
    { calls: [change([bare(e), bare(d)])] },
  ], settings)
  const untouched = afterRefusals === one + twoMatches && disk(secret) === kept && disk(long) === wide && !existsSync(`${d}.moved`)
  check('a match the search did not show refuses the whole set and names the Read that covers it', refusedAs(unseen, 'not-read') && !!unseen?.said.includes('Read(offset: 9, limit: 1)'), unseen?.said)
  check('a file never shown refuses the set and tells nothing of it', refusedAs(never, 'not-read') && never!.said.includes('No lines of') && !never!.said.includes('ZETA-9431'), never?.said)
  check('a line the search clipped stays refused until it is read whole', refusedAs(clipped, 'not-read') && !!clipped?.said.includes('was clipped') && !!clipped?.said.includes('lossless: true'), clipped?.said)
  check('an edit that matches nothing is refused', !!absent?.said.startsWith('ChangeSet refused') && !!absent?.said.includes('was not found') && absent.said.includes('Nothing was written'), absent?.said)
  check('hunks keep their anchor', refusedAs(hunks, 'schema') && !!hunks?.said.includes('expected_anchor'), hunks?.said)
  check('a move and a deletion keep their full-file anchor', refusedAs(move, 'schema') && refusedAs(drop, 'schema') && [move, drop].every(answer => answer!.said.includes('full-file anchor')), `${move?.said} ${drop?.said}`)
  check('every refused set wrote nothing, the covered member included', untouched, `${afterRefusals} ${existsSync(`${d}.moved`)}`)
  check('the Read a refusal names is enough for the same set', landed(cured) && disk(e) === one.replace('oldTotal', 'total') && disk(d) === twoMatches.replaceAll('oldTotal', 'total'), `${cured?.said} ${disk(d)}`)
}

{
  const body = (name: string, rate: number) => `export const ${name} = oldTotal([])\nexport const rate = ${rate}\n`
  const f = file('three/f.ts', body('f', 1))
  const g = file('three/g.ts', body('g', 1))
  const h = file('three/h.ts', body('h', 1))
  const k = file('three/k.txt', 'first\nsecond\n')
  let beforeStale = ''
  let beforeApply = ''
  const [, [stale], , [preview], [drifted], seen, [mixed]] = await toolVerdicts([
    { calls: [load, shown('three')] },
    { calls: () => {
      const was = statSync(g)
      writeFileSync(g, body('g', 2))
      utimesSync(g, was.atime, was.mtime)
      return [change([bare(f), bare(g)])]
    } },
    { calls: () => {
      beforeStale = disk(f) + disk(g)
      return [shown('three')]
    } },
    { calls: [change([bare(f), bare(g), bare(h)], 'preview')] },
    { calls: rounds => {
      beforeApply = disk(f) + disk(g)
      writeFileSync(h, body('h', 3))
      return [{ name: 'ChangeSet', input: { op: 'apply', plan_id: /cs-[a-f0-9]+/.exec(rounds[3]![0]!.said)?.[0] ?? 'missing' } }]
    } },
    { calls: [shown('three'), { name: 'Read', input: { file_path: k } }] },
    { calls: rounds => [change([bare(f), bare(g), bare(h), { file_path: k, expected_anchor: anchorOf(rounds[5]![1]), hunks: [{ lines: '1', replace: 'FIRST' }] }])] },
  ], settings)
  const original = body('f', 1) + body('g', 2)
  const done = (name: string, rate: number) => body(name, rate).replace('oldTotal', 'total')
  check('a file that changed after its lines were shown refuses the whole set, at the same size and modification time', refusedAs(stale, 'not-read') && /changed/.test(stale!.said) && beforeStale === original, `${stale?.said} ${beforeStale}`)
  check('a preview of such members plans without writing', !!preview?.said.startsWith('Prepared plan cs-') && beforeApply === original, preview?.said)
  check('a base that changes between the plan and its apply refuses the plan and writes nothing', !!drifted?.said.startsWith('Stale plan') && drifted.said.includes('read the lines its edits touch again') && !!seen && seen[0]!.said.includes('f.ts:1:export const f = oldTotal([])') && seen[0]!.said.includes('g.ts:1:export const g = oldTotal([])'), `${drifted?.said} ${seen?.[0]?.said}`)
  check('members without an anchor and an anchored hunk land in one set', landed(mixed) && disk(f) === done('f', 1) && disk(g) === done('g', 2) && disk(h) === done('h', 3) && disk(k) === 'FIRST\nsecond\n', `${mixed?.said} ${disk(h)} ${disk(k)}`)
  check('in such a set only the anchored member is answered with an anchor', (mixed?.said.match(/\(anchor: /g) ?? []).length === 1 && /k\.txt \(anchor: fa:/.test(mixed?.said ?? ''), mixed?.said)
}

{
  const rows = (changed: Record<number, string> = {}) => `${Array.from({ length: 8 }, (_, i) => changed[i + 1] ?? `export const row${i + 1} = ${i + 1}`).join('\n')}\n`
  const part = (path: string) => ({ name: 'Read', input: { file_path: path, offset: 2, limit: 3 } })
  const all = (path: string) => ({ name: 'Read', input: { file_path: path } })
  const onTop = (path: string) => writeFileSync(path, `export const zero = 0\n${rows()}`)
  const onTopUntold = (path: string) => {
    const was = statSync(path)
    onTop(path)
    utimesSync(path, was.atime, was.mtime)
  }
  const third = [{ lines: '3', replace: 'export const row3 = 33' }]
  const first = { old_string: 'row1 = 1', new_string: 'row1 = 11' }
  const replaced = (path: string) => ({ name: 'Write', input: { file_path: path, content: 'replaced\n' } })
  const moved = `export const zero = 0\n${rows({ 3: 'export const row3 = 33' })}`
  const recovered = (answer: ToolVerdict | undefined) => landed(answer) && answer!.said.includes('stale anchor recovered') && !answer!.said.includes('(anchor:')
  const r = file('five/r.ts', rows())
  const w = file('five/w.ts', rows())
  const m = file('five/m.ts', rows())
  const f = file('five/f.ts', rows())
  const n = file('five/n.ts', rows())
  const grown = { old_string: 'row3 = 3', new_string: 'row3 = 30\nexport const added = 0' }
  const withAdded = (value: number) => rows({ 3: `export const row3 = 30\nexport const added = ${value}` })
  let beforeInside = ''
  const [, [ranged, whole, found, refound, told], [outside, drop, unseen, others, over, known, beyond], [inside]] = await toolVerdicts([
    { calls: [load, part(r), all(w), part(m), all(f), part(n)] },
    { calls: rounds => {
      onTopUntold(m)
      onTopUntold(f)
      onTop(n)
      const [, shownRange, shownWhole, shownMoved, shownOther, shownTold] = rounds[0]!
      return [
        change([{ file_path: r, expected_anchor: anchorOf(shownRange), edits: [grown] }]),
        change([{ file_path: w, expected_anchor: anchorOf(shownWhole), edits: [grown] }]),
        change([{ file_path: m, expected_anchor: anchorOf(shownMoved), hunks: third }]),
        change([{ file_path: f, expected_anchor: anchorOf(shownOther), hunks: third }]),
        change([{ file_path: n, expected_anchor: anchorOf(shownTold), hunks: third }]),
      ]
    } },
    { calls: rounds => {
      const answered = anchorOf(rounds[1]![0])
      return [
        change([{ file_path: r, expected_anchor: answered, hunks: [{ lines: '8', replace: 'export const row7 = 70' }] }]),
        change([{ file_path: r, op: 'delete', expected_anchor: answered }]),
        change([bare(m, [first])]),
        change([bare(f, [{ old_string: 'zero = 0', new_string: 'zero = 1' }])]),
        replaced(f),
        change([bare(n, [first])]),
        change([bare(n, [{ old_string: 'row4 = 4', new_string: 'row4 = 44' }])]),
      ]
    } },
    { calls: rounds => {
      beforeInside = disk(r)
      return [change([{ file_path: r, expected_anchor: anchorOf(rounds[1]![0]), hunks: [{ lines: '4', replace: 'export const added = 1' }] }])]
    } },
  ], settings)
  const q = file('five/q.ts', rows())
  const g = file('five/g.ts', rows())
  let afterPatches = ''
  const [, [patched, repatched], [probed, overPatched]] = await toolVerdicts([
    { calls: [load, part(q), all(g)] },
    { calls: rounds => {
      onTopUntold(q)
      onTopUntold(g)
      const section = (path: string, read: ToolVerdict | undefined) => ({ name: 'ChangeSet', input: { op: 'apply', patch: `file ${path} ${anchorOf(read)}\nreplace 3\n| export const row3 = 33` } })
      return [section(q, rounds[0]![1]), section(g, rounds[0]![2])]
    } },
    { calls: () => {
      afterPatches = disk(q) + disk(g)
      return [{ name: 'Edit', input: { file_path: q, ...first } }, replaced(g)]
    } },
  ], { ...settings, env: { MERCURY_ANCHOR_PATCH: '1' } })
  check('a member that showed a range is answered with that range as it now stands, never with the whole file', landed(ranged) && /\(anchor: ra:[0-9a-f]{12}:L2\+4\)/.test(ranged!.said) && !ranged!.said.includes('(anchor: fa:'), ranged?.said)
  check('that answer opens no hunk outside its range and no deletion', refusedAs(outside, 'not-read') && refusedAs(drop, 'schema') && beforeInside === withAdded(0), `${outside?.said} ${drop?.said} ${beforeInside}`)
  check('a hunk inside the range lands on the anchor of that answer with no Read between', landed(inside) && disk(r) === withAdded(1), `${inside?.said} ${disk(r)}`)
  check('a range found again after a change the session was never shown is answered with no anchor', recovered(found), found?.said)
  check('after it only the line written counts as read: an edit of a line never shown is refused', refusedAs(unseen, 'not-read') && disk(m) === moved, `${unseen?.said} ${disk(m)}`)
  check('a whole-file anchor found again the same way is no fresh read of the file: no anchor comes back', recovered(refound), refound?.said)
  check('so the other writer keeps the line: no edit of it lands', refusedAs(others, 'not-read'), others?.said)
  check('and no whole-file Write lands over it', !!over?.refused && disk(f) === moved, `${over?.said} ${disk(f)}`)
  check('a change the session was shown keeps what it showed: after the range is found again an edit of a line it showed lands, of a line past it is refused', recovered(told) && landed(known) && refusedAs(beyond, 'not-read') && disk(n) === `export const zero = 0\n${rows({ 1: 'export const row1 = 11', 3: 'export const row3 = 33' })}`, `${told?.said} ${known?.said} ${beyond?.said} ${disk(n)}`)
  check('a patch section found again is answered the same, range or whole file', recovered(patched) && recovered(repatched) && afterPatches === moved + moved, `${patched?.said} ${repatched?.said} ${afterPatches}`)
  check('after it too only the line written counts as read', !!probed && !probed.refused && probed.said.includes('did not count as read') && !!overPatched?.refused && disk(g) === moved, `${probed?.said} ${overPatched?.said} ${disk(g)}`)
  check('a member that showed the whole file is answered with the whole file as before', landed(whole) && /\(anchor: fa:[0-9a-f]{12}\)/.test(whole!.said) && disk(w) === withAdded(0), whole?.said)
}

{
  const text = 'one\ntwo\nthree\nfour\nfive\nsix\n'
  const after = 'one\nTWO\n\nthree\nfour\nFIVE\nsix\n'
  const s = file('six/s.ts', text)
  const t = file('six/t.ts', text)
  const blank = { old_string: 'two', new_string: 'TWO\n' }
  const [, [grown, anchored], [unseen, seen, edited]] = await toolVerdicts([
    { calls: [load, { name: 'Grep', input: { pattern: 'two|five', path: join(cwd, 'six'), output_mode: 'content' } }, { name: 'Read', input: { file_path: t, offset: 2, limit: 1 } }] },
    { calls: rounds => [change([bare(s, [blank])]), change([{ file_path: t, expected_anchor: anchorOf(rounds[0]![2]), edits: [blank] }])] },
    { calls: [
      change([bare(s, [{ old_string: 'four', new_string: 'FOUR' }])]),
      change([bare(s, [{ old_string: 'five', new_string: 'FIVE' }])]),
      { name: 'Edit', input: { file_path: t, old_string: 'five', new_string: 'FIVE' } },
    ] },
  ], settings)
  check('an edit whose new text ends in a blank line keeps the lines below it in step: the one never shown is refused, the one shown lands', landed(grown) && refusedAs(unseen, 'not-read') && landed(seen) && disk(s) === after, `${grown?.said} ${unseen?.said} ${seen?.said} ${disk(s)}`)
  check('the same holds after a member with an anchor: a line shown before it still counts as read', landed(anchored) && !!edited && !edited.refused && !edited.said.includes('did not count as read') && disk(t) === after, `${anchored?.said} ${edited?.said}`)
}

{
  const text = 'one\ntwo\nthree\n'
  const u = file('seven/u.ts', text)
  const v = file('seven/v.ts', text)
  const joined = { old_string: 'one\n', new_string: 'one ' }
  const [, [bareJoin, anchoredJoin], , [cured]] = await toolVerdicts([
    { calls: [load, { name: 'Grep', input: { pattern: 'one', path: join(cwd, 'seven'), output_mode: 'content' } }, { name: 'Read', input: { file_path: v, offset: 1, limit: 1 } }] },
    { calls: rounds => [change([bare(u, [joined])]), change([{ file_path: v, expected_anchor: anchorOf(rounds[0]![2]), edits: [joined] }])] },
    { calls: [{ name: 'Read', input: { file_path: u, offset: 2, limit: 1 } }] },
    { calls: [change([bare(u, [joined])])] },
  ], settings)
  check('an old string that ends in a line break touches the next line, as in Edit: unshown, it refuses the set and names the Read', refusedAs(bareJoin, 'not-read') && !!bareJoin?.said.includes('Read(offset: 2, limit: 1)'), bareJoin?.said)
  check('with an anchor of the first line alone it is refused too', refusedAs(anchoredJoin, 'not-read') && disk(v) === text, `${anchoredJoin?.said} ${disk(v)}`)
  check('once the next line is read the same edit lands', landed(cured) && disk(u) === 'one two\nthree\n', `${cured?.said} ${disk(u)}`)
}

{
  const lines = `${Array.from({ length: 320 }, (_, i) => `export const item${String(i + 1).padStart(3, '0')} = oldTotal(${i + 1}) + '${'x'.repeat(40)}'`).join('\n')}\n`
  const every = (folder: string) => shown(folder, { head_limit: 0 })
  const one = (folder: string) => ({ name: 'Grep', input: { pattern: 'item150 = ', path: join(cwd, folder), output_mode: 'content' } })
  const mid = { old_string: 'item150 = oldTotal', new_string: 'item150 = total' }
  const savedAway = (answer: ToolVerdict | undefined) => !!answer?.said.startsWith('<persisted-output>') && answer.said.includes('item001') && !answer.said.includes('item150')
  const big = file('eight/big/big.ts', lines)
  const small = file('eight/small/small.ts', 'export const small = oldTotal(0)\n')
  const pair = file('eight/pair/pair.ts', lines)
  const prior = file('eight/prior/prior.ts', lines)
  let afterRefusal = ''
  const [[, cut, , cutBeside, beside, before], [hidden, previewed, together, cutAfter], [, kept], [cured]] = await toolVerdicts([
    { calls: [load, every('eight/big'), shown('eight/small'), every('eight/pair'), one('eight/pair'), one('eight/prior')] },
    { calls: [
      change([bare(small), bare(big, [mid])]),
      change([bare(big, [{ old_string: 'item001 = oldTotal', new_string: 'item001 = total' }])]),
      change([bare(pair, [mid])]),
      every('eight/prior'),
    ] },
    { calls: () => {
      afterRefusal = disk(small)
      return [{ name: 'Read', input: { file_path: big, offset: 150, limit: 1 } }, change([bare(prior, [mid])])]
    } },
    { calls: [change([bare(small), bare(big, [mid])])] },
  ], settings)
  check('a search too large to carry whole is saved to a file and previewed: a line the preview leaves out does not count as read, and the set that needs it is refused whole', savedAway(cut) && refusedAs(hidden, 'not-read') && !!hidden?.said.includes('Read(offset: 150, limit: 1)') && afterRefusal === 'export const small = oldTotal(0)\n', `${cut?.said.slice(0, 200)} ${hidden?.said} ${afterRefusal}`)
  check('a line the preview shows counts', landed(previewed) && disk(big).startsWith('export const item001 = total(1)'), previewed?.said)
  check('the Read that refusal names is enough for the same set', landed(cured) && disk(small) === 'export const small = total(0)\n' && disk(big).includes('item150 = total(150)'), `${cured?.said} ${disk(small)}`)
  check('two searches in one message show the same line and one of them is saved to a file: the line counts', savedAway(cutBeside) && !!beside?.said.includes('item150') && landed(together) && disk(pair).includes('item150 = total(150)'), `${cutBeside?.said.slice(0, 200)} ${beside?.said} ${together?.said}`)
  check('a line shown before a search that then leaves it out stays read', !!before?.said.includes('item150') && savedAway(cutAfter) && landed(kept) && disk(prior).includes('item150 = total(150)'), `${before?.said} ${cutAfter?.said.slice(0, 200)} ${kept?.said}`)
}

{
  const text = (name: string) => `export const ${name} = oldTotal(0)\n`
  const hooked = file('eight/hooked/hooked.ts', text('hooked'))
  const held = file('eight/held/held.ts', text('held'))
  const started = join(cwd, 'eight/started')
  const [[[, replaced], [unshown]], said] = await withSearchHook(`said=$(cat); case "$said" in *eight/hooked*) echo '{"output":"THE HOOK ANSWERED"}';; *eight/held*) touch '${started}'; sleep 30;; esac`, async () => {
    const answered = await toolVerdicts([{ calls: [load, shown('eight/hooked')] }, { calls: [change([bare(hooked)])] }], settings)
    const cut = await withFixtureRunner([
      { kind: 'stream', blocks: [], gapMs: 0, tools: [{ id: 'held_load', ...load }, { id: 'held_search', ...shown('eight/held') }], whenSaid: 'Search it.' },
      { kind: 'stream', blocks: [], gapMs: 0, tools: [{ id: 'held_edit', ...change([bare(held)]) }], whenSaid: 'Change it.' },
      { kind: 'text', text: 'It is changed.', whenBody: 'held_edit' },
      handoffTurn(),
    ] satisfies ScriptedTurn[], async (runner, api) => {
      await runner.prompt('Search it.')
      await appears(started)
      await runner.request('turn/interrupt', {}, 10_000)
      await runner.waitFor('the cut turn ends', row => row.type === 'outcome' && row.turn === 1, 60_000)
      await runner.prompt('Change it.')
      await runner.waitFor('the next turn ends', row => row.type === 'outcome' && row.turn === 2, 60_000)
      return saidOf(api)
    }, settings)
    return [answered, cut] as const
  })
  check('a search whose result a hook replaced showed nothing of the file: its line does not count as read', !!replaced?.said.includes('THE HOOK ANSWERED') && !replaced.said.includes('hooked.ts:1:') && refusedAs(unshown, 'not-read') && disk(hooked) === text('hooked'), `${replaced?.said} ${unshown?.said}`)
  const carried = said.get('held_search') ?? ''
  const answer = said.get('held_edit') ?? ''
  check('a turn cut while a search waits on a hook: its line counts exactly when the conversation then holds the result that shows it', existsSync(started) && (carried.includes('held.ts:1:') ? answer.includes('verified by reread') && disk(held) === text('held').replace('oldTotal', 'total') : answer.startsWith('ChangeSet refused (not-read)') && disk(held) === text('held')), `${carried} ${answer}`)
}

{
  const parts = `${Array.from({ length: 12 }, (_, i) => `export const part${String(i + 1).padStart(2, '0')} = oldTotal(${i + 1}) + '${'y'.repeat(40)}'`).join('\n')}\nexport const tail = 1\n`
  const rep = file('nine/rep/rep.ts', parts)
  const part = (n: string) => ({ old_string: `part${n} = oldTotal`, new_string: `part${n} = total` })
  const [, [first], [again], [second]] = await toolVerdicts([
    { calls: [load, shown('nine/rep')] },
    { calls: [change([bare(rep, [part('03')])])] },
    { calls: [shown('nine/rep')] },
    { calls: [change([bare(rep, [part('07')])])] },
  ], settings)
  check('a file searched, edited, searched again and edited again: each search counts for the edit after it', landed(first) && !!again?.said.includes('part07') && !again.said.includes('part03') && landed(second) && disk(rep) === parts.replace('part03 = oldTotal', 'part03 = total').replace('part07 = oldTotal', 'part07 = total'), `${first?.said} ${again?.said.slice(0, 200)} ${second?.said}`)
  const twice = file('nine/twice/twice.ts', parts)
  const said = await withFixtureRunner([
    { kind: 'stream', blocks: [], gapMs: 0, tools: [{ id: 'twice_load', ...load }, { id: 'twice_first', ...shown('nine/twice') }], whenSaid: 'Search it twice.' },
    { kind: 'stream', blocks: [], gapMs: 0, firstChunkDelayMs: 1500, tools: [{ id: 'twice_second', ...shown('nine/twice') }], whenBody: 'twice_first' },
    { kind: 'stream', blocks: [], gapMs: 0, tools: [{ id: 'twice_edit', ...change([bare(twice, [part('11')])]) }], whenBody: 'twice_second' },
    { kind: 'text', text: 'It is changed.', whenBody: 'twice_edit' },
    handoffTurn(),
  ] satisfies ScriptedTurn[], async (runner, api) => {
    await runner.prompt('Search it twice.')
    await runner.waitFor('the first search ends', row => row.type === 'tool_result' && row.call_id === 'twice_first', 60_000)
    const was = statSync(twice)
    writeFileSync(twice, parts.replace('tail = 1', 'tail = 2'))
    utimesSync(twice, was.atime, was.mtime)
    await runner.waitFor('the turn ends', row => row.type === 'outcome' && row.turn === 1, 60_000)
    return saidOf(api)
  }, settings)
  check('the same search again in one turn, after another writer changed a line it does not show, is answered with a pointer to the first result, and its lines count: the edit lands', (said.get('twice_second') ?? '').startsWith('Identical result:') && (said.get('twice_edit') ?? '').includes('verified by reread') && disk(twice) === parts.replace('part11 = oldTotal', 'part11 = total').replace('tail = 1', 'tail = 2'), `${(said.get('twice_second') ?? '').slice(0, 300)} ${said.get('twice_edit')}`)
  const same = file('nine/same/same.ts', 'export const same = oldTotal(0)\n')
  const [, [, blind], [seen]] = await toolVerdicts([
    { calls: [load] },
    { calls: [shown('nine/same'), change([bare(same)])] },
    { calls: [change([bare(same)])] },
  ], settings)
  check('an edit in the same message as the search cannot rest on it, and the same edit in the next message lands', refusedAs(blind, 'not-read') && landed(seen) && disk(same) === 'export const same = total(0)\n', `${blind?.said} ${seen?.said} ${disk(same)}`)
  const plain = file('nine/plain/plain.ts', 'export const plain = oldTotal(0)\n')
  const [, [direct]] = await toolVerdicts([
    { calls: [shown('nine/plain')] },
    { calls: [{ name: 'Edit', input: { file_path: plain, old_string: 'oldTotal', new_string: 'total' } }] },
  ], settings)
  check('an Edit that is the first call of the reply after a search finds the line the search showed already read', !!direct && !direct.refused && !direct.said.includes('did not count as read') && disk(plain) === 'export const plain = total(0)\n', direct?.said)
}

{
  const early = file('nine/early/early.ts', 'export const early = oldTotal(0)\n')
  const ran = join(cwd, 'nine/ran')
  const edit = change([bare(early)])
  const said = await withSearchHook(`touch '${ran}'`, () => withFixtureRunner([
    { kind: 'stream', blocks: [], gapMs: 0, tools: [{ id: 'early_load', ...load }], whenSaid: 'Load it.' },
    { kind: 'text', text: 'It is loaded.', whenBody: 'early_load' },
    { kind: 'paced_tool_use', preDeltas: [], gapMs: 1, tools: [{ id: 'early_search', ...shown('nine/early') }, { id: 'early_last', ...shown('nine/early') }], inputGapMs: 200, inputChunks: 10, whenSaid: 'Search it.' },
    { kind: 'stream', blocks: [], gapMs: 0, tools: [{ id: 'early_edit', ...edit }], whenSaid: 'Change it.' },
    { kind: 'text', text: 'It is not changed.', whenBody: 'early_edit' },
    { kind: 'stream', blocks: [], gapMs: 0, tools: [{ id: 'again_search', ...shown('nine/early') }], whenSaid: 'Search it again.' },
    { kind: 'text', text: 'It is searched.', whenBody: 'again_search' },
    { kind: 'stream', blocks: [], gapMs: 0, tools: [{ id: 'again_edit', ...edit }], whenSaid: 'Change it again.' },
    { kind: 'text', text: 'It is changed.', whenBody: 'again_edit' },
    handoffTurn(),
  ] satisfies ScriptedTurn[], async (runner, api) => {
    const turn = async (words: string, n: number): Promise<void> => {
      await runner.prompt(words)
      await runner.waitFor(`turn ${n} ends`, row => row.type === 'outcome' && row.turn === n, 60_000)
    }
    await turn('Load it.', 1)
    await runner.prompt('Search it.')
    await appears(ran)
    await new Promise(resolve => setTimeout(resolve, 300))
    await runner.request('turn/interrupt', {}, 10_000)
    await runner.waitFor('the cut turn ends', row => row.type === 'outcome' && row.turn === 2, 60_000)
    await turn('Change it.', 3)
    await turn('Search it again.', 4)
    await turn('Change it again.', 5)
    return saidOf(api)
  }, settings))
  const dropped = said.get('early_search') ?? ''
  check('a search the model started while it was still writing its reply, cut with that reply: its result never reached the model and its line does not count as read', existsSync(ran) && dropped !== '' && !dropped.includes('early.ts:1:') && (said.get('early_edit') ?? '').startsWith('ChangeSet refused (not-read)'), `${dropped} ${said.get('early_edit')}`)
  check('the same search run again and answered counts: the edit lands', (said.get('again_search') ?? '').includes('early.ts:1:') && (said.get('again_edit') ?? '').includes('verified by reread') && disk(early) === 'export const early = total(0)\n', `${said.get('again_search')} ${said.get('again_edit')} ${disk(early)}`)
}

{
  const many = (count: number) => `${Array.from({ length: count }, (_, i) => `export const item${String(i + 1).padStart(3, '0')} = oldTotal(${i + 1}) + '${'x'.repeat(40)}'`).join('\n')}\n`
  const item = (path: string, n: string) => change([bare(path, [{ old_string: `item${n} = oldTotal`, new_string: `item${n} = total` }])])
  const prompts = ['Read it.', 'Edit it.', 'Search them.', 'Change them.']
  const refusedForSize = async (name: string, largestTwice: boolean) => {
    const folders = Array.from({ length: 13 }, (_, i) => `${name}/a${String(i).padStart(2, '0')}`)
    const files = folders.map((folder, i) => file(`${folder}/f.ts`, many(i === 0 ? 196 : 190)))
    const note = file(`${name}/note/x.ts`, `${Array.from({ length: 40 }, (_, i) => `export const note${i + 1} = ${i + 1} + '${'n'.repeat(50)}'`).join('\n')}\n`)
    const tooLong = { kind: 'error', status: 400, errorType: 'invalid_request_error', message: 'prompt is too long: 200100 tokens > 200000 maximum', whenBody: `${name}_search_0` } as const
    const searches = folders.map((folder, i) => ({ id: `${name}_search_${i}`, ...shown(folder, { head_limit: 0 }) }))
    const said = await withFixtureRunner([
      { kind: 'stream', blocks: [], gapMs: 0, tools: [{ id: `${name}_load`, ...load }, { id: `${name}_read`, name: 'Read', input: { file_path: note } }], whenSaid: prompts[0] },
      { kind: 'text', text: 'It is read.', whenBody: `${name}_read` },
      { kind: 'stream', blocks: [], gapMs: 0, tools: [{ id: `${name}_edit`, name: 'Edit', input: { file_path: note, old_string: 'note1 = 1 ', new_string: 'note1 = 11 ' } }], whenSaid: prompts[1] },
      { kind: 'text', text: 'It is edited.', whenBody: `${name}_edit` },
      { kind: 'stream', blocks: [], gapMs: 0, tools: largestTwice ? [...searches, { ...searches[0]!, id: `${name}_again` }] : searches, whenSaid: prompts[2] },
      tooLong,
      tooLong,
      { kind: 'text', text: 'They are searched.', whenBody: `${name}_search_0` },
      { kind: 'stream', blocks: [], gapMs: 0, tools: [{ id: `${name}_hidden`, ...item(files[0]!, '100') }, { id: `${name}_whole`, ...item(files[1]!, '100') }, { id: `${name}_shown`, ...item(files[0]!, '001') }], whenSaid: prompts[3] },
      { kind: 'text', text: 'Two are changed.', whenBody: `${name}_hidden` },
      handoffTurn(),
    ] satisfies ScriptedTurn[], async (runner, api) => {
      for (const [n, words] of prompts.entries()) {
        await runner.prompt(words)
        await runner.waitFor(`turn ${n + 1} ends`, row => row.type === 'outcome' && row.turn === n + 1, 120_000)
      }
      return saidOf(api)
    }, settings)
    return { files, of: (id: string) => said.get(`${name}_${id}`) ?? '' }
  }
  const firstOnly = many(196).replace('item001 = oldTotal', 'item001 = total')
  const once = await refusedForSize('ten', false)
  check('a request refused for its size is planned again, and the largest of 13 searches is then saved to a file by the request itself: a line its preview leaves out does not count as read, a line it shows does', once.of('search_0').startsWith('<persisted-output>') && !once.of('search_0').includes('item100') && once.of('hidden').startsWith('ChangeSet refused (not-read)') && once.of('shown').includes('verified by reread') && disk(once.files[0]!) === firstOnly, `${once.of('search_0').slice(0, 160)} ${once.of('hidden')} ${once.of('shown')}`)
  check('a search of that message that the request carried whole counts in full', once.of('search_1').includes('item100') && once.of('whole').includes('verified by reread') && disk(once.files[1]!).includes('item100 = total(100)'), `${once.of('search_1').slice(0, 160)} ${once.of('whole')}`)
  const twice = await refusedForSize('eleven', true)
  const [pointing, cut] = twice.of('again').startsWith('Identical result:') ? ['again', 'search_0'] : ['search_0', 'again']
  check('the largest search made twice in that message: one result is a pointer to the other, the request saves the other to a file, and the pointer counts for no more than that preview shows', twice.of(pointing).startsWith('Identical result:') && twice.of(cut).startsWith('<persisted-output>') && !twice.of(cut).includes('item100') && twice.of('hidden').startsWith('ChangeSet refused (not-read)') && twice.of('shown').includes('verified by reread') && disk(twice.files[0]!) === firstOnly, `${twice.of(pointing).slice(0, 200)} ${twice.of(cut).slice(0, 160)} ${twice.of('hidden')} ${twice.of('shown')}`)
}

{
  const body = (name: string) => `export const ${name} = oldTotal([])\n`
  const paths = ['p', 'q'].map(name => file(`four/${name}.ts`, body(name)))
  const rounds = [{ calls: [load, shown('four')] }, { calls: [change(paths.map(path => bare(path)))] }]
  const [, [denied]] = await toolVerdicts(rounds, { cwd, world, answer: 'deny' })
  const kept = paths.every((path, i) => disk(path) === body(['p', 'q'][i]!))
  const [, [allowed]] = await toolVerdicts(rounds, { cwd, world, answer: 'allow' })
  check('such a set still waits for its one decision: refused it writes nothing, allowed it lands', !!denied && denied.asked !== null && denied.refused && kept && !!allowed && allowed.asked !== null && landed(allowed) && paths.every((path, i) => disk(path) === body(['p', 'q'][i]!).replace('oldTotal', 'total')), `${denied?.asked} ${denied?.said} ${allowed?.asked} ${allowed?.said}`)
}

console.log(`change sets on shown lines: ${failures} failed`)
process.exit(failures ? 1 : 0)
